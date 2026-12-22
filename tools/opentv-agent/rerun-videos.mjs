// 批量重跑画布里所有视频节点（顺序提交，tela 单队列串行渲染）
// 用法: node rerun-videos.mjs [projectId] [canvasId]
import fs from 'node:fs';

const projectId = process.argv[2] || 'proj-b7a7f9e3';
const canvasId = process.argv[3] || 'canvas-1';
const rt = JSON.parse(fs.readFileSync('C:\\Users\\Administrator\\.opentv\\runtime.json', 'utf8'));
const base = rt.origin;
const hdr = { 'X-OpenTV-Token': rt.apiToken, 'Content-Type': 'application/json' };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const getCanvas = async () => (await (await fetch(`${base}/api/projects/${projectId}/canvases/${canvasId}`, { headers: hdr })).json()).canvas;

let canvas = await getCanvas();
const bak = `D:\\director\\data\\out\\canvas-${projectId}-${canvasId}-before-regen-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.json`;
fs.writeFileSync(bak, JSON.stringify({ canvas }, null, 2));
log('画布备份', bak, 'rev', canvas.revision);

const nodes = canvas.nodes.filter((n) => n?.data?.nodeType === 'video');
const order = ['vid-shot-01','vid-shot-02','vid-shot-03','vid-shot-04a-clean','vid-shot-04b2','vid-shot-05a','vid-shot-05b','vid-shot-05c','vid-shot-06'];
const targets = order.map((id) => nodes.find((n) => n.id === id)).filter(Boolean);
log('待重跑视频节点', targets.length, ':', targets.map((n) => n.id).join(', '));

const jobs = [];
for (const n of targets) {
  const res = await fetch(`${base}/api/projects/${projectId}/canvases/${canvasId}/nodes/${encodeURIComponent(n.id)}/run`, { method: 'POST', headers: hdr, body: '{}' });
  const txt = await res.text();
  let j = null; try { j = JSON.parse(txt); } catch {}
  if (res.status === 202 && j?.jobId) { jobs.push({ node: n.id, jobId: j.jobId, state: 'queued' }); log(`提交 ${n.id} → ${j.jobId}`); }
  else { jobs.push({ node: n.id, jobId: null, state: 'submit_failed' }); log(`✗ 提交失败 ${n.id}: ${res.status} ${txt.slice(0, 160)}`); }
}

const terminal = new Set(['completed', 'error', 'cancelled', 'failed']);
const t0 = Date.now();
while (true) {
  await new Promise((r) => setTimeout(r, 12000));
  let pending = 0;
  for (const j of jobs) {
    if (!j.jobId || terminal.has(j.state)) continue;
    const r = await fetch(`${base}/api/jobs/${j.jobId}?projectId=${projectId}`, { headers: hdr });
    if (!r.ok) { pending++; continue; }
    const d = (await r.json()).job;
    j.state = d.status; j.message = d.message; j.error = d.error;
    if (!terminal.has(d.status)) pending++;
  }
  const done = jobs.filter((j) => terminal.has(j.state)).length;
  log(`[${Math.round((Date.now() - t0) / 1000)}s] 完成 ${done}/${jobs.length}  ` + jobs.map((j) => `${j.node}:${j.state}`).join('  '));
  if (done >= jobs.length) break;
  if ((Date.now() - t0) / 1000 > 3600) { log('总超时 60 分钟，停止轮询'); break; }
}

canvas = await getCanvas();
log('--- 结果 ---');
for (const id of order) {
  const n = canvas.nodes.find((x) => x.id === id);
  if (!n) continue;
  const a = n.data.outputAssets?.[0];
  log(`${id.padEnd(18)} ${String(n.data.status).padEnd(10)} ${a ? `${a.width}x${a.height} ${(a.sizeBytes / 1048576).toFixed(2)}MB ${a.relativePath}` : '无产物'}${n.data.errorMessage ? ' ERR: ' + String(n.data.errorMessage).slice(0, 120) : ''}`);
}
