// 一次性工具：修复被 GBK→UTF8 双重编码破坏的文本文件。
// 做法：把整个文件内容按 GBK 编回字节，再按 UTF-8 严格解码；只有「成功且汉字更多」才替换。
// 正常 UTF-8 中文按 GBK 编回的字节序列基本不可能再是合法 UTF-8，所以不会误伤。
import fs from "node:fs";
import path from "node:path";

const targets = process.argv.slice(2);
if (!targets.length) {
  console.error("用法: node scripts/fix-double-encoding.mjs <文件或目录>...");
  process.exit(1);
}

const dec = new TextDecoder("gbk", { fatal: false });
const map = new Map();
for (let hi = 0x81; hi <= 0xfe; hi++) {
  for (let lo = 0x40; lo <= 0xfe; lo++) {
    if (lo === 0x7f) continue;
    const ch = dec.decode(Uint8Array.from([hi, lo]));
    if (ch.length === 1 && ch !== "\uFFFD" && !map.has(ch)) map.set(ch, [hi, lo]);
  }
}

function encodeGbk(text) {
  const out = [];
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code < 0x80) {
      out.push(code);
      continue;
    }
    const pair = map.get(ch);
    if (!pair) return null;
    out.push(pair[0], pair[1]);
  }
  return Uint8Array.from(out);
}

const strict = new TextDecoder("utf-8", { fatal: true });
const CJK = /[\u4e00-\u9fa5]/g;
let changed = 0;

function processFile(file) {
  const text = fs.readFileSync(file, "utf8");
  const bytes = encodeGbk(text);
  if (!bytes) return;
  let fixed;
  try {
    fixed = strict.decode(bytes);
  } catch {
    return;
  }
  if (fixed === text) return;
  const before = (text.match(CJK) || []).length;
  const after = (fixed.match(CJK) || []).length;
  if (after < before) return;
  fs.writeFileSync(file, fixed, "utf8");
  changed++;
  console.log(`修复 ${file}  汉字 ${before} → ${after}`);
  const oldLine = text.split("\n").find((l) => CJK.test(l)) || "";
  const newLine = fixed.split("\n").find((l) => CJK.test(l)) || "";
  console.log(`  例：${oldLine.trim().slice(0, 70)}`);
  console.log(`   →  ${newLine.trim().slice(0, 70)}`);
}

function walk(p) {
  const stat = fs.statSync(p);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      walk(path.join(p, entry.name));
    }
    return;
  }
  if (/\.(ts|tsx|css|html|json|md|mjs)$/.test(p)) processFile(p);
}

for (const t of targets) walk(t);
console.log(`共修复 ${changed} 个文件`);
