// 直接对安装版 mcp.mjs 做一次 JSON-RPC 握手，确认新工具真的暴露给副驾
import { spawn } from "node:child_process";

const exe = "C:\\Program Files\\nodejs\\node.exe";
const server = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\minimax-h3-director-desk\\resources\\app\\server\\mcp.mjs";

const p = spawn(exe, [server], {
  env: { ...process.env, NODE_ENV: "production", DIRECTOR_DATA: "D:\\director\\data", H3_PORT: "51538" },
  stdio: ["pipe", "pipe", "pipe"]
});

let buf = "";
const names = [];
p.stdout.on("data", (d) => {
  buf += d.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id === 1) {
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    } else if (msg.id === 2) {
      for (const t of msg.result?.tools || []) names.push(t.name);
      console.log("工具总数:", names.length);
      console.log("新工具:", names.filter((n) => n.includes("opentv") || n.startsWith("style_")).join(", "));
      p.kill();
      process.exit(0);
    }
  }
});
p.stderr.on("data", (d) => process.stderr.write("[stderr] " + d.toString().slice(0, 400) + "\n"));
p.stdin.write(
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "1" } }
  }) + "\n"
);
setTimeout(() => {
  console.log("超时，没拿到 tools/list");
  p.kill();
  process.exit(1);
}, 20000);
