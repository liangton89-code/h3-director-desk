// H3 导演工作台工具入口（给外部 agent 用，比如豆包）：
//   node "D:\director\tools\h3.mjs" list                      列出全部工具
//   node "D:\director\tools\h3.mjs" describe <tool>           看某个工具的参数结构
//   node "D:\director\tools\h3.mjs" call <tool> '<json>'      直接传 JSON 调工具
//   node "D:\director\tools\h3.mjs" call <tool> args.json     也可以把参数写在文件里
// 环境变量 H3DESK_APP 可覆盖工作台安装目录，H3DESK_AGENT_NAME 可指定报到名。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const CANDIDATES = [
  process.env.H3DESK_APP,
  "file:///C:/Users/Administrator/AppData/Local/Programs/minimax-h3-director-desk/resources/app/",
  path.join(os.homedir(), "AppData", "Local", "Programs", "minimax-h3-director-desk", "resources", "app") + "/"
].filter(Boolean);

process.env.DIRECTOR_DATA = process.env.DIRECTOR_DATA || "D:\\director\\data";
process.env.H3DESK_AGENT_NAME = process.env.H3DESK_AGENT_NAME || "豆包";

let mod = null;
let lastError = null;
for (const base of CANDIDATES) {
  const root = base.startsWith("file://") ? base : `file:///${base.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
  try {
    mod = await import(root + "server/tools.mjs");
    break;
  } catch (error) {
    lastError = error;
  }
}
if (!mod) {
  console.error(`找不到工作台 server/tools.mjs：${lastError?.message || "未知原因"}`);
  process.exit(1);
}

const { TOOLS, runTool } = mod;
const [, , cmd, ...rest] = process.argv;

const usage = () => {
  console.error("用法：node h3.mjs list | describe <tool> | call <tool> <json|argsFile>");
  process.exit(2);
};

if (cmd === "list") {
  for (const t of TOOLS) {
    const desc = String(t.function.description || "").split("\n")[0];
    console.log(`${t.function.name}\t${desc}`);
  }
} else if (cmd === "describe") {
  if (!rest[0]) usage();
  const t = TOOLS.find((x) => x.function.name === rest[0]);
  if (!t) {
    console.error(`没有这个工具：${rest[0]}`);
    process.exit(1);
  }
  console.log(JSON.stringify(t.function, null, 2));
} else if (cmd === "call") {
  if (!rest[0]) usage();
  const arg = rest[1] ?? "{}";
  const raw = arg.trim().startsWith("{") || arg.trim().startsWith("[") ? arg : await fs.readFile(arg, "utf8");
  const args = JSON.parse(raw.replace(/^\uFEFF/, "") || "{}");
  const out = await runTool(rest[0], args);
  process.stdout.write(typeof out === "string" ? out : JSON.stringify(out, null, 2));
  process.stdout.write("\n");
} else {
  usage();
}
