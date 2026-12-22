const errs = [];
const onErr = (e) => errs.push('error: ' + (e.message || e.reason || ''));
window.addEventListener('error', onErr, true);
window.addEventListener('unhandledrejection', onErr, true);

const titles = [...document.querySelectorAll('.otv-node-eyebrow-title')];
const el = titles[1] || titles[0];
const r = el.getBoundingClientRect();
const base = { bubbles: true, cancelable: true, view: window, detail: 2 };
const x = r.left + r.width / 2;
const y = r.top + r.height / 2;

// 模拟一次真实双击序列
el.dispatchEvent(new MouseEvent('mousedown', { ...base, clientX: x, clientY: y }));
el.dispatchEvent(new MouseEvent('mouseup', { ...base, clientX: x, clientY: y }));
el.dispatchEvent(new MouseEvent('click', { ...base, clientX: x, clientY: y }));
el.dispatchEvent(new MouseEvent('dblclick', { ...base, clientX: x, clientY: y }));
await new Promise((res) => setTimeout(res, 200));

const toast = [...document.querySelectorAll('body *')]
  .filter((d) => !d.children.length && /已复制标题|Title copied/.test(d.textContent || ''))
  .map((d) => d.textContent.trim());

let clip = null;
try { clip = await navigator.clipboard.readText(); } catch (e) { clip = '读取剪贴板失败: ' + e.name; }

window.removeEventListener('error', onErr, true);
window.removeEventListener('unhandledrejection', onErr, true);
return JSON.stringify({ target: (el.textContent || '').trim(), errs, toast, clip }, null, 2);
