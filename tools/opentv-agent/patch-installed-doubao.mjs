// 给安装版 server/index.mjs 打「副驾记忆 / 待确认动作 / 豆包默认」这组路由（幂等）。
// 基线是安装包自带的 index.mjs（git HEAD），不动别的版本改动。
import fs from "node:fs";

const APP = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\minimax-h3-director-desk\\resources\\app\\server";
const file = `${APP}\\index.mjs`;
let text = fs.readFileSync(file, "utf8");

if (text.includes("/api/copilot/consent")) {
  console.log("已打过补丁，跳过");
  process.exit(0);
}

const anchor = `app.get("/api/agent/status", wrap(async (_req, res) => {
  res.json({ ok: true, status: await agentdoc.status() });
}));
`;
if (!text.includes(anchor)) throw new Error("找不到 /api/agent/status 锚点");

const replacement = `app.get("/api/agent/status", wrap(async (_req, res) => {
  const status = await agentdoc.status();
  // 豆包走窗口驱动通道，不会像 MCP 客户端那样报到；补一条虚拟条目，面板才选得到它
  const clients = Array.isArray(status.clients) ? status.clients.slice() : [];
  if (!clients.some((row) => /豆包|doubao/i.test(String(row?.name || "")))) {
    clients.unshift({
      key: "doubao",
      name: "豆包",
      label: "豆包（桌面端）",
      online: true,
      virtual: true,
      tools: null,
      lastSeen: Date.now(),
      ageSec: 0
    });
  }
  const settings = agentchat.readSettings();
  res.json({ ok: true, status: { ...status, clients, defaultAgent: settings.defaultAgent } });
}));

/* ---------------- 副驾记忆 / 待确认动作 ---------------- */
app.get("/api/copilot/thread", wrap(async (req, res) => {
  res.json({ ok: true, ...agentchat.threadView(String(req.query.projectId || "")) });
}));

app.post("/api/copilot/consent", wrap(async (req, res) => {
  const body = req.body || {};
  res.json({
    ok: true,
    ...(await agentchat.runConsent({
      projectId: body.projectId,
      actionId: body.actionId,
      decision: body.decision
    }))
  });
}));

app.get("/api/copilot/settings", wrap(async (_req, res) => {
  res.json({ ok: true, ...agentchat.readSettings() });
}));

app.post("/api/copilot/settings", wrap(async (req, res) => {
  res.json({ ok: true, ...agentchat.writeSettings(req.body || {}) });
}));
`;

text = text.replace(anchor, replacement);
fs.writeFileSync(file, text, "utf8");
console.log("index.mjs 路由已补上");
