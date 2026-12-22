const dock = document.querySelector('.otv-param-dock');
const out = { dockFound: !!dock };
if (dock) {
  const r = dock.getBoundingClientRect();
  out.dockRect = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  // 找 dock 里显示当前节点标题的元素（文本较短的标题类元素）
  const cands = [...dock.querySelectorAll('h1,h2,h3,h4,div,span,p')]
    .filter((e) => {
      const t = (e.textContent || '').trim();
      return t && t.length < 40 && e.children.length === 0;
    })
    .slice(0, 25)
    .map((e) => {
      const b = e.getBoundingClientRect();
      return { tag: e.tagName, cls: String(e.className || '').slice(0, 44), text: (e.textContent || '').trim(), y: Math.round(b.top), h: Math.round(b.height) };
    });
  out.candidates = cands;
}
return JSON.stringify(out, null, 2);
