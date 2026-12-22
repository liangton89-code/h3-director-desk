// 撤掉 OpenTV / 风格提示词那套：tools.mjs 与 index.mjs 回到插入前，另删两个新模块。
import fs from "node:fs";
import path from "node:path";

const S = "D:\\director\\server";
const read = (n) => fs.readFileSync(path.join(S, n), "utf8");
const write = (n, t) => fs.writeFileSync(path.join(S, n), t, "utf8");
const cut = (text, startMark, endMark, label) => {
  const i = text.indexOf(startMark);
  if (i < 0) throw new Error(`找不到起点 ${label}`);
  const j = text.indexOf(endMark, i + startMark.length);
  if (j < 0) throw new Error(`找不到终点 ${label}`);
  return text.slice(0, i) + text.slice(j);
};

// ---- tools.mjs ----
let tools = read("tools.mjs");
tools = tools.replace('import * as opentv from "./opentv.mjs";\n', "");
tools = tools.replace('import * as promptstyles from "./promptstyles.mjs";\n', "");
tools = cut(
  tools,
  "\n  /* ---------------- OpenTV 画布（外部驿站：本机无限画布工作站） ---------------- */",
  "\n];\nexport const TOOL_NAMES",
  "tools 定义"
);
tools = cut(
  tools,
  "  /* ---------------- OpenTV 画布 ---------------- */\n  if (name === \"opentv_status\")",
  "  return `没有这个工具",
  "tools 处理器"
);
write("tools.mjs", tools);

// ---- index.mjs ----
let index = read("index.mjs");
index = index.replace('import * as opentv from "./opentv.mjs";\n', "");
index = index.replace('import * as promptstyles from "./promptstyles.mjs";\n', "");
index = cut(
  index,
  "\n/* ---------------- OpenTV 画布（副驾可在面板里直接操作） ---------------- */",
  "// 右侧 AI 副驾：把面板消息交给当前已接入的 agent 执行",
  "index 路由"
);
write("index.mjs", index);

// ---- 删模块 ----
for (const n of ["opentv.mjs", "promptstyles.mjs"]) {
  const p = path.join(S, n);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

for (const n of ["tools.mjs", "index.mjs"]) {
  const t = read(n);
  for (const bad of ["opentv", "promptstyles", "OpenTV"]) {
    if (t.includes(bad)) console.log(`注意：${n} 里仍有 ${bad}`);
  }
}
console.log("server 侧已撤销");
