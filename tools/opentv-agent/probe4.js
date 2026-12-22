const el = document.querySelectorAll('.otv-node-eyebrow-title')[1];
const chain = [];
let n = el;
for (let i = 0; i < 6 && n; i++) {
  const r = n.getBoundingClientRect();
  chain.push({
    tag: n.tagName,
    cls: String(n.className || '').slice(0, 80),
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    hasTitleChild: !!n.querySelector?.('.otv-node-eyebrow-title'),
  });
  n = n.parentElement;
}
return JSON.stringify({ chain, zoomGuess: null }, null, 2);
