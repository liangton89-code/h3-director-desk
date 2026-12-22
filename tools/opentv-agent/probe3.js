const titles = [...document.querySelectorAll('.otv-node-eyebrow-title')];
const rows = titles.slice(0, 6).map((el) => {
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const hit = document.elementFromPoint(cx, cy);
  const cs = getComputedStyle(el);
  return {
    text: (el.textContent || '').trim().slice(0, 22),
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    pointerEvents: cs.pointerEvents,
    inViewport: r.width > 0 && r.top >= 0 && r.bottom <= innerHeight,
    hitTag: hit ? hit.tagName + '.' + (hit.className || '').toString().slice(0, 40) : null,
    hitIsTitle: !!(hit && hit.closest && hit.closest('.otv-node-eyebrow-title')),
  };
});
return JSON.stringify({ vw: innerWidth, vh: innerHeight, rows }, null, 2);
