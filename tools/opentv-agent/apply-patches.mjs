#!/usr/bin/env node
/**
 * OpenTV 资源补丁（幂等）：OpenTV 升级/自修复后会覆盖 app-server/chunks，需要重跑本脚本。
 *
 * 三处补丁：
 *  A. 默认 Agent 白名单加入 "doubao"（否则自定义 agent 被强制降级成 opentv-native）
 *  B. 解除 sglang 通道的单参考图拦截（否则多图参考报「仅支持一张参考图」）
 *  C. sglang 请求体携带 reference_images（否则多张参考图根本发不到本地桥）
 *
 * 用法：node apply-patches.mjs          打补丁 + 重设默认 Agent
 *      node apply-patches.mjs --check  只检查，不写
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CHUNKS = 'D:\\opentv\\resources\\app-server\\chunks';
const checkOnly = process.argv.includes('--check');

const A_OLD = 'var supported=new Set(["codex","claude","agy","hermes","dsh"])';
const A_NEW = 'var supported=new Set(["codex","claude","agy","hermes","dsh","doubao"])';
const B_OLD = 'singleInput=provider.kind==="fal"||provider.kind==="wavespeed"||engine==="sglang"';
const B_NEW = 'singleInput=provider.kind==="fal"||provider.kind==="wavespeed"';
const C_ANCHOR = 'payload.last_frame=`data:${resolved.mimeType};base64,${resolved.buffer.toString("base64")}`}';
const C_INJECT =
  'if(opts.referenceImages?.length){let __refs=[];for(let __r of opts.referenceImages.slice(0,8)){let __m=await resolveInputMedia(__r,"ref.png",opts.signal);__refs.push(`data:${__m.mimeType};base64,${__m.buffer.toString("base64")}`)}payload.reference_images=__refs}';

function locate() {
  if (!fs.existsSync(CHUNKS)) return null;
  for (const f of fs.readdirSync(CHUNKS).filter((x) => x.endsWith('.mjs'))) {
    const p = path.join(CHUNKS, f);
    if (fs.statSync(p).size > 12 * 1024 * 1024) continue;
    const raw = fs.readFileSync(p, 'utf8');
    if (raw.includes('argsTemplate') && (raw.includes(A_OLD) || raw.includes(A_NEW) || raw.includes(B_OLD) || raw.includes('当前视频通道仅支持一张参考图'))) {
      return { p, raw };
    }
  }
  return null;
}

/** 截出 generateViaSglangVideo 函数体（从函数名到下一个顶层 async function） */
function sglangSegment(raw) {
  const start = raw.indexOf('async function generateViaSglangVideo');
  if (start < 0) return null;
  const next = raw.indexOf('async function ', start + 40);
  const end = next > start ? next : raw.length;
  return { start, end, body: raw.slice(start, end) };
}

const found = locate();
if (!found) {
  console.error('✗ 没找到 OpenTV chunk（app-server/chunks）。');
  process.exit(1);
}
let { p: target, raw } = found;
const seg = sglangSegment(raw);

const stateA = raw.includes(A_OLD) ? '待打' : raw.includes(A_NEW) ? '已打' : '锚点缺失';
const stateB = raw.includes(B_OLD) ? '待打' : raw.includes(B_NEW) ? '已打' : '锚点缺失';
const stateC = !seg ? '锚点缺失' : seg.body.includes('payload.reference_images=') ? '已打' : seg.body.includes(C_ANCHOR) ? '待打' : '锚点缺失';

console.log(`目标文件：${target}（${Math.round(raw.length / 1024)}KB）`);
console.log(`A 默认 Agent 白名单 : ${stateA}`);
console.log(`B 解除单图拦截      : ${stateB}`);
console.log(`C sglang 多参考图透传: ${stateC}`);

// ── F：本机图像模型声明支持图生图（否则报“当前模型只支持文生图”）─────────
// 0.1.6 / 0.1.7 的别名写法不同，两种锚点都认
const F_VARIANTS = [
  {
    old: 'supportedModes:isTela?["text-to-image","image-to-image"]:["text-to-image"],aliases:["local-h3-image","local/h3-image"]',
    next: 'supportedModes:["text-to-image","image-to-image"],supportsReferenceImages:!0,aliases:["local-h3-image","local/h3-image"]',
  },
  {
    old: 'supportedModes:isTela?["text-to-image","image-to-image"]:["text-to-image"],aliases:[...h3Models[2].aliases]',
    next: 'supportedModes:["text-to-image","image-to-image"],supportsReferenceImages:!0,aliases:[...h3Models[2].aliases]',
  },
];
const fTodo = F_VARIANTS.find((v) => raw.includes(v.old));
const fDone = F_VARIANTS.some((v) => raw.includes(v.next));
console.log('F 本机图像支持图生图 : ' + (fTodo ? '待打' : fDone ? '已打' : '锚点缺失'));

// ── G/H：合成阶段——填满画幅（不留黑边）+ 提编码质量 ──────────────────────
const G_OLD = 'force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black';
const G_NEW = 'force_original_aspect_ratio=increase,crop=${width}:${height}:(iw-ow)/2:(ih-oh)/2';
const H_OLD = 'return["-c:v",encoder,"-preset","fast","-crf","20"]';
const H_NEW = 'return["-c:v",encoder,"-preset","medium","-crf","16"]';

function findChunk(pred) {
  for (const f of fs.readdirSync(CHUNKS).filter((x) => x.endsWith('.mjs'))) {
    const q = path.join(CHUNKS, f);
    if (fs.statSync(q).size > 12 * 1024 * 1024) continue;
    const t = fs.readFileSync(q, 'utf8');
    if (pred(t)) return { q, t };
  }
  return null;
}

const stitch = findChunk((t) => t.includes('async function stitchClips'));
const stateG = !stitch ? '锚点缺失' : stitch.t.includes(G_OLD) ? '待打' : stitch.t.includes(G_NEW) ? '已打' : '锚点缺失';
const stateH = !stitch ? '锚点缺失' : stitch.t.includes(H_OLD) ? '待打' : stitch.t.includes(H_NEW) ? '已打' : '锚点缺失';
console.log('G 合成填满画幅     : ' + stateG);
console.log('H 合成编码 crf16   : ' + stateH);

// ── 前端补丁：让「豆包」在画布对话面板里可用 ─────────────────────────────
const WEB = 'D:\\opentv\\resources\\app-server\\web\\dist\\assets';
const FE_SET_OLD = 'new Set(["codex","claude","agy","hermes","dsh"])';
const FE_SET_NEW = 'new Set(["codex","claude","agy","hermes","dsh","doubao"])';
const FE_FILTER_RE = /\.filter\((\w+)=>!\1\.isCustom&&(\w+)\.has\(\1\.id\)\)/;

function feTargets() {
  if (!fs.existsSync(WEB)) return [];
  return fs.readdirSync(WEB).filter((f) => f.endsWith('.js')).map((f) => path.join(WEB, f))
    .filter((p) => {
      const t = fs.readFileSync(p, 'utf8');
      return t.includes(FE_SET_OLD) || FE_FILTER_RE.test(t);
    });
}

console.log('D 前端 agent 白名单 : ' + (fs.existsSync(WEB) ? (fs.readdirSync(WEB).some((f) => fs.readFileSync(path.join(WEB, f), 'utf8').includes(FE_SET_OLD)) ? '待打' : '已打') : '目录缺失'));
console.log('E 前端放行自定义   : ' + (fs.existsSync(WEB) ? (fs.readdirSync(WEB).some((f) => FE_FILTER_RE.test(fs.readFileSync(path.join(WEB, f), 'utf8'))) ? '待打' : '已打') : '目录缺失'));

// ── J：画布节点标题双击 → 复制标题到剪贴板 ────────────────────────────────
const CANVAS_ANCHOR = 'e.jsxs("span",{className:"otv-node-eyebrow-title",title:Ke,children:[g&&`#${g} `,Ke]})';
const COPY_MARK = '已复制标题';
const COPY_HANDLER = 'onDoubleClick:__e=>{__e.stopPropagation(),__e.preventDefault();const __t=String(y||"").trim();if(!__t)return;const __done=()=>{try{const __d=document.createElement("div");__d.textContent=/^zh/i.test(document.documentElement.lang||navigator.language||"")?"已复制标题":"Title copied";__d.style.cssText="position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:2147483000;background:rgba(18,18,20,.92);color:#fff;font:500 12px/1.4 system-ui,-apple-system,sans-serif;padding:6px 12px;border-radius:999px;pointer-events:none;opacity:0;transition:opacity .18s ease";document.body.appendChild(__d),requestAnimationFrame(()=>{__d.style.opacity="1"}),setTimeout(()=>{__d.style.opacity="0",setTimeout(()=>__d.remove(),260)},1100)}catch{}};const __fb=()=>{try{const __a=document.createElement("textarea");__a.value=__t,__a.style.cssText="position:fixed;top:0;left:0;opacity:0",document.body.appendChild(__a),__a.focus(),__a.select(),document.execCommand("copy"),__a.remove(),__done()}catch{}};try{navigator.clipboard&&navigator.clipboard.writeText?navigator.clipboard.writeText(__t).then(__done,__fb):__fb()}catch{__fb()}},';
const CANVAS_NEW = CANVAS_ANCHOR.replace('title:Ke,', 'title:Ke,' + COPY_HANDLER);

function canvasTarget() {
  if (!fs.existsSync(WEB)) return null;
  for (const f of fs.readdirSync(WEB).filter((x) => x.endsWith('.js'))) {
    const p = path.join(WEB, f);
    if (fs.statSync(p).size > 3 * 1024 * 1024) continue;
    const t = fs.readFileSync(p, 'utf8');
    if (t.includes(CANVAS_ANCHOR) || t.includes(COPY_MARK)) return { p, t };
  }
  return null;
}

const cv = canvasTarget();
const stateJ = !cv ? '锚点缺失' : cv.t.includes(COPY_MARK) ? '已打' : '待打';
console.log('J 节点标题双击复制 : ' + stateJ);

// 前端资源带 immutable 缓存头，改了内容必须换 URL 才会重新加载。
// 注意：OpenTV 渲染进程走 app:// 协议，资源 URL 带 ?v= 查询串会直接崩（window_error），
// 所以只能用「改文件名」换 URL，绝不能用查询串。
function invalidateCanvasPage(stamp, justPatched) {
  const DIST = path.join(WEB, '..');
  const htmlPath = path.join(DIST, 'index.html');
  if (!fs.existsSync(htmlPath)) return;
  let html = fs.readFileSync(htmlPath, 'utf8');
  if (html.includes('?v=')) {
    fs.copyFileSync(htmlPath, `D:\\director\\data\\out\\index.html.bak-${stamp}`);
    html = html.replace(/(\/assets\/[A-Za-z0-9_.-]+\.js)\?v=\d+/g, '$1');
    fs.writeFileSync(htmlPath, html, 'utf8');
    console.log('✓ 已清掉 index.html 里残留的 ?v= 查询串（app:// 不支持）');
  }
  const entry = /\/assets\/(index-[A-Za-z0-9_-]+\.js)/.exec(html);
  if (!entry || !cv) return;
  const entryPath = path.join(WEB, entry[1]);
  if (!fs.existsSync(entryPath)) return;
  let t = fs.readFileSync(entryPath, 'utf8');
  // 顺手清掉历史遗留的 ?v=
  if (t.includes('CanvasPage-') && /\?v=\d+/.test(t)) {
    t = t.replace(/(CanvasPage-[A-Za-z0-9_.-]+\.js)\?v=\d+/g, '$1');
    fs.writeFileSync(entryPath, t, 'utf8');
  }
  if (!justPatched) return;
  // 以入口包当前引用为准，取画布包文件名（可能已带 -pXXXXXX 后缀）
  const ref = /CanvasPage-[A-Za-z0-9_-]+\.js/.exec(t);
  if (!ref) return;
  const curBase = ref[0];
  const curPath = path.join(WEB, curBase);
  if (!fs.existsSync(curPath)) return;
  const ext = path.extname(curBase);
  const stem = curBase.slice(0, -ext.length).replace(/-p\d+$/, '');
  const newName = `${stem}-p${stamp.slice(-6)}${ext}`;
  if (newName === curBase) return;
  fs.copyFileSync(curPath, path.join(WEB, newName));
  fs.unlinkSync(curPath);
  t = t.split(curBase).join(newName);
  fs.copyFileSync(entryPath, `D:\\director\\data\\out\\${entry[1]}.bak-${stamp}`);
  fs.writeFileSync(entryPath, t, 'utf8');
  console.log(`✓ 缓存穿透（改名换 URL）：${curBase} → ${newName}`);
}

if (checkOnly) process.exit(0);

for (const p of feTargets()) {
  let t = fs.readFileSync(p, 'utf8');
  const orig = t;
  if (t.includes(FE_SET_OLD)) t = t.split(FE_SET_OLD).join(FE_SET_NEW);
  t = t.replace(FE_FILTER_RE, (m, a, s) => `.filter(${a}=>${s}.has(${a}.id)||${a}.isCustom)`);
  if (t !== orig) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    fs.copyFileSync(p, `D:\\director\\data\\out\\${path.basename(p)}.bak-${stamp}`);
    fs.writeFileSync(p, t, 'utf8');
    console.log(`✓ 前端补丁：${path.basename(p)}`);
  }
}

if (cv && cv.t.includes(CANVAS_ANCHOR) && !cv.t.includes(COPY_MARK)) {
  const stampJ = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const bakJ = `D:\\director\\data\\out\\${path.basename(cv.p)}.bak-${stampJ}`;
  fs.copyFileSync(cv.p, bakJ);
  fs.writeFileSync(cv.p, cv.t.replace(CANVAS_ANCHOR, CANVAS_NEW), 'utf8');
  const cj = spawnSync(process.execPath, ['--check', cv.p], { encoding: 'utf8' });
  console.log(`✓ 前端补丁 J（双击标题复制）写入 ${path.basename(cv.p)}，备份 ${bakJ}${cj.status === 0 ? '，语法通过' : '，✗语法失败：' + (cj.stderr || '').slice(0, 300)}`);
  if (cj.status !== 0) process.exit(2);
  invalidateCanvasPage(stampJ, true);
} else if (cv && cv.t.includes(COPY_MARK)) {
  const stampB = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  invalidateCanvasPage(stampB, false);
}

// ── K：把「双击复制标题」的命中面积从 6px 高的文字扩到整个节点 ────────────
// 画布缩小时标题条只有几像素高，几乎点不中；这里用文档级捕获委托兜底：
// 标题文字 > 标题条 > 节点卡片（媒体区除外，保留“双击打开编辑器”）
const K_MARK = '__otvTitleCopy';
const K_CODE = `;(function(){try{
if(window.__otvTitleCopy||!document||!document.addEventListener)return;window.__otvTitleCopy=1;
var SEL=".otv-node-eyebrow-title",EYE=".otv-node-eyebrow",NODE=".otv-node";
var SKIP=".otv-media-stage,.otv-stage3d-card-stage,.otv-editor-empty,.otv-node-actions,.otv-param-dock,.otv-param-dock-wrap,.otv-dock-popover,.otv-toast-stack,.otv-asset-recovery";
function clean(t){t=String(t||"").replace(/\\s+/g," ").trim();t=t.replace(/^#\\d+\\s*/,"");t=t.replace(/^(当前分支|其他分支|其它分支|原分支)\\s*·\\s*/,"");t=t.replace(/^(Current|Other|Original) branch\\s*·\\s*/i,"");return t;}
function toast(txt){try{var d=document.createElement("div");d.textContent=txt;d.style.cssText="position:fixed;left:50%;bottom:56px;transform:translateX(-50%);z-index:2147483000;background:rgba(18,18,20,.92);color:#fff;font:500 12px/1.4 system-ui,-apple-system,sans-serif;padding:6px 12px;border-radius:999px;pointer-events:none;opacity:0;transition:opacity .18s ease;max-width:70vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";document.body.appendChild(d);requestAnimationFrame(function(){d.style.opacity="1"});setTimeout(function(){d.style.opacity="0";setTimeout(function(){d.remove()},260)},1100)}catch(e){}}
function copy(text){function done(){toast("已复制标题")}
 function fb(){try{var a=document.createElement("textarea");a.value=text;a.style.cssText="position:fixed;top:0;left:0;opacity:0";document.body.appendChild(a);a.focus();a.select();document.execCommand("copy");a.remove();done()}catch(e){}}
 try{if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(done,fb);return}}catch(e){}
 fb();}
document.addEventListener("dblclick",function(e){var t=e.target;if(!t||!t.closest)return;
 var el=t.closest(SEL);
 if(!el){var eye=t.closest(EYE);if(eye)el=eye.querySelector(SEL);}
 if(!el){var node=t.closest(NODE);if(node&&!t.closest(SKIP))el=node.querySelector(SEL);}
 if(!el&&e.clientX&&!t.closest(".otv-media-stage")){var best=null,bd=1e9,eyes=document.querySelectorAll(EYE);
  for(var i=0;i<eyes.length;i++){var rr=eyes[i].getBoundingClientRect();
   var dx=Math.max(rr.left-e.clientX,0,e.clientX-rr.right),dy=Math.max(rr.top-e.clientY,0,e.clientY-rr.bottom),dd=Math.sqrt(dx*dx+dy*dy);
   if(dd<bd){bd=dd;best=eyes[i];}}
  if(best&&bd<=8)el=best.querySelector(SEL);}
 if(!el)return;var name=clean(el.textContent);if(!name)return;
 e.preventDefault();e.stopPropagation();copy(name);},true);
}catch(e){}})();`;

{
  const kt = canvasTarget();
  if (kt && !kt.t.includes(K_MARK)) {
    const stampK = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const bakK = `D:\\director\\data\\out\\${path.basename(kt.p)}.bak-${stampK}`;
    fs.copyFileSync(kt.p, bakK);
    fs.appendFileSync(kt.p, '\n' + K_CODE + '\n', 'utf8');
    const ck = spawnSync(process.execPath, ['--check', kt.p], { encoding: 'utf8' });
    console.log(`✓ 前端补丁 K（扩大双击命中区）写入 ${path.basename(kt.p)}，备份 ${bakK}${ck.status === 0 ? '，语法通过' : '，✗语法失败：' + (ck.stderr || '').slice(0, 300)}`);
    if (ck.status !== 0) process.exit(2);
    invalidateCanvasPage(stampK, true);
  } else if (kt && kt.t.includes(K_MARK)) {
    // 已装过 K：内容有升级就整段替换，保证幂等
    const s = kt.t.indexOf(';(function(){try{\nif(window.__otvTitleCopy');
    const TAIL = '}catch(e){}})();';
    const e = s >= 0 ? kt.t.indexOf(TAIL, s) + TAIL.length : -1;
    if (s >= 0 && e > s) {
      const rebuilt = kt.t.slice(0, s) + K_CODE + kt.t.slice(e);
      if (rebuilt !== kt.t) {
        const stampK2 = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        fs.copyFileSync(kt.p, `D:\\director\\data\\out\\${path.basename(kt.p)}.bak-${stampK2}`);
        fs.writeFileSync(kt.p, rebuilt, 'utf8');
        const ck2 = spawnSync(process.execPath, ['--check', kt.p], { encoding: 'utf8' });
        console.log(`✓ 前端补丁 K 升级（扩大双击命中区），备份 ${path.basename(kt.p)}.bak-${stampK2}${ck2.status === 0 ? '，语法通过' : '，✗语法失败'}`);
        if (ck2.status !== 0) process.exit(2);
        invalidateCanvasPage(stampK2, true);
      }
    }
  }
}

let next = raw;
let changed = 0;
if (next.includes(A_OLD)) { next = next.replace(A_OLD, A_NEW); changed++; }
if (next.includes(B_OLD)) { next = next.replace(B_OLD, B_NEW); changed++; }
if (fTodo && next.includes(fTodo.old)) { next = next.replace(fTodo.old, fTodo.next); changed++; }
if (seg && !seg.body.includes('payload.reference_images=') && seg.body.includes(C_ANCHOR)) {
  const patchedBody = seg.body.replace(C_ANCHOR, `${C_ANCHOR}${C_INJECT}`);
  next = next.slice(0, seg.start) + patchedBody + next.slice(seg.end);
  changed++;
}

if (changed) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const bak = `D:\\director\\data\\out\\${path.basename(target)}.bak-${stamp}`;
  fs.copyFileSync(target, bak);
  fs.writeFileSync(target, next, 'utf8');
  console.log(`\n✓ 写入 ${changed} 处补丁，备份 ${bak}`);
} else {
  console.log('\n· 无需改动（已是补丁后状态）');
}

// G/H 落在 stitch 所在的 chunk（与 A–F 通常不是同一个文件）
if (stitch && (stitch.t.includes(G_OLD) || stitch.t.includes(H_OLD))) {
  let t = stitch.t;
  if (t.includes(G_OLD)) t = t.split(G_OLD).join(G_NEW);
  if (t.includes(H_OLD)) t = t.split(H_OLD).join(H_NEW);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const bak = `D:\\director\\data\\out\\${path.basename(stitch.q)}.bak-${stamp}`;
  fs.copyFileSync(stitch.q, bak);
  fs.writeFileSync(stitch.q, t, 'utf8');
  const c2 = spawnSync(process.execPath, ['--check', stitch.q], { encoding: 'utf8' });
  console.log(`✓ 合成补丁 G/H 写入 ${path.basename(stitch.q)}，备份 ${bak}${c2.status === 0 ? '，语法通过' : '，✗语法失败：' + (c2.stderr || '').slice(0, 300)}`);
  if (c2.status !== 0) process.exit(2);
}

const chk = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
console.log(chk.status === 0 ? '✓ node --check 通过' : `✗ node --check 失败：${(chk.stderr || '').slice(0, 400)}`);
if (chk.status !== 0) process.exit(2);

const inst = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'install.mjs');
if (fs.existsSync(inst)) {
  const ir = spawnSync(process.execPath, [inst, '--default'], { encoding: 'utf8' });
  console.log((ir.stdout || ir.stderr || '').trim());
}
console.log('\n重启 OpenTV 后生效。');
