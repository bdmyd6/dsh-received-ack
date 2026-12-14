// Usage: node scripts/verify-runtime.cjs <npm-install-prefix> <expected-dsh-version>
// The prefix must contain the DSH runtime and the packed plugin under node_modules.
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const [prefix, expectedVersion] = process.argv.slice(2);
if (!prefix || !expectedVersion) throw new Error("Pass the npm installation prefix and expected DSH version");

const host = createRequire(resolve(prefix, "node_modules/@deepseek-ai/dsh/package.json"));
const fromHost = (specifier) => import(pathToFileURL(host.resolve(specifier)).href);

test(`DSH ${expectedVersion}: packed plugin loads, handles feedback and notifies once`, async () => {
  const home = await mkdtemp(join(tmpdir(), "dsh-ack-runtime-"));
  const originalHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  let app;
  try {
    assert.equal(host("./package.json").version, expectedVersion);
    const pluginPackage = host("dsh-received-ack/package.json");
    const { satisfies } = host("semver");
    assert.ok(satisfies(expectedVersion, pluginPackage.engines.dsh, { includePrerelease: true }));
    for (const [pkg, range] of Object.entries(pluginPackage.peerDependencies)) {
      const { version } = host(`${pkg}/package.json`);
      assert.ok(satisfies(version, range, { includePrerelease: true }), `${pkg}@${version} must satisfy ${range}`);
    }
    if (expectedVersion === "0.2.3-alpha.4") {
      assert.throws(() => host.resolve("@deepseek-ai/dsh-session/surface"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
    }

    const { Context } = await fromHost("@deepseek-ai/cordis");
    const { TypertRegistry } = await fromHost("@deepseek-ai/dsh-typert-registry");
    const { TypertGatewayService } = await fromHost("@deepseek-ai/dsh-api-gateway");
    const { RemoteAccessService } = await fromHost("@deepseek-ai/dsh-api-remote-access");
    const { validateTypertManifest } = await fromHost("@deepseek-ai/dsh-typert-loader");
    const { remoteMethods } = await fromHost("@deepseek-ai/dsh-typert-protocol");
    const { createUserMessage } = await fromHost("@deepseek-ai/dsh-llm/message");
    const { apply } = await fromHost("dsh-received-ack");
    const { TYPERT } = await fromHost("dsh-received-ack/typert");
    const manifest = validateTypertManifest(pluginPackage.name, TYPERT);

    const sessionId = "runtime-test-session";
    const messageId = "finished-reply";
    const reply = { id: messageId, role: "assistant", content: [{ type: "text", text: "Fixture assistant reply" }] };
    const session = {
      id: sessionId,
      snapshotEvents: () => [{ type: "assistant/message", surfaceOp: "append", seq: 1, data: { message: reply } }],
    };
    const agent = { id: sessionId, session };
    app = new Context();
    app.provide("sessions", new Map([[sessionId, session]]));
    app.provide("agents", { roots: () => [agent] });
    await app.plugin(TypertRegistry);
    await app.plugin(RemoteAccessService);
    await app.plugin(TypertGatewayService);
    await app.plugin({ inject: ["sessions", "agents"], apply });
    const service = app.get("receivedAck");
    assert.ok(service, "feedback service must activate");
    assert.ok(resolve(service.store.file).startsWith(resolve(home, "data") + require("node:path").sep));
    app.get("typert").register(manifest);
    assert.deepEqual(remoteMethods(service).map(({ method }) => method).sort(), ["list", "listRatings", "mark", "rate", "unmark", "unrate"]);

    const gateway = app.get("typertGateway");
    const peer = { principal: { kind: "owner" }, signal: new AbortController().signal };
    const run = (method, args = {}) => gateway.invoke({ namespace: "receivedAck", method, args: { sessionId, ...args }, peer });
    assert.deepEqual(await run("mark", { messageId: "missing-reply" }), { ok: false, error: { code: "target-not-found" } });
    assert.deepEqual(await run("mark", { messageId }), { ok: true, value: { acked: true, excerpt: "Fixture assistant reply" } });
    assert.deepEqual((await run("rate", { messageId, rating: "up" })).value, { rating: "up" });
    assert.deepEqual((await run("rate", { messageId, rating: "strong-up" })).value, { rating: "strong-up" });
    assert.equal((await run("list")).items[0].delivered, false);
    assert.equal((await run("listRatings")).items[0].rating, "strong-up");

    const decision = { kind: "enter", startsRequestSeries: true, messages: [createUserMessage({
      content: [{ type: "text", text: "Fixture next user prompt" }], source: { kind: "user" },
    })] };
    const step = () => app.waterfall("agent/pre-step", { agent, signal: peer.signal }, () => decision);
    const notified = await step();
    assert.equal(notified.startsRequestSeries, true);
    assert.equal(notified.messages.length, 3);
    assert.match(notified.messages[1].content[0].text, /\[评价·重要\].*Fixture assistant reply/s);
    assert.match(notified.messages[2].content[0].text, /\[收到\].*Fixture assistant reply/s);
    assert.deepEqual(await step(), decision);
    assert.equal((await run("list")).items[0].delivered, true);
    assert.equal((await run("listRatings")).items[0].delivered, true);
    assert.deepEqual(await run("unmark", { messageId }), { ok: true, value: { acked: false } });
    assert.deepEqual(await run("unrate", { messageId }), { ok: true, value: { rating: null } });
  } finally {
    try { await app?.fiber.dispose(); }
    finally {
      if (originalHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = originalHome;
      if (resolve(home, "..") === resolve(tmpdir()) && /^dsh-ack-runtime-/.test(require("node:path").basename(home))) {
        await rm(home, { recursive: true, force: true });
      }
    }
  }
});
