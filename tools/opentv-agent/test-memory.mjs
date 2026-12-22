// 端到端验证：豆包 Agent 是否能在第二轮记住第一轮内容
import fs from 'node:fs';

const RT = JSON.parse(fs.readFileSync('C:\\Users\\Administrator\\.opentv\\runtime.json', 'utf8'));
const H = { 'X-OpenTV-Token': RT.apiToken, 'Content-Type': 'application/json' };
const PROJECT = 'proj-b7a7f9e3';

async function api(path, init = {}) {
  const res = await fetch(`${RT.origin}${path}`, { headers: H, ...init });
  const txt = await res.text();
  let json = null;
  try { json = JSON.parse(txt); } catch { /* ignore */ }
  return { status: res.status, json, txt };
}

const created = await api(`/api/projects/${PROJECT}/agent/sessions`, {
  method: 'POST',
  body: JSON.stringify({ agentId: 'doubao', modelId: 'default', title: '记忆测试' }),
});
console.log('create', created.status, JSON.stringify(created.json).slice(0, 300));
const sid = created.json?.session?.id || created.json?.id;
if (!sid) process.exit(1);

async function say(text, wait = 180) {
  const r = await api(`/api/projects/${PROJECT}/agent/sessions/${sid}/messages?wait=${wait}`, {
    method: 'POST',
    body: JSON.stringify({ content: text }),
  });
  console.log(`\n>>> ${text}\n<<< ${r.status}`, JSON.stringify(r.json).slice(0, 600));
  return r;
}

await say('记住一个暗号：橘子。这一轮只用一句话确认收到，不要调用任何工具。');
await new Promise((r) => setTimeout(r, 3000));
await say('刚才我给你的暗号是什么？只回答暗号本身，不要调用任何工具。');

const detail = await api(`/api/projects/${PROJECT}/agent/sessions/${sid}`);
const msgs = detail.json?.session?.messages || detail.json?.messages || [];
console.log('\n===== 会话消息 =====');
for (const m of msgs) {
  console.log(`[${m.role}] ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 220)}`);
}
console.log('sid=' + sid);
