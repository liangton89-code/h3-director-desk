// 把画布里所有视频节点的 generateAudio 置为 false（OpenTV 端界面上也显示“无音轨”）
// 用法: node set-node-audio-off.mjs [projectId] [canvasId]
import fs from 'node:fs';

const projectId = process.argv[2] || 'proj-b7a7f9e3';
const canvasId = process.argv[3] || 'canvas-1';
const rt = JSON.parse(fs.readFileSync('C:\\Users\\Administrator\\.opentv\\runtime.json', 'utf8'));
const base = rt.origin;
const hdr = { 'X-OpenTV-Token': rt.apiToken, 'Content-Type': 'application/json' };

const res = await fetch(`${base}/api/projects/${projectId}/canvases/${canvasId}`, { headers: hdr });
const body = await res.json();
const canvas = body.canvas;
const bak = `D:\\director\\data\\out\\canvas-${projectId}-${canvasId}-audiofix-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.json`;
fs.writeFileSync(bak, JSON.stringify(body, null, 2));
console.log('备份', bak, 'rev', canvas.revision);

let n = 0;
for (const node of canvas.nodes) {
  if (node?.data?.nodeType === 'video' && node.data.generateAudio !== false) {
    node.data.generateAudio = false;
    n++;
  }
}
if (!n) { console.log('· 所有视频节点已是 generateAudio:false'); process.exit(0); }

const put = await fetch(`${base}/api/projects/${projectId}/canvases/${canvasId}`, {
  method: 'PUT',
  headers: hdr,
  body: JSON.stringify({ nodes: canvas.nodes, expectedRevision: canvas.revision }),
});
const txt = await put.text();
console.log(put.status, txt.slice(0, 300), `改了 ${n} 个节点`);
