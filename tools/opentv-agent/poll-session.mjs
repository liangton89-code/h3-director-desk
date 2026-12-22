// 轮询会话，直到出现 assistant 回复
import fs from 'node:fs';

const RT = JSON.parse(fs.readFileSync('C:\\Users\\Administrator\\.opentv\\runtime.json', 'utf8'));
const H = { 'X-OpenTV-Token': RT.apiToken };
const PROJECT = 'proj-b7a7f9e3';
const sid = process.argv[2];

for (let i = 0; i < 40; i++) {
  const res = await fetch(`${RT.origin}/api/projects/${PROJECT}/agent/sessions/${sid}`, { headers: H });
  const j = await res.json();
  const s = j.session || j;
  const msgs = s.messages || [];
  console.log(`[${i}] state=${s.state} msgs=${msgs.length}`);
  const assistants = msgs.filter((m) => m.role === 'assistant');
  if (assistants.length >= 2 && s.state === 'idle') {
    console.log('\n===== 会话消息 =====');
    for (const m of msgs) console.log(`[${m.role}] ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 260)}`);
    break;
  }
  await new Promise((r) => setTimeout(r, 6000));
}
