// 按 awesome-dsh-plugin 的 contributing.md 校验收录文件：
// 文件名 = url 推出的 slug；category 在允许集合内；description.en 存在且单行并以句号结尾；
// description 里若含 ": " 必须加引号；icon 必须是 GitHub 托管的位图。
const fs = require("node:fs");
const path = require("node:path");

const dir = path.resolve(__dirname, "..", "submission");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".yml"));
let failed = 0;
const check = (n, c, extra) => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${extra ? "  " + extra : ""}`); if (!c) failed++; };

const CATEGORIES = new Set(["agi","ui","usage","theme","model","identity","session","memory","tools","wsl","browser","vision","voice","docs","skill","workflow","git","notify","dev","security","remote","market","fun"]);

check("exactly one .yml entry file", files.length === 1, files.join(", "));
const file = files[0];
const text = fs.readFileSync(path.join(dir, file), "utf8");

// 极简解析：只处理本文件用到的扁平键 + 两行 description
const get = (k) => { const m = text.match(new RegExp("^" + k + ":\\s*(.+)$", "m")); return m ? m[1].trim() : undefined; };
const url = get("url"), name = get("name"), category = get("category"), icon = get("icon");
const en = (text.match(/^\s+en:\s*(.+)$/m) || [])[1];
const zh = (text.match(/^\s+zh:\s*(.+)$/m) || [])[1];

// 1) 文件名必须等于 url 推出的 slug
const m = url && url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)$/);
const expected = m ? `${m[1]}__${m[2]}.yml` : null;
check("url is https://github.com/owner/repo", Boolean(m), url);
check("filename equals the slug from url", file === expected, `${file} vs ${expected}`);

// 2) category
check("category is an allowed value", CATEGORIES.has(category), category);

// 3) description.en
check("description.en present", typeof en === "string" && en.trim().length > 0);
check("description.en is a single line", typeof en === "string" && !en.includes("\n"));
check("description.en ends with a period", typeof en === "string" && /\.$/.test(en.trim()));
check("description.en has no ': ' (or is quoted)", typeof en !== "string" || !/: /.test(en) || /^['"]/.test(en.trim()));

// 4) description.zh（可选，但若写了也要以句号结尾）
if (zh !== undefined) {
  check("description.zh ends with a period", /。$|\.$/.test(zh.trim()));
  check("description.zh has no unquoted ': '", !/: /.test(zh) || /^['"]/.test(zh.trim()));
}

// 5) name 的写法（由维护者人工看，这里只提示）
check("name is owner/repo", name === `${m?.[1]}/${m?.[2]}`, name);

// 6) icon
check("icon is a GitHub-hosted raster image", /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/.+\/.+\.(png|jpe?g|webp)$/.test(icon || ""), icon);

// 7) 文件里不应有注释
check("no YAML comments in the file", !/^\s*#/.test(text) && !/\s+#\s/.test(text));

console.log(failed === 0 ? "\nSUBMISSION FILE OK" : `\n${failed} PROBLEM(S)`);
process.exit(failed ? 1 : 0);
