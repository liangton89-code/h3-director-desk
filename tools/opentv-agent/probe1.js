const titles = [...document.querySelectorAll('.otv-node-eyebrow-title')];
const out = {
  url: location.href,
  ready: document.readyState,
  titleCount: titles.length,
  sample: titles.slice(0, 5).map((e) => ({ text: (e.textContent || '').trim().slice(0, 40), dbl: !!e.ondblclick })),
  // 从资源时间里看画布包含哪个文件名（判断是否加载了 -j1 版本）
  scripts: [...document.querySelectorAll('script[type=module]')].map((s) => s.src).slice(0, 5),
  resEntries: (performance.getEntriesByType('resource') || [])
    .map((e) => e.name)
    .filter((n) => /CanvasPage|index-7akYnO1A/.test(n)),
};
return JSON.stringify(out, null, 2);
