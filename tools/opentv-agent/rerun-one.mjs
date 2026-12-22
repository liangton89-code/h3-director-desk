// 重跑指定视频节点: node rerun-one.mjs vid-shot-02 vid-shot-06
import fs from 'node:fs';
const projectId = 'proj-b7a7f9e3';
const canvasId = 'canvas-1';
const rt = JSON.parse(fs.readFileSync('C:\\Users\\Administrator\\.opentv\\runtime.json', 'utf8'));
const hdr = { 'X-OpenTV-Token': rt.apiToken, 'Content-Type': 'application/json' };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const ids = process.argv.slice(2);
const terminal = new Set(['completed', 'error', 'cancelled', 'failed']);

for (const id of ids) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await fetch(`${rt.origin}/api/projects/${projectId}/canvases/${canvasId}/nodes/${encodeURIComponent(id)}/run`, { method: 'POST', headers: hdr, body: '{}' });
    const txt = await res.text();
    let j = {}; try { j = JSON.parse(txt); } catch {}
    if (res.status !== 202 || !j.jobId) { log(`✗ ${id} 提交失败 ${res.status} ${txt.slice(0, 150)}`); break; }
    log(`提交 ${id} (第 ${attempt} 次) → ${j.jobId}`);
    let state = 'queued', err = '';
    const t0 = Date.now();
    while (true) {
      await new Promise((r) => setTimeout(r, 10000));
      const r = await fetch(`${rt.origin}/api/jobs/${j.jobId}?projectId=${projectId}`, { headers: hdr });
      if (!r.ok) continue;
      const d = (await r.json()).job;
      state = d.status; err = d.error || '';
      if (terminal.has(state)) break;
      if ((Date.now() - t0) / 1000 > 900) { state = 'timeout'; break; }
      log(`  ${id} ${state} ${Math.round((Date.now() - t0) / 1000)}s`);
    }
    log(`→ ${id} ${state} ${String(err).slice(0, 140)}`);
    if (state === 'completed') break;
  }
}
const canvas = (await (await fetch(`${rt.origin}/api/projects/${projectId}/canvases/${canvasId}`, { headers: hdr })).json()).canvas;
for (const id of ids) {
  const n = canvas.nodes.find((x) => x.id === id); const a = n?.data?.outputAssets?.[0];
  log(`${id.padEnd(16)} ${n?.data?.status} ${a ? `${a.width}x${a.height} ${(a.sizeBytes / 1048576).toFixed(2)}MB ${a.relativePath}` : '无产物'}`);
}
