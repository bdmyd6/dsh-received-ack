// 校验 npm pack 产出的压缩包：解压后逐项核对清单与文件是否齐全、自洽。
// 用法：node verify-pack.cjs <path-to-.tgz>
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const tgz = process.argv[2];
if (!tgz || !fs.existsSync(tgz)) { console.error("usage: verify-pack.cjs <path-to-.tgz>"); process.exit(2); }

const ext = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-ack-verify-"));
execFileSync("tar", ["-xzf", tgz, "-C", ext]);
const pkgDir = path.join(ext, "package");
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));

let failed = 0;
const check = (name, cond, extra) => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); if (!cond) failed++; };

// 1) 文件清单
const walk = (d, base = "") => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name), base + e.name + "/") : [base + e.name]);
const files = walk(pkgDir).sort();
console.log("--- files in archive ---");
files.forEach((f) => console.log("  " + f));

// 2) 清单自洽
check("package.json has no private:true", !("private" in pkg));
check("name / version present", Boolean(pkg.name && pkg.version), `${pkg.name}@${pkg.version}`);
check("license is MIT", pkg.license === "MIT");
check("repository points at the GitHub repo", /github\.com\/bdmyd6\/dsh-received-ack/.test(pkg.repository?.url || ""));
check("dsh.bundle.patch declared", Boolean(pkg.dsh?.bundle?.patch));
const patchFile = path.join(pkgDir, pkg.dsh.bundle.patch);
check("cordis.patch.yml is in the archive", fs.existsSync(patchFile));

// 3) 每一个 export 都指向包内真实文件
for (const [key, target] of Object.entries(pkg.exports)) {
  if (key === "./package.json") continue;
  const probe = target.replace(/\*/g, "en");
  check(`export ${key} resolves`, fs.existsSync(path.join(pkgDir, probe)), target);
}

// 4) files 数组里列出的每一项都在包里
for (const f of pkg.files) {
  const isGlob = f.includes("*");
  const ok = isGlob ? files.some((x) => new RegExp("^" + f.replace(/\*/g, "[^/]+") + "$").test(x)) : fs.existsSync(path.join(pkgDir, f));
  check(`files entry "${f}" is present`, ok);
}

// 5) 不能夹带的东西
check("no node_modules in the archive", !fs.existsSync(path.join(pkgDir, "node_modules")));
check("no test/ directory in the archive", !files.some((f) => f.startsWith("test/")));
check("no vendored zod", !files.some((f) => /(^|\/)zod\//.test(f)));
check("no .DS_Store / Thumbs.db", !files.some((f) => /(\.DS_Store|Thumbs\.db)$/.test(f)));

// 6) 源码里没有本机路径
const srcFiles = files.filter((f) => /\.(js|json|md|yml)$/.test(f));
const bad = [];
for (const f of srcFiles) {
  const t = fs.readFileSync(path.join(pkgDir, f), "utf8");
  if (/C:[\\\/]Users[\\\/]|xinyuan|momenta\.ai|AppData[\\\/]|default-workspace/.test(t)) bad.push(f);
}
check("no machine-specific paths in published sources", bad.length === 0, bad.join(", "));

fs.rmSync(ext, { recursive: true, force: true });
console.log(failed === 0 ? "\nPACKAGE OK" : `\n${failed} PROBLEM(S)`);
process.exit(failed ? 1 : 0);
