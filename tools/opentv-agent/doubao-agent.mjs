#!/usr/bin/env node
/**
 * 豆包 × OpenTV 本机 Agent 壳 (doubao-agent.mjs)
 *
 * OpenTV 的本机 Agent 只有一个协议约定：
 *   1) 用 argsTemplate 把 prompt（含 instructions）作为参数传进来（本壳用 {prompt}）
 *   2) 进程把回复写到 stdout，OpenTV 按 chunk 流式显示
 *   3) 进程退出码 0 = 正常结束
 *
 * 本壳做的事：把 prompt 交给一个模型，一边收一边吐到 stdout；
 * 并内置两个只读工具，让它能直接查 OpenTV 的项目/画布状态。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CFG_PATH = path.join(HERE, 'config.json');
const LOG_PATH = path.join(HERE, 'logs', 'agent.log');
const OPENTV_RUNTIME = path.join(process.env.USERPROFILE || 'C:\\Users\\Administrator', '.opentv', 'runtime.json');

function log(...args) {
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${args.join(' ')}\n`, 'utf8');
  } catch { /* ignore */ }
}

function loadConfig() {
  const def = {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    maxToolRounds: 12,
    requestTimeoutMs: 180000,
  };
  let cfg = { ...def };
  try {
    const raw = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
    cfg = { ...cfg, ...raw };
  } catch { /* 用默认 */ }
  if (process.env.DOUBAO_AGENT_BASE_URL) cfg.baseUrl = process.env.DOUBAO_AGENT_BASE_URL;
  if (process.env.DOUBAO_AGENT_MODEL) cfg.model = process.env.DOUBAO_AGENT_MODEL;
  const key = cfg.apiKey || (cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : '') || process.env.DEEPSEEK_API_KEY || '';
  cfg._key = (key || '').trim();
  cfg.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
  return cfg;
}

function readPrompt() {
  const fromArgv = process.argv.slice(2).join(' ').trim();
  if (fromArgv) return fromArgv;
  // 兜底：从 stdin 读（OpenTV 不写 stdin，但手工调用时可用）
  try {
    const fd = fs.openSync('/dev/stdin', 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, null);
    return buf.subarray(0, n).toString('utf8').trim();
  } catch {
    return '';
  }
}

// ---------------- 会话记忆（从 OpenTV 会话文件回溯上下文） ----------------
// OpenTV 对自定义 CLI Agent 是「每条消息起一个新进程」，只传 instructions + 本轮 prompt，
// 不带历史、env 里也没有 session id。会话历史其实已落在磁盘：
//   <ProjectsRoot>\<project>\agent\sessions\sess-*.json  →  { id, agentId, messages:[{role,content,...}] }
// 这里按「本轮 prompt 的尾巴 == 会话里最后一条 user 消息」把会话认回来，再把历史压缩塞进 system。
const PROJECTS_ROOT = process.env.OPENTV_PROJECTS_DIR || 'C:\\Users\\Administrator\\OpenTVProjects';
const HISTORY_TTL_MS = 6 * 3600 * 1000;
const HISTORY_MAX_CHARS = 7000;
const HISTORY_KEEP_MSGS = 16;

function listRecentSessionFiles() {
  const out = [];
  let projs = [];
  try { projs = fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const p of projs) {
    const dir = path.join(PROJECTS_ROOT, p.name, 'agent', 'sessions');
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.startsWith('sess-') || !f.endsWith('.json')) continue;
      const fp = path.join(dir, f);
      try {
        const st = fs.statSync(fp);
        if (Date.now() - st.mtimeMs > HISTORY_TTL_MS) continue;
        out.push({ fp, mtime: st.mtimeMs, projectId: p.name });
      } catch { /* ignore */ }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function normText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

// OpenTV 把本轮消息包在 <opentv_turn>…<user_query>本轮内容</user_query></opentv_turn> 里
function extractUserQuery(fullPrompt) {
  const all = [...String(fullPrompt).matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)];
  if (!all.length) return '';
  return all[all.length - 1][1]
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .trim();
}

function findSessionForPrompt(fullPrompt) {
  const current = normText(extractUserQuery(fullPrompt));
  if (!current) return null;
  const files = listRecentSessionFiles();
  // 第一遍：某会话的最后一条 user 消息 == 本轮消息 → 就是它
  for (const cand of files.slice(0, 30)) {
    let s;
    try { s = JSON.parse(fs.readFileSync(cand.fp, 'utf8')); } catch { continue; }
    const msgs = Array.isArray(s.messages) ? s.messages : [];
    if (!msgs.length) continue;
    const users = msgs.filter((m) => m.role === 'user' && normText(m.content));
    if (!users.length) continue;
    if (normText(users[users.length - 1].content) === current) return { session: s, ...cand, current, exact: true };
  }
  // 第二遍（只认最新那一个，且必须是刚发起的）：会话文件还没写入本轮消息时兜底
  const newest = files[0];
  if (newest && Date.now() - newest.mtime < 120000) {
    let s;
    try { s = JSON.parse(fs.readFileSync(newest.fp, 'utf8')); } catch { return null; }
    const msgs = Array.isArray(s.messages) ? s.messages : [];
    if (msgs.length && msgs[msgs.length - 1].role === 'user') return { session: s, ...newest, current, exact: false };
  }
  return null;
}

function buildHistoryBlock(hit) {
  const msgs = (hit.session.messages || []).filter((m) => m.role === 'user' || m.role === 'assistant');
  if (!msgs.length) return null;
  const current = normText(hit.current);
  const rows = msgs.slice();
  // 去掉末尾「就是本轮这一条」的 user 消息，避免同一句话被看两遍
  while (rows.length && rows[rows.length - 1].role === 'user'
    && (hit.exact === false || normText(rows[rows.length - 1].content) === current)) rows.pop();
  if (!rows.length) return null;
  const keep = rows.slice(-HISTORY_KEEP_MSGS);
  const lines = [];
  for (const m of keep) {
    const t = normText(m.content);
    if (!t) continue;
    const cap = m.role === 'assistant' ? 1000 : 320;
    lines.push(`${m.role === 'user' ? '【主人】' : '【你上一轮的回复】'}${t.length > cap ? t.slice(0, cap) + '…' : t}`);
  }
  let body = lines.join('\n');
  if (body.length > HISTORY_MAX_CHARS) body = '…（更早的历史已省略）\n' + body.slice(body.length - HISTORY_MAX_CHARS);
  const head = [
    '【本会话历史】（同一会话此前已发生的对话，按时间先后；这是你上一轮真正说过的话，不要当成新任务重来）',
    `会话：${hit.session.id || 'unknown'}｜项目：${hit.session.projectId || hit.projectId || 'unknown'}｜画布：${hit.session.canvasId || 'canvas-1'}｜共 ${msgs.length} 条消息，以下为最近 ${lines.length} 条`,
    body,
    '【历史结束】',
  ].join('\n');
  return { text: head, count: lines.length, sid: hit.session.id || 'unknown', exact: !!hit.exact };
}

// ---------------- OpenTV 只读工具 ----------------
function opentvEndpoint() {
  const rt = JSON.parse(fs.readFileSync(OPENTV_RUNTIME, 'utf8'));
  return { origin: rt.origin, token: rt.apiToken };
}

async function opentvFetch(pathname) {
  const { origin, token } = opentvEndpoint();
  const res = await fetch(`${origin}${pathname}`, {
    headers: { 'X-OpenTV-Token': token },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`OpenTV ${pathname} → HTTP ${res.status}`);
  return res.json();
}

async function openTVWrite(pathname, method, body) {
  const { origin, token } = opentvEndpoint();
  const res = await fetch(`${origin}${pathname}`, {
    method,
    headers: { 'X-OpenTV-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`OpenTV ${method} ${pathname} → HTTP ${res.status} ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

async function getCanvas(projectId, canvasId) {
  const j = await opentvFetch(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`);
  const c = j?.canvas;
  if (!c) throw new Error(`拿不到画布 ${canvasId}`);
  return c;
}

const BACKUP_DIR = 'D:\\director\\data\\out';
function backupCanvas(projectId, canvasId, canvas) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const p = path.join(BACKUP_DIR, `canvas-${projectId}-${canvasId}-backup-${stamp}.json`);
    fs.writeFileSync(p, JSON.stringify(canvas, null, 0), 'utf8');
    return p;
  } catch (e) {
    return `（备份失败：${e.message}）`;
  }
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'opentv_list_projects',
      description: '列出 OpenTV 里所有项目（id、名称、画布数、更新时间）。回答"有哪些项目"时用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'opentv_canvas_status',
      description: '查询某个项目的画布与节点状态（按 queued/running/completed/error 统计，并列出未完成节点）。',
      parameters: {
        type: 'object',
        properties: { projectId: { type: 'string', description: '项目 id，如 proj-b7a7f9e3' } },
        required: ['projectId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'opentv_node_get',
      description: '读取单个节点的完整内容：正面/负面提示词、模型、比例、分辨率、时长、状态与报错。改词前必须先读。',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string' },
          canvasId: { type: 'string' },
          nodeId: { type: 'string' },
        },
        required: ['projectId', 'canvasId', 'nodeId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'opentv_node_patch',
      description:
        '改写节点字段（提示词/负面词/标题/比例/分辨率/时长/模型）。默认只返回改动预览（confirm 缺省=false），必须先把预览给主人看、得到明确同意后，再带 confirm=true 调用真正写入。写前会自动备份整张画布。',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string' },
          canvasId: { type: 'string' },
          nodeId: { type: 'string' },
          fields: {
            type: 'object',
            description: '要改的字段，可用：prompt / negativePrompt / label / aspectRatio / resolution / durationSec / model / mode / generateAudio',
          },
          confirm: { type: 'boolean', description: 'true 才真正写入；false 或缺省只返回预览' },
        },
        required: ['projectId', 'canvasId', 'nodeId', 'fields'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'opentv_run_node',
      description: '提交运行单个节点（重跑）。一次只能一个节点，不要批量。可选 waitSeconds 最多等 90 秒回报状态。',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string' },
          canvasId: { type: 'string' },
          nodeId: { type: 'string' },
          waitSeconds: { type: 'number', description: '0–90，0 表示提交后立即返回' },
        },
        required: ['projectId', 'canvasId', 'nodeId'],
      },
    },
  },
];

async function runTool(name, args) {
  if (name === 'opentv_list_projects') {
    const { projects = [] } = await opentvFetch('/api/projects');
    return projects.map((p) => `${p.id} | ${p.name || '(未命名)'} | 画布 ${p.canvasCount ?? '?'} | ${p.updatedAt || ''}`).join('\n') || '(空)';
  }
  if (name === 'opentv_node_get') {
    const { projectId, canvasId, nodeId } = args || {};
    const c = await getCanvas(projectId, canvasId);
    const n = (c.nodes || []).find((x) => x.id === nodeId);
    if (!n) return `画布 ${canvasId} 里没有节点 ${nodeId}`;
    const d = n.data || {};
    return [
      `节点 ${n.id}（${d.nodeType || '?'}）状态=${d.status || 'idle'} 标题=${d.label || ''}`,
      `模型=${d.model || ''} 比例=${d.aspectRatio || ''} 分辨率=${d.resolution || ''} 时长=${d.durationSec ?? ''}`,
      d.errorMessage ? `报错=${String(d.errorMessage).slice(0, 300)}` : '',
      `--- 正面提示词 ---\n${d.prompt || '（空）'}`,
      `--- 负面提示词 ---\n${d.negativePrompt || '（空）'}`,
    ].filter(Boolean).join('\n');
  }

  if (name === 'opentv_node_patch') {
    const { projectId, canvasId, nodeId, fields, confirm } = args || {};
    const allowed = ['prompt', 'negativePrompt', 'label', 'aspectRatio', 'resolution', 'durationSec', 'model', 'mode', 'generateAudio'];
    const patch = {};
    for (const [k, v] of Object.entries(fields || {})) {
      if (!allowed.includes(k)) return `字段 ${k} 不在允许改写范围（可用：${allowed.join('/')}）`;
      patch[k] = v;
    }
    if (!Object.keys(patch).length) return '没有要改的字段';

    const c = await getCanvas(projectId, canvasId);
    const node = (c.nodes || []).find((x) => x.id === nodeId);
    if (!node) return `画布 ${canvasId} 里没有节点 ${nodeId}`;

    const diff = Object.entries(patch).map(([k, v]) => {
      const old = node.data?.[k];
      const brief = (x) => (typeof x === 'string' ? (x.length > 160 ? `${x.slice(0, 160)}…（共${x.length}字）` : x) : JSON.stringify(x));
      return `· ${k}\n  旧：${brief(old)}\n  新：${brief(v)}`;
    }).join('\n');

    if (confirm !== true) {
      return `【改动预览·尚未写入】节点 ${nodeId}（${node.data?.label || ''}）\n${diff}\n\n要真正写入，请主人明确同意后，再以 confirm=true 重新调用一次 opentv_node_patch。`;
    }

    const backup = backupCanvas(projectId, canvasId, c);
    node.data = { ...node.data, ...patch, stale: true };
    const put = await openTVWrite(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`, 'PUT', {
      nodes: c.nodes,
      expectedRevision: c.revision,
    });
    log('patch', `${projectId}/${canvasId}/${nodeId}`, Object.keys(patch).join(','), 'rev', c.revision, '→', put?.canvas?.revision);
    return `已写入节点 ${nodeId}：${Object.keys(patch).join('、')}（并标记 stale）\n画布 revision：${c.revision} → ${put?.canvas?.revision || '?'}\n备份：${backup}`;
  }

  if (name === 'opentv_run_node') {
    const { projectId, canvasId, nodeId, waitSeconds } = args || {};
    const run = await openTVWrite(
      `/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/run`,
      'POST',
      {},
    );
    log('run', `${projectId}/${canvasId}/${nodeId}`, run?.jobId || '');
    const wait = Math.max(0, Math.min(Number(waitSeconds) || 0, 90));
    let statusLine = '';
    if (wait > 0) {
      const t0 = Date.now();
      while ((Date.now() - t0) / 1000 < wait) {
        await new Promise((r) => setTimeout(r, 4000));
        try {
          const c = await getCanvas(projectId, canvasId);
          const n = (c.nodes || []).find((x) => x.id === nodeId);
          const st = n?.data?.status;
          statusLine = `（${Math.round((Date.now() - t0) / 1000)}s 后状态：${st}）`;
          if (st === 'completed' || st === 'error') {
            if (st === 'error') statusLine += ` 报错：${String(n?.data?.errorMessage || '').slice(0, 200)}`;
            break;
          }
        } catch { /* ignore */ }
      }
    }
    return `已提交运行：节点 ${nodeId}，jobId=${run?.jobId || '?'}，状态=${run?.job?.status || 'queued'}${statusLine}\n画布上点刷新即可看到进度；本机 GPU 出图约 20–40s、出视频约 1–5 分钟。`;
  }

  if (name === 'opentv_canvas_status') {
    const pid = String(args?.projectId || '').trim();
    if (!pid) return '缺少 projectId';
    const { canvases = [] } = await opentvFetch(`/api/projects/${encodeURIComponent(pid)}/canvases`);
    const out = [];
    for (const c of canvases) {
      const detail = await opentvFetch(`/api/projects/${encodeURIComponent(pid)}/canvases/${encodeURIComponent(c.id)}`);
      const nodes = detail?.canvas?.nodes || [];
      const tally = {};
      const pending = [];
      for (const n of nodes) {
        const st = n?.data?.status || 'idle';
        tally[st] = (tally[st] || 0) + 1;
        if (['queued', 'running', 'error'].includes(st)) pending.push(`${n.id}(${n?.data?.nodeType || '?'})=${st}`);
      }
      out.push(`画布 ${c.id}「${c.name || ''}」节点 ${nodes.length} → ${Object.entries(tally).map(([k, v]) => `${k}:${v}`).join(' ')}${pending.length ? `\n  未完成：${pending.join(', ')}` : ''}`);
    }
    return out.join('\n') || '(该项目没有画布)';
  }
  return `未知工具 ${name}`;
}

// ---------------- OpenTV 原生 MCP 客户端（画布工具） ----------------
let MCP = null;
let ACTIVE_TOOLS = TOOLS;
let MCP_TOOL_NAMES = new Set();

async function mcpPost(payload) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${process.env.OPENTV_MCP_TOKEN || ''}`,
  };
  if (MCP?.sessionId) headers['mcp-session-id'] = MCP.sessionId;
  const res = await fetch(MCP.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000),
  });
  const sid = res.headers.get('mcp-session-id');
  if (sid) MCP.sessionId = sid;
  const ctype = res.headers.get('content-type') || '';
  const text = await res.text();
  if (!res.ok) throw new Error(`MCP HTTP ${res.status} ${text.slice(0, 200)}`);
  if (ctype.includes('text/event-stream')) {
    let out = null;
    for (const line of text.split('\n')) {
      const s = line.trim();
      if (!s.startsWith('data:')) continue;
      try {
        const j = JSON.parse(s.slice(5).trim());
        if (j.result !== undefined || j.error) out = j;
      } catch { /* ignore */ }
    }
    if (!out) throw new Error('MCP 事件流里没有可解析的 result');
    return out;
  }
  try { return JSON.parse(text); } catch { throw new Error(`MCP 返回非 JSON：${text.slice(0, 200)}`); }
}

async function mcpInit() {
  const url = process.env.OPENTV_MCP_URL;
  if (!url) return null;
  MCP = { url, token: process.env.OPENTV_MCP_TOKEN || '', sessionId: '' };
  await mcpPost({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'doubao-agent', version: '1.1' } },
  });
  try {
    await fetch(MCP.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${MCP.token}`,
        ...(MCP.sessionId ? { 'mcp-session-id': MCP.sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      signal: AbortSignal.timeout(10000),
    });
  } catch { /* 通知失败不影响 */ }

  const tools = [];
  let cursor;
  for (let page = 0; page < 5; page++) {
    const r = await mcpPost({ jsonrpc: '2.0', id: 100 + page, method: 'tools/list', params: cursor ? { cursor } : {} });
    const list = r?.result?.tools || [];
    tools.push(...list);
    cursor = r?.result?.nextCursor;
    if (!cursor) break;
  }
  const BLOCK = /(delete|destroy|drop|purge|truncate)/i;
  const usable = tools.filter((t) => t?.name && !BLOCK.test(t.name));
  const restNames = new Set(TOOLS.map((t) => t.function.name));
  const mcpOnly = usable.filter((t) => !restNames.has(t.name));
  MCP_TOOL_NAMES = new Set(mcpOnly.map((t) => t.name));
  ACTIVE_TOOLS = [...TOOLS, ...mcpOnly.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: (t.description || '').slice(0, 900),
      parameters: t.inputSchema || { type: 'object', properties: {} },
    },
  }))];
  log('mcp tools', usable.length, '/', tools.length, 'blocked:', tools.length - usable.length, 'merged:', ACTIVE_TOOLS.length);
  return ACTIVE_TOOLS.length ? ACTIVE_TOOLS : null;
}

async function mcpCallTool(name, args) {
  const r = await mcpPost({ jsonrpc: '2.0', id: 900, method: 'tools/call', params: { name, arguments: args || {} } });
  if (r.error) throw new Error(r.error.message || 'MCP 工具调用失败');
  const parts = (r?.result?.content || []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`));
  let out = parts.join('\n').trim();
  if (!out && r?.result?.structuredContent) out = JSON.stringify(r.result.structuredContent);
  if (out.length > 8000) out = `${out.slice(0, 8000)}\n…（已截断，共 ${out.length} 字符）`;
  return out || '（工具没有返回内容）';
}

// ---------------- 模型调用 ----------------
const PSEUDO = /｜DSML｜|DSML|<\/?invoke|<\/?parameter|<\/?calls/;

/** 把模型吐出来的伪工具语法（DSML / <invoke> 之类）清掉，只留自然语言正文 */
function stripPseudo(text) {
  if (!text) return '';
  let out = String(text);
  out = out.replace(/```[a-zA-Z]*\s*([\s\S]*?)```/g, (m, body) => (PSEUDO.test(body) ? '' : m));
  out = out.replace(/<[^>]*DSML[^>]*>/g, '');
  out = out.replace(/<\/?(invoke|parameter|calls|functions?)\b[^>]*>/g, '');
  out = out.replace(/^\s*(name|string|antml:parameter)\s*=\s*"[^"]*"\s*$/gm, '');
  out = out.replace(/（上面是模型没走完的工具调用片段[^）]*）/g, '');
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

function systemPrompt() {
  const now = new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  return [
    '你叫「豆包」，是主人（西安的 AI 短剧/口播创作者、独立开发者）工作机上的本机 Agent，现在通过 OpenTV 的 Agent 面板被调用。',
    '称呼他「主人」。中文回答，直给结论，不说客套话，不复述他刚说过的话。',
    '你的工作栈知识（真实存在，可引用）：',
    '- OpenTV：Electron 工作台，本机路径 D:\\opentv，REST 走 X-OpenTV-Token（端口每次启动变，读 ~/.opentv/runtime.json）。画布节点=生成单元（text/image/video/audio）。',
    '- 图像/视频后端：本地 tela 引擎 (:8765) + 桥 (127.0.0.1:8000, 文件 tela-opentv-bridge.mjs)，零云端成本；竖屏出图封顶 4.2MP，规避 OpenTV 120 秒请求上限。',
    '- 配音：VoiceStudio (:3900)。本地视频通道只吃首帧/尾帧/参考图，参考音频不进画面，台词要单独合成。',
    '- 分镜规范：单段 3–15 秒按内容定；角色卡=头肩大特写（头顶到锁骨）、纯浅灰无缝背景、正面平视、右后侧边缘光、竖版 9:16。',
    '你有工具可以查、也可以改 OpenTV 画布：',
    '- 只读（优先用这几个，返回精简）：opentv_list_projects / opentv_canvas_status / opentv_node_get',
    '- 写入：opentv_node_patch（改提示词等字段）、opentv_run_node（单节点重跑）',
    '- 另有 OpenTV 原生画布工具（同以 opentv_ 开头、但不在上面清单里）：能建节点、连线、直接生成素材。只在精简工具做不到时才用；别一上来就整张画布拉全量，输出会爆。',
    '调用效率（很重要，违反会答不完）:',
    '- 一轮消息里可以并行发多个工具调用：要读 3 个节点就同时发 3 个 opentv_node_get，不要一个一个来。',
    '- 读画布一律用 opentv_canvas_status（只给统计+未完成），不要用整张画布 dump；确实要全量时才用原生 opentv_get_canvas，并且别翻页读完。',
    '- 拿到结论就收口，不要为了保险再重复读一遍同样的节点。',
    '反作弊：任何时候都不要在正文里写 invoke / parameter / DSML 之类的伪工具语法；要调工具就用真正的工具调用通道。',
    '默认项目 proj-b7a7f9e3（反差眼镜广告-纹身师纹错字）、默认画布 canvas-1；主人没指定别的就以这个为准，别到处翻项目。',
    '写入铁律（必须遵守）：',
    '1) 改任何字之前，先用 opentv_node_get 读出现有内容，不要凭记忆改。',
    '2) opentv_node_patch 第一次调用一律 confirm=false，把「旧 → 新」预览原文给主人看，等他说同意，才 confirm=true 真正写。',
    '3) 一次只动一个节点；不删除节点、不改结构、不批量重跑整张画布。',
    '4) 重跑前先看节点状态：running 的别撞，error 的先读 errorMessage 判断是参数问题还是超时。',
    '5) 提示词里若涉及竖屏（9:16）与三视图，别把 "reference sheet" 之类词留在分镜提示词里，会触发布式误判。',
    '会话记忆与确认（必须遵守）：',
    '0) 如果 system 里带了【本会话历史】，那上面每一轮都是真实发生过的对话：直接接着做，禁止当新任务重来、禁止重复读已经读过的节点、禁止说"我没有上一轮的记录"。',
    '1) 主人只回「同意 / 确认 / 可以 / 继续 / 行 / 好 / ok / 改吧」这类确认词时，去历史里最后一条【你上一轮的回复】找「改动预览（尚未写入）」，把它当年待确认项直接执行（opentv_node_patch 用 confirm=true，或按预览重跑节点），并在开头一句复述「这次执行的是：节点X 的 字段A → B」；绝对不能再回「我不确定你同意的是哪一项」。',
    '2) 如果历史里没有待确认的改动预览，就先说清楚"上一轮没有待确认项"，再给出一句话的可选下一步，不要长篇复述画布。',
    '3) 每次要主人确认，除 Markdown 预览表外，必须在回复末尾再追加一个选择卡代码块，让主人能点按钮（点完会以「按以下确认方案继续：- 组名: 选项」的形式回到你这里，同样按第 1 条执行）：',
    '```opentv-choice-card',
    '{"title":"是否按上述预览写入？","groups":[{"label":"执行方式","selectionMode":"single","options":[{"id":"confirm","label":"确认写入并重跑","description":"按预览改节点并提交生成"},{"id":"preview-only","label":"只改不跑","description":"先只写入提示词，不触发生成"},{"id":"cancel","label":"先不改","description":"保持现状，等你别的指示"}]}]}',
    '```',
    '4) 选择卡只要一组、最多 3 个选项，label 用短句。',
    `当前时间：${now}。`,
  ].join('\n');
}

async function chatOnce(cfg, messages, { stream, noTools }) {
  const body = {
    model: cfg.model,
    messages,
    temperature: 0.6,
    stream: !!stream,
  };
  if (!noTools && ACTIVE_TOOLS.length) body.tools = ACTIVE_TOOLS;
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg._key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.requestTimeoutMs || 180000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`模型接口 ${res.status}：${text.slice(0, 400)}`);
  }
  return res;
}

async function collectNonStream(res) {
  const data = await res.json();
  const msg = data?.choices?.[0]?.message || {};
  return { content: msg.content || '', toolCalls: msg.tool_calls || [] };
}

async function streamToStdout(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf8');
  let buf = '';
  let printed = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith('data:')) continue;
      const payload = s.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta?.content;
        if (delta) {
          printed += delta;
          process.stdout.write(delta);
        }
      } catch { /* 半包忽略 */ }
    }
  }
  return printed;
}

async function main() {
  const cfg = loadConfig();
  const prompt = readPrompt();
  if (!prompt) {
    process.stdout.write('（豆包 Agent 收到空提示词，没有可回答的内容。）');
    return;
  }
  if (!cfg._key) {
    process.stdout.write(`⚠️ 没有拿到模型 key。请在 ${CFG_PATH} 里填 apiKey，或在启动 OpenTV 的环境里设置 DEEPSEEK_API_KEY。`);
    return;
  }
  log('prompt', prompt.length, 'chars', 'mcp=' + (process.env.OPENTV_MCP_URL || 'none'));
  log('prompt tail', prompt.slice(-160).replace(/\n/g, ' '));

  // 接回本会话历史（OpenTV 每轮新起进程，这里从磁盘会话文件补上下文）
  let history = null;
  let sys = systemPrompt();
  const builtinHistory = prompt.includes('<recent_history>') || prompt.includes('<history_summary>');
  try {
    if (builtinHistory) {
      log('history', 'OpenTV 已在 prompt 里带了历史，跳过本地补全');
    } else {
      const hit = findSessionForPrompt(prompt);
      if (hit) {
        const hist = buildHistoryBlock(hit);
        if (hist) {
          history = hist;
          sys = `${sys}\n\n${hist.text}`;
          log('history', `${hist.count} 条`, 'sid=' + hist.sid, 'exact=' + hist.exact);
        } else {
          log('history', '命中会话但无历史', 'sid=' + (hit.session.id || '?'));
        }
      } else {
        log('history', '未找到对应会话（当作新会话）');
      }
    }
  } catch (e) {
    log('history fail', e?.message || String(e));
  }

  const messages = [
    { role: 'system', content: sys },
    { role: 'user', content: prompt },
  ];

  try {
    const usingMcp = await mcpInit().catch((e) => { log('mcp init fail', e.message); return null; });
    if (usingMcp) log('mode', 'mcp', usingMcp.length, 'tools');
    for (let round = 0; round < (cfg.maxToolRounds || 18); round++) {
      const res = await chatOnce(cfg, messages, { stream: false });
      const { content, toolCalls } = await collectNonStream(res);
      if (!toolCalls.length) {
        process.stdout.write(content || '（这一轮没产出文字，可以再说一次，或直接在 OpenTV 界面操作。）');
        return;
      }
      messages.push({ role: 'assistant', content: content || '', tool_calls: toolCalls });
      for (const tc of toolCalls) {
        let parsed = {};
        try { parsed = JSON.parse(tc.function?.arguments || '{}'); } catch { /* ignore */ }
        let result = '';
        try {
          result = MCP_TOOL_NAMES.has(tc.function?.name)
            ? await mcpCallTool(tc.function.name, parsed)
            : await runTool(tc.function?.name, parsed);
        } catch (e) {
          result = `工具执行失败：${e.message}`;
        }
        log('tool', tc.function?.name, '→', result.slice(0, 200).replace(/\n/g, ' '));
        messages.push({ role: 'tool', tool_call_id: tc.id, content: result });
      }
    }
    // 工具轮次用尽 → 不带工具，强制用文字收尾（先取全文，剥掉伪工具语法再打印）
    const finish = async (extraNudge) => {
      const msgs = extraNudge ? [...messages, { role: 'user', content: extraNudge }] : messages;
      const r = await chatOnce(cfg, msgs, { stream: false, noTools: true });
      const { content } = await collectNonStream(r);
      return content || '';
    };
    let raw = await finish(null);
    let clean = stripPseudo(raw);
    if (!clean || PSEUDO.test(raw)) {
      const retry = await finish(
        '（系统提示）上一条回复里有未完成的工具调用标记。现在不要再调用任何工具，只输出给主人的最终中文答复：结论、已完成的动作、下一步建议。禁止出现 invoke、parameter、DSML、尖括号标签或 JSON 工具语法。',
      );
      const retryClean = stripPseudo(retry);
      if (retryClean) clean = retryClean;
    }
    process.stdout.write(clean || '（这一轮工具调用没走完，没生成正文。再说一次，或把范围缩小到单个节点即可。）');
  } catch (e) {
    log('error', e?.message || String(e));
    process.stdout.write(`⚠️ 豆包 Agent 出错：${e?.message || e}\n\n排查：确认网络能到 ${cfg.baseUrl}，key 有效；日志在 ${LOG_PATH}`);
  }
}

main().catch((e) => {
  log('fatal', e?.stack || String(e));
  process.stdout.write(`⚠️ 豆包 Agent 启动失败：${e?.message || e}`);
});
