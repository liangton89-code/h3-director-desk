const node = document.querySelectorAll('.otv-node')[1];
const kids = [...node.querySelectorAll('*')]
  .map((e) => {
    const r = e.getBoundingClientRect();
    return { tag: e.tagName, cls: String(e.className || '').slice(0, 46), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
  })
  .filter((x) => x.rect[2] > 20 && x.rect[3] > 10)
  .slice(0, 14);
const nr = node.getBoundingClientRect();
const nr2 = [Math.round(nr.left), Math.round(nr.top), Math.round(nr.width), Math.round(nr.height)];
// 在节点内找一个「既不在媒体区、也不在按钮区」的采样点
const inSkip = (x, y) => {
  const el = document.elementFromPoint(x, y);
  return el ? (el.closest('.otv-media-stage,.otv-node-actions,.otv-stage3d-card-stage') ? el.className || el.tagName : false) : 'out';
};
const samples = [];
for (let dy = 8; dy < nr.height; dy += 10) {
  const y = Math.round(nr.top + dy);
  for (let dx = 6; dx < nr.width; dx += 20) {
    const x = Math.round(nr.left + dx);
    const s = inSkip(x, y);
    if (s === false) samples.push([x, y]);
  }
}
return JSON.stringify({ nodeRect: nr2, kids, freePoints: samples.slice(0, 6) }, null, 2);
