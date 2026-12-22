// 把「OpenTV 画布读写 + 风格提示词」这套补丁，打到安装版工作台的 server 里。
// 目标文件按 git HEAD（= 主人现在跑的构建）为基线，只做增量插入，幂等。
import fs from "node:fs";
import path from "node:path";

const REPO = "D:\\director\\server";
const APP = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\minimax-h3-director-desk\\resources\\app\\server";

function read(p) {
  return fs.readFileSync(p, "utf8");
}
function between(text, startMark, endMark, fromIndex = 0) {
  const i = text.indexOf(startMark, fromIndex);
  if (i < 0) throw new Error(`找不到起点：${startMark.slice(0, 40)}`);
  const j = text.indexOf(endMark, i + startMark.length);
  if (j < 0) throw new Error(`找不到终点：${endMark.slice(0, 40)}`);
  return text.slice(i, j);
}

// ---------- 1. 复制两个新模块 ----------
for (const name of ["opentv.mjs", "promptstyles.mjs"]) {
  fs.copyFileSync(path.join(REPO, name), path.join(APP, name));
  console.log(`复制 ${name} -> 安装版`);
}

// ---------- 2. tools.mjs ----------
const repoTools = read(path.join(REPO, "tools.mjs"));
const toolsPath = path.join(APP, "tools.mjs");
let tools = read(toolsPath);

// 工具定义块：从「OpenTV 画布」注释到 style_prompt_build 结束（TOOLS 的 ]; 之前）
const toolsBlock = between(
  repoTools,
  "  /* ---------------- OpenTV 画布",
  "\n];\nexport const TOOL_NAMES"
).replace(/\s+$/, "\n");

// 处理器块：从处理器段的同名注释到「return 没有这个工具」之前
const handlerMark = "  /* ---------------- OpenTV 画布 ---------------- */\n  if (name === \"opentv_status\")";
const firstHandler = repoTools.indexOf(handlerMark);
if (firstHandler < 0) throw new Error("仓库 tools.mjs 找不到处理器起点");
const handlersBlock = repoTools.slice(firstHandler, repoTools.indexOf("  return `没有这个工具", firstHandler));

const importMark = 'import * as skillpack from "./skillpack.mjs";\n';
if (!tools.includes(importMark)) throw new Error("安装版 tools.mjs 缺少 skillpack 导入锚点");

if (tools.includes("opentv_status")) {
  console.log("tools.mjs 已含 opentv_status，跳过工具定义与处理器插入");
} else {
  // 2a. 导入
  tools = tools.replace(
    importMark,
    importMark + 'import * as opentv from "./opentv.mjs";\nimport * as promptstyles from "./promptstyles.mjs";\n'
  );
  // 2b. 工具定义：插到 TOOLS 数组结尾的 ]; 之前
  const tooolsTail = "\n];\nexport const TOOL_NAMES";
  const ti = tools.indexOf(tooolsTail);
  if (ti < 0) throw new Error("安装版 tools.mjs 找不到 TOOLS 结尾锚点");
  tools = tools.slice(0, ti) + "\n" + toolsBlock + tools.slice(ti + 1);
  // 2c. 处理器：插到「没有这个工具」之前
  const fallback = "  return `没有这个工具";
  const fi = tools.indexOf(fallback);
  if (fi < 0) throw new Error("安装版 tools.mjs 找不到兜底返回锚点");
  tools = tools.slice(0, fi) + handlersBlock.replace(/\s+$/, "\n") + "\n" + tools.slice(fi);
  fs.writeFileSync(toolsPath, tools, "utf8");
  console.log("tools.mjs 已打补丁");
}

// ---------- 3. index.mjs ----------
const repoIndex = read(path.join(REPO, "index.mjs"));
const indexPath = path.join(APP, "index.mjs");
let index = read(indexPath);

const restBlock = between(
  repoIndex,
  "/* ---------------- OpenTV 画布（副驾可在面板里直接操作）",
  "// 右侧 AI 副驾：把面板消息交给当前已接入的 agent 执行"
).replace(/\s+$/, "\n\n");

const indexImportMark = 'import * as agentchat from "./agentchat.mjs";\n';
if (!index.includes(indexImportMark)) throw new Error("安装版 index.mjs 缺少 agentchat 导入锚点");

if (index.includes("/api/opentv/status")) {
  console.log("index.mjs 已含 OpenTV 路由，跳过");
} else {
  index = index.replace(
    indexImportMark,
    indexImportMark + 'import * as opentv from "./opentv.mjs";\nimport * as promptstyles from "./promptstyles.mjs";\n'
  );
  const anchor = `app.get("/api/agent/status", wrap(async (_req, res) => {\n  res.json({ ok: true, status: await agentdoc.status() });\n}));\n`;
  const ai = index.indexOf(anchor);
  if (ai < 0) throw new Error("安装版 index.mjs 找不到 /api/agent/status 锚点");
  const at = ai + anchor.length;
  index = index.slice(0, at) + "\n" + restBlock + index.slice(at);
  fs.writeFileSync(indexPath, index, "utf8");
  console.log("index.mjs 已打补丁");
}

console.log("完成");
