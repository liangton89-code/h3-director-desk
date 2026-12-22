// 验证「说同意后能接上待确认项」
import fs from 'node:fs';

const RT = JSON.parse(fs.readFileSync('C:\\Users\\Administrator\\.opentv\\runtime.json', 'utf8'));
const H = { 'X-OpenTV-Token': RT.apiToken, 'Content-Type': 'application/json' };
const PROJECT = 'proj-b7a7f9e3';

async function api(p, init = {}) {
  const res = await fetch(`${RT.origin}${p}`, { headers: H, ...init });
  const t = await res.text();
  let j = null; try { j = JSON.parse(t); } catch {}
  return { status: res.status, json: j, txt: t };
}

const created = await api(`/api/projects/${PROJECT}/agent/sessions`, {
  method: 'POST', body: JSON.stringify({ agentId: 'doubao', modelId: 'default', title: '确认记忆测试' }),
});
const sid = created.json.session.id;
console.log('sid=' + sid);

async function say(text) {
  const r = await api(`/api/projects/${PROJECT}/agent/sessions/${sid}/messages`, {
    method: 'POST', body: JSON.stringify({ content: text }),
  });
  console.log(`>>> ${text}\n    ${r.status} ${r.json?.jobId || ''}`);
}

async function waitIdle(expectAssistants) {
  for (let i = 0; i < 60; i++) {
    const d = await api(`/api/projects/${PROJECT}/agent/sessions/${sid}`);
    const s = d.json.session || d.json;
    const a = (s.messages || []).filter((m) => m.role === 'assistant');
    if (a.length >= expectAssistants && s.state === 'idle') return s;
    await new Promise((r) => setTimeout(r, 5000));
  }
  return null;
}

await say('把 vid-shot-01 的 generateAudio 改成 true，这一轮只给改动预览、先不要写入。');
const s1 = await waitIdle(1);
console.log('\n--- 第一轮回复 ---\n' + String(s1.messages.at(-1).content).slice(0, 900));

await say('同意');
const s2 = await waitIdle(2);
console.log('\n--- 第二轮回复 ---\n' + String(s2.messages.at(-1).content).slice(0, 900));
console.log('\nsid=' + sid);
