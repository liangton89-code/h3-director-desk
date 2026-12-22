// 副驾「跨轮记忆 + 待确认动作」：豆包这类外部 agent 自己没有面板上下文，
// 由工作台把最近几轮对话和待确认的写操作存在本地，每轮发消息时重新喂给它。
import fs from "node:fs";
import path from "node:path";
import * as store from "./store.mjs";

const FILE = () => path.join(store.DATA_DIR, "copilot-thread.json");
const MAX_TURNS = 60;
const KEEP_TURNS = 12;

function blank() {
  return { turns: [], pending: null };
}

function load() {
  try {
    const raw = fs.readFileSync(FILE(), "utf8").replace(/^\uFEFF/, "");
    const data = JSON.parse(raw);
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function save(data) {
  try {
    fs.mkdirSync(store.DATA_DIR, { recursive: true });
    const tmp = `${FILE()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
    fs.renameSync(tmp, FILE());
  } catch {
    /* 记忆写不进去不该影响对话 */
  }
}

export const keyOf = (projectId) => String(projectId || "").trim() || "_";

export function readThread(projectId) {
  const data = load();
  const row = data[keyOf(projectId)] || blank();
  return { turns: Array.isArray(row.turns) ? row.turns : [], pending: row.pending || null };
}

export function appendTurn(projectId, role, text) {
  const value = String(text || "").trim();
  if (!value) return;
  const data = load();
  const key = keyOf(projectId);
  const row = data[key] || blank();
  const turns = Array.isArray(row.turns) ? row.turns : [];
  turns.push({ at: Date.now(), role, text: value.slice(0, 4000) });
  data[key] = { ...row, turns: turns.slice(-MAX_TURNS) };
  save(data);
}

export function clearThread(projectId) {
  const data = load();
  data[keyOf(projectId)] = blank();
  save(data);
}

/** 每轮要喂给 agent 的「前情提要」；没有历史时返回空串 */
export function digest(projectId, { turns = 6, perTurn = 260 } = {}) {
  const row = readThread(projectId);
  const parts = [];
  const recent = row.turns.slice(-turns * 2);
  if (recent.length) {
    const lines = recent.map((turn) => {
      const who =
        turn.role === "user" ? "主人" : turn.role === "tool" ? "工具结果" : turn.role === "note" ? "更早摘要" : "我";
      const body = String(turn.text || "").replace(/\s+/g, " ").slice(0, perTurn);
      return `${who}：${body}${String(turn.text || "").length > perTurn ? "…" : ""}`;
    });
    parts.push(`【前几轮对话（工作台面板里的连续上下文，从早到晚）】\n${lines.join("\n")}`);
  }
  if (row.pending) {
    parts.push(
      `【上一轮你请主人确认的动作（还没执行）】\n${row.pending.summary}（工具 ${row.pending.tool}，等待主人在面板点按钮；别重复登记同一个动作）`
    );
  }
  return parts.join("\n\n");
}

export function setPending(projectId, action) {
  const data = load();
  const key = keyOf(projectId);
  const row = data[key] || blank();
  const list = Array.isArray(row.pendingList) ? row.pendingList : [];
  data[key] = { ...row, pending: action, pendingList: [...list, action].slice(-5) };
  save(data);
}

export function getPending(projectId, id) {
  const row = readThread(projectId);
  if (!id) return row.pending;
  const list = Array.isArray(row.pendingList) ? row.pendingList : [];
  return list.find((one) => one.id === id) || (row.pending?.id === id ? row.pending : null);
}

export function clearPending(projectId, id) {
  const data = load();
  const key = keyOf(projectId);
  const row = data[key] || blank();
  const list = Array.isArray(row.pendingList) ? row.pendingList : [];
  const left = id ? list.filter((one) => one.id !== id) : [];
  data[key] = {
    ...row,
    pendingList: left,
    pending: row.pending && (!id || row.pending.id === id) ? left[left.length - 1] || null : row.pending
  };
  save(data);
}

/**
 * 从 agent 回复里抽出「待确认写操作」块：
 *   ```h3-confirm
 *   {"tool":"shot_prompt_edit","args":{...},"summary":"改第6镜的分镜词"}
 *   ```
 * 返回 { text: 去掉块后的正文, actions: [{tool,args,summary}] }
 */
export function extractConfirm(text) {
  const raw = String(text || "");
  const actions = [];
  const re = /```(?:h3-confirm|h3_confirm)\s*([\s\S]*?)```/gi;
  const clean = raw.replace(re, (_all, body) => {
    const trimmed = String(body || "").trim();
    if (!trimmed) return "";
    try {
      const one = JSON.parse(trimmed);
      const list = Array.isArray(one) ? one : [one];
      for (const item of list) {
        const tool = String(item?.tool || item?.name || "").trim();
        if (!tool) continue;
        let args = item?.args ?? item?.arguments ?? {};
        if (typeof args === "string") {
          try {
            args = JSON.parse(args);
          } catch {
            args = {};
          }
        }
        actions.push({
          tool,
          args: args && typeof args === "object" ? args : {},
          summary: String(item?.summary || item?.why || item?.note || `${tool}`).trim().slice(0, 300)
        });
      }
      return "";
    } catch {
      return _all;
    }
  });
  return { text: clean.replace(/\n{3,}/g, "\n\n").trim(), actions };
}

/** 保留最近若干轮，必要时把旧记录压成一句摘要，避免文件无限长 */
export function compact(projectId) {
  const data = load();
  const key = keyOf(projectId);
  const row = data[key];
  if (!row || !Array.isArray(row.turns) || row.turns.length <= KEEP_TURNS) return;
  const dropped = row.turns.slice(0, row.turns.length - KEEP_TURNS);
  const head = dropped
    .map((turn) => `${turn.role === "user" ? "主人" : "我"}：${String(turn.text || "").replace(/\s+/g, " ").slice(0, 80)}`)
    .join("；");
  const kept = row.turns.slice(-KEEP_TURNS);
  data[key] = {
    ...row,
    turns: [{ at: Date.now(), role: "note", text: `更早的对话摘要：${head.slice(0, 1200)}` }, ...kept]
  };
  save(data);
}