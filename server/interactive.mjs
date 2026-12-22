// 互动影游：分支剧情工程（story.json）、校验、从分镜生成骨架、试玩页、离线网页包导出。
// 设计口径对齐 OpenTV 的互动影游：节点 / 选项 / 条件 / 变量 flag / 道具 / 隐藏路线 / 多结局 / QTE / 移动探索 / 拖拽。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import express from "express";
import archiver from "archiver";
import * as store from "./store.mjs";
import { probeDuration } from "./ffmpeg.mjs";

export const STORY_VERSION = 1;
export const NODE_KINDS = ["scene", "qte", "explore", "drag", "ending"];
export const ENDING_KINDS = ["good", "bad", "true", "hidden", "neutral"];
const MAX_CHOICES = 4;

const nowIso = () => new Date().toISOString();
const nid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ---------------- 路径 ---------------- */

export function storyDir(projectId) {
  return path.join(store.projectDir(projectId), "interactive");
}
export function storyFile(projectId) {
  return path.join(storyDir(projectId), "story.json");
}
export function playAssetDir() {
  return path.join(store.ROOT, "public", "interactive");
}

/* ---------------- 默认工程 ---------------- */

export function blankStory(project, opts = {}) {
  const now = nowIso();
  const startId = nid("n");
  const endId = nid("n");
  return {
    version: STORY_VERSION,
    id: nid("story"),
    projectId: project.id,
    title: opts.title || `${project.title} · 互动版`,
    intro: "",
    aspect: project.aspect || "16:9",
    cover: "",
    source: opts.source || "blank",
    startNodeId: startId,
    variables: [],
    items: [],
    nodes: [
      {
        id: startId,
        code: "01",
        title: "开场",
        kind: "scene",
        dialogue: "",
        speaker: "",
        media: { kind: "none", rel: "", durationMs: 8000 },
        next: endId,
        choices: [],
        events: [],
        position: { x: 80, y: 80 }
      },
      {
        id: endId,
        code: "02",
        title: "结局 · 未命名",
        kind: "ending",
        dialogue: "",
        speaker: "",
        media: { kind: "none", rel: "", durationMs: 0 },
        next: "",
        choices: [],
        events: [],
        ending: { kind: "good", title: "结局 · 未命名", text: "" },
        position: { x: 480, y: 80 }
      }
    ],
    createdAt: now,
    updatedAt: now
  };
}

/* ---------------- 读 / 写 ---------------- */

export async function loadStory(projectId) {
  const story = await store.readJson(storyFile(projectId), null);
  return story ? normalizeStory(story, { projectId }) : null;
}

export async function saveStory(projectId, story) {
  const clean = normalizeStory({ ...story, projectId, updatedAt: nowIso() }, { projectId });
  // 只写 story.json：互动工程可能每几秒自动存一次，不跟着重写 project.json
  await store.writeJson(storyFile(projectId), clean);
  return clean;
}

export async function ensureStory(project) {
  const existing = await loadStory(project.id);
  if (existing) return existing;
  const story = blankStory(project);
  await store.writeJson(storyFile(project.id), story);
  return story;
}

/** 容错清洗：老数据 / 手改的 JSON 也能读，缺字段补默认值 */
export function normalizeStory(input, opts = {}) {
  const src = input && typeof input === "object" ? input : {};
  const nodes = Array.isArray(src.nodes) ? src.nodes : [];
  const seen = new Set();
  const cleanNodes = nodes
    .filter((node) => node && typeof node === "object")
    .map((node, index) => {
      let id = String(node.id || nid("n"));
      while (seen.has(id)) id = nid("n");
      seen.add(id);
      const media = node.media && typeof node.media === "object" ? node.media : {};
      const kind = NODE_KINDS.includes(node.kind) ? node.kind : "scene";
      const choices = (Array.isArray(node.choices) ? node.choices : [])
        .filter((c) => c && typeof c === "object")
        .slice(0, MAX_CHOICES)
        .map((c, i) => ({
          id: String(c.id || `c_${i}_${Math.random().toString(36).slice(2, 6)}`),
          label: String(c.label || `选项 ${i + 1}`),
          targetNodeId: String(c.targetNodeId || ""),
          conditions: cleanConditions(c.conditions),
          effects: cleanEffects(c.effects),
          hidden: Boolean(c.hidden),
          once: Boolean(c.once),
          note: String(c.note || "")
        }));
      return {
        id,
        code: String(node.code || String(index + 1).padStart(2, "0")),
        title: String(node.title || `节点 ${index + 1}`),
        kind,
        dialogue: String(node.dialogue || ""),
        speaker: String(node.speaker || ""),
        // 拍摄描述（从剧本/分镜表带进来，只给编辑看，播放端不用）
        note: String(node.note || ""),
        // 文档里的分镜提示词：出图 / 出片时直接拿来用
        prompt: String(node.prompt || ""),
        // 文档里写的玩法原文（探索 / 解谜还没转成真节点时留个底）
        gameplay: String(node.gameplay || ""),
        // 出画面用的参考图（作品内相对路径，顺序即 <Picture 1..N>）
        promptRefs: (Array.isArray(node.promptRefs) ? node.promptRefs : []).map(String).filter(Boolean).slice(0, 8),
        // 出片后自动抽的尾帧：下一关接上一关尾帧要用
        tailRel: String(node.tailRel || ""),
        // 绑的是哪条短剧镜头：图 / 片在短剧那边做完，互动这边只绑 + 取
        link: node.link?.shotId
          ? {
              projectId: String(node.link.projectId || ""),
              projectTitle: String(node.link.projectTitle || ""),
              chapterId: String(node.link.chapterId || ""),
              shotId: String(node.link.shotId || ""),
              label: String(node.link.label || "")
            }
          : null,
        media: {
          kind: ["video", "image", "none"].includes(media.kind) ? media.kind : media.rel ? "video" : "none",
          rel: String(media.rel || ""),
          posterRel: String(media.posterRel || ""),
          audioRel: String(media.audioRel || ""),
          durationMs: Math.max(0, Number(media.durationMs) || 0),
          shotId: String(media.shotId || ""),
          chapterId: String(media.chapterId || ""),
          sourceProjectId: String(media.sourceProjectId || ""),
          source: ["final", "preview", "upscale", "asset", "custom"].includes(media.source) ? media.source : ""
        },
        shotId: String(node.shotId || ""),
        next: String(node.next || ""),
        choices,
        events: cleanEffects(node.events),
        qte:
          kind === "qte" || node.qte
            ? {
                timeLimitMs: Math.max(1000, Number(node.qte?.timeLimitMs) || 6000),
                timeoutNodeId: String(node.qte?.timeoutNodeId || node.next || "")
              }
            : undefined,
        explore:
          kind === "explore" || node.explore
            ? {
                walk: node.explore?.walk !== false,
                hotspots: (Array.isArray(node.explore?.hotspots) ? node.explore.hotspots : [])
                  .slice(0, 12)
                  .map((h, i) => ({
                    id: String(h.id || `h_${i}_${Math.random().toString(36).slice(2, 5)}`),
                    label: String(h.label || `热点 ${i + 1}`),
                    hint: String(h.hint || ""),
                    x: clamp01(h.x, 0.5),
                    y: clamp01(h.y, 0.5),
                    targetNodeId: String(h.targetNodeId || ""),
                    conditions: cleanConditions(h.conditions),
                    effects: cleanEffects(h.effects)
                  }))
              }
            : undefined,
        drag:
          kind === "drag" || node.drag
            ? {
                targets: (Array.isArray(node.drag?.targets) ? node.drag.targets : [])
                  .slice(0, 8)
                  .map((t, i) => ({
                    id: String(t.id || `t_${i}_${Math.random().toString(36).slice(2, 5)}`),
                    label: String(t.label || `目标 ${i + 1}`),
                    x: clamp01(t.x, 0.5),
                    y: clamp01(t.y, 0.5),
                    acceptItemId: String(t.acceptItemId || ""),
                    targetNodeId: String(t.targetNodeId || ""),
                    failNodeId: String(t.failNodeId || ""),
                    effects: cleanEffects(t.effects)
                  })),
                items: (Array.isArray(node.drag?.items) ? node.drag.items : []).map(String).filter(Boolean)
              }
            : undefined,
        ending:
          kind === "ending" || node.ending
            ? {
                kind: ENDING_KINDS.includes(node.ending?.kind) ? node.ending.kind : "good",
                title: String(node.ending?.title || node.title || "结局"),
                text: String(node.ending?.text || "")
              }
            : undefined,
        position: {
          x: Number(node.position?.x) || 0,
          y: Number(node.position?.y) || 0
        }
      };
    });

  // 至少兜两个节点，播放器不会空跑
  if (!cleanNodes.length) {
    const startId = nid("n");
    const endId = nid("n");
    cleanNodes.push(
      {
        id: startId, code: "01", title: "开场", kind: "scene", dialogue: "", speaker: "",
        media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 8000, shotId: "", chapterId: "", source: "" },
        shotId: "", next: endId, choices: [], events: [], position: { x: 80, y: 80 }
      },
      {
        id: endId, code: "02", title: "结局", kind: "ending", dialogue: "", speaker: "",
        media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 0, shotId: "", chapterId: "", source: "" },
        shotId: "", next: "", choices: [], events: [], ending: { kind: "good", title: "结局", text: "" },
        position: { x: 480, y: 80 }
      }
    );
  }

  const ids = new Set(cleanNodes.map((n) => n.id));
  let startNodeId = String(src.startNodeId || "");
  if (!ids.has(startNodeId)) startNodeId = cleanNodes[0].id;
  // 指向已删节点的边清空，免得播放器点进去白屏
  for (const node of cleanNodes) {
    if (node.next && !ids.has(node.next)) node.next = "";
    for (const choice of node.choices) if (!ids.has(choice.targetNodeId)) choice.targetNodeId = "";
    if (node.qte && node.qte.timeoutNodeId && !ids.has(node.qte.timeoutNodeId)) node.qte.timeoutNodeId = "";
    if (node.explore) {
      for (const h of node.explore.hotspots) if (!ids.has(h.targetNodeId)) h.targetNodeId = "";
    }
    if (node.drag) {
      for (const t of node.drag.targets) {
        if (!ids.has(t.targetNodeId)) t.targetNodeId = "";
        if (t.failNodeId && !ids.has(t.failNodeId)) t.failNodeId = "";
      }
    }
  }

  const variables = (Array.isArray(src.variables) ? src.variables : []).map((v, i) => ({
    id: String(v?.id || `v_${i}_${Math.random().toString(36).slice(2, 5)}`),
    name: String(v?.name || `变量${i + 1}`),
    type: v?.type === "bool" ? "bool" : "number",
    initial: v?.type === "bool" ? Boolean(v?.initial) : Number(v?.initial) || 0,
    desc: String(v?.desc || "")
  }));
  const items = (Array.isArray(src.items) ? src.items : []).map((it, i) => ({
    id: String(it?.id || `item_${i}_${Math.random().toString(36).slice(2, 5)}`),
    name: String(it?.name || `道具${i + 1}`),
    icon: String(it?.icon || "🎒"),
    desc: String(it?.desc || "")
  }));

  const story = {
    version: STORY_VERSION,
    id: String(src.id || nid("story")),
    projectId: String(opts.projectId || src.projectId || ""),
    title: String(src.title || "互动影游"),
    intro: String(src.intro || ""),
    aspect: ["16:9", "9:16", "1:1", "4:3"].includes(src.aspect) ? src.aspect : "16:9",
    cover: String(src.cover || ""),
    source: String(src.source || "blank"),
    startNodeId,
    variables,
    items,
    nodes: cleanNodes,
    createdAt: String(src.createdAt || nowIso()),
    updatedAt: String(src.updatedAt || nowIso())
  };
  // 手写 / 外部导入的 story 常常没有坐标：全挤在一点，读进来直接按层级排开
  if (needsLayout(story)) autoLayout(story);
  return story;
}

function needsLayout(story) {
  if (story.nodes.length < 3) return false;
  // 外部导入 / 手改的 story 常常没有坐标，或全都落在同一个点上：读进来先按层级排开
  const first = story.nodes[0].position || { x: 0, y: 0 };
  return story.nodes.every((node) => {
    const p = node.position || { x: 0, y: 0 };
    return Number(p.x) === Number(first.x) && Number(p.y) === Number(first.y);
  });
}

function clamp01(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}
function cleanConditions(list) {
  return (Array.isArray(list) ? list : [])
    .filter((c) => c && typeof c === "object")
    .map((c) => ({
      varId: String(c.varId || c.variable || ""),
      itemId: String(c.itemId || ""),
      op: [">=", "<=", ">", "<", "==", "!=", "has", "not"].includes(c.op) ? c.op : ">=",
      value: Number(c.value) || 0
    }))
    .filter((c) => (c.op === "has" || c.op === "not" ? c.itemId : c.varId));
}
function cleanEffects(list) {
  return (Array.isArray(list) ? list : [])
    .filter((e) => e && typeof e === "object")
    .map((e) => ({
      kind: ["set", "add", "item", "dropItem"].includes(e.kind) ? e.kind : "set",
      varId: String(e.varId || ""),
      itemId: String(e.itemId || ""),
      value: Number(e.value) || 0
    }))
    .filter((e) => (e.kind === "item" || e.kind === "dropItem" ? e.itemId : e.varId));
}

/* ---------------- 校验 ---------------- */

export function validateStory(story) {
  const issues = [];
  const push = (level, message, nodeId, fix) => issues.push({ level, message, nodeId: nodeId || "", fix: fix || "" });
  const ids = new Map(story.nodes.map((n) => [n.id, n]));
  const varIds = new Set(story.variables.map((v) => v.id));
  const itemIds = new Set(story.items.map((i) => i.id));
  const checkCondition = (c, where) => {
    if (c.op === "has" || c.op === "not") {
      if (!itemIds.has(c.itemId)) push("error", `${where}的条件引用了不存在的道具`, "", "");
      return;
    }
    if (!varIds.has(c.varId)) push("error", `${where}的条件引用了不存在的变量`, "", "");
  };

  if (!ids.has(story.startNodeId)) push("error", "起始节点不存在", story.startNodeId);
  if (!story.nodes.some((n) => n.kind === "ending")) push("warn", "没有任何结局节点：玩家会走到死路");

  const incoming = new Map(story.nodes.map((n) => [n.id, 0]));
  for (const node of story.nodes) {
    const hasMedia = Boolean(node.media?.rel);
    if (node.kind !== "ending" && !hasMedia) push("warn", `「${node.title}」没有挂视频/图片`, node.id, "在右侧检查器里选一镜成片");
    const hasExploreExit = node.kind === "explore" && (node.explore?.hotspots || []).some((h) => h.targetNodeId);
    const hasDragExit = node.kind === "drag" && (node.drag?.targets || []).some((t) => t.targetNodeId || t.failNodeId);
    if (!node.next && !node.choices.length && node.kind !== "ending" && !hasExploreExit && !hasDragExit) {
      push("error", `「${node.title}」没有出口（既没下一个节点，也没选项 / 热点 / 落点）`, node.id);
    }
    if (node.next) {
      if (!ids.has(node.next)) push("error", `「${node.title}」的下一个节点不存在`, node.id);
      else incoming.set(node.next, (incoming.get(node.next) || 0) + 1);
    }
    if (node.choices.length > MAX_CHOICES) push("warn", `「${node.title}」选项超过 ${MAX_CHOICES} 个，手机上会挤`, node.id);
    for (const choice of node.choices) {
      if (!choice.targetNodeId) push("error", `「${node.title}」的选项「${choice.label}」没设目标`, node.id);
      else if (!ids.has(choice.targetNodeId)) push("error", `选项「${choice.label}」的目标节点不存在`, node.id);
      else incoming.set(choice.targetNodeId, (incoming.get(choice.targetNodeId) || 0) + 1);
      for (const c of choice.conditions) checkCondition(c, `选项「${choice.label}」`);
      for (const e of choice.effects) {
        if ((e.kind === "item" || e.kind === "dropItem") && !itemIds.has(e.itemId)) push("error", `选项「${choice.label}」引用了不存在的道具`, node.id);
        if ((e.kind === "set" || e.kind === "add") && !varIds.has(e.varId)) push("error", `选项「${choice.label}」引用了不存在的变量`, node.id);
      }
    }
    if (node.kind === "qte") {
      if (!node.choices.length) push("error", `QTE「${node.title}」至少要有一个选项`, node.id);
      if (!node.qte?.timeoutNodeId) push("error", `QTE「${node.title}」没设超时去向`, node.id);
      else if (!ids.has(node.qte.timeoutNodeId)) push("error", `QTE「${node.title}」的超时节点不存在`, node.id);
      else incoming.set(node.qte.timeoutNodeId, (incoming.get(node.qte.timeoutNodeId) || 0) + 1);
    }
    if (node.kind === "explore" && !node.explore?.hotspots?.length) push("warn", `探索节点「${node.title}」没有热点`, node.id);
    if (node.explore) {
      for (const h of node.explore.hotspots) {
        if (!h.targetNodeId) push("error", `热点「${h.label}」没设目标`, node.id);
        else if (!ids.has(h.targetNodeId)) push("error", `热点「${h.label}」目标不存在`, node.id);
        else incoming.set(h.targetNodeId, (incoming.get(h.targetNodeId) || 0) + 1);
      }
    }
    if (node.kind === "drag") {
      if (!node.drag?.items?.length) push("error", `拖拽节点「${node.title}」没有可拖道具`, node.id);
      if (!node.drag?.targets?.length) push("error", `拖拽节点「${node.title}」没有落点`, node.id);
    }
    if (node.drag) {
      for (const t of node.drag.targets) {
        if (!t.targetNodeId) push("error", `落点「${t.label}」没设成功去向`, node.id);
        else if (!ids.has(t.targetNodeId)) push("error", `落点「${t.label}」的目标不存在`, node.id);
        else incoming.set(t.targetNodeId, (incoming.get(t.targetNodeId) || 0) + 1);
        if (t.acceptItemId && !itemIds.has(t.acceptItemId)) push("error", `落点「${t.label}」要求的道具不存在`, node.id);
      }
      for (const itemId of node.drag.items) if (!itemIds.has(itemId)) push("error", `拖拽节点引用了不存在的道具`, node.id);
    }
    for (const e of node.events) {
      if ((e.kind === "item" || e.kind === "dropItem") && !itemIds.has(e.itemId)) push("error", `「${node.title}」的入场效果引用了不存在的道具`, node.id);
      if ((e.kind === "set" || e.kind === "add") && !varIds.has(e.varId)) push("error", `「${node.title}」的入场效果引用了不存在的变量`, node.id);
    }
  }

  // 可达性：从起点只走有出口的边
  const reachable = new Set();
  const queue = [story.startNodeId];
  while (queue.length) {
    const id = queue.shift();
    if (reachable.has(id)) continue;
    reachable.add(id);
    const node = ids.get(id);
    if (!node) continue;
    if (node.next) queue.push(node.next);
    for (const c of node.choices) if (c.targetNodeId) queue.push(c.targetNodeId);
    if (node.qte?.timeoutNodeId) queue.push(node.qte.timeoutNodeId);
    for (const h of node.explore?.hotspots || []) if (h.targetNodeId) queue.push(h.targetNodeId);
    for (const t of node.drag?.targets || []) if (t.targetNodeId) queue.push(t.targetNodeId);
  }
  for (const node of story.nodes) {
    if (!reachable.has(node.id)) push("warn", `「${node.title}」从起点走不到（孤立节点）`, node.id);
    if (node.id !== story.startNodeId && (incoming.get(node.id) || 0) === 0 && reachable.has(node.id)) {
      // 起始之外没有入边，只可能是手改过；前面已报过
    }
  }

  const errors = issues.filter((i) => i.level === "error").length;
  return { issues, errors, warns: issues.length - errors };
}

/* ---------------- 统计 ---------------- */

export function storyStats(story) {
  const byId = new Map(story.nodes.map((n) => [n.id, n]));
  const endings = story.nodes.filter((n) => n.kind === "ending");
  const endingKinds = {};
  for (const e of endings) {
    const kind = e.ending?.kind || "good";
    endingKinds[kind] = (endingKinds[kind] || 0) + 1;
  }
  // 最长路径（带环保护）
  let maxDepth = 1;
  const walk = (id, depth, seen) => {
    if (depth > 400) return;
    maxDepth = Math.max(maxDepth, depth);
    const node = byId.get(id);
    if (!node) return;
    const targets = [node.next, ...(node.choices || []).map((c) => c.targetNodeId), node.qte?.timeoutNodeId, ...(node.explore?.hotspots || []).map((h) => h.targetNodeId), ...(node.drag?.targets || []).map((t) => t.targetNodeId)].filter(Boolean);
    for (const target of targets) {
      if (seen.has(target)) continue;
      walk(target, depth + 1, new Set([...seen, target]));
    }
  };
  if (byId.has(story.startNodeId)) walk(story.startNodeId, 1, new Set([story.startNodeId]));
  const seconds = story.nodes.reduce((sum, n) => sum + (n.media?.durationMs || 0) / 1000, 0);
  return {
    nodes: story.nodes.length,
    choices: story.nodes.reduce((n, node) => n + (node.choices?.length || 0), 0),
    endings: endings.length,
    endingKinds,
    maxDepth,
    variables: story.variables.length,
    items: story.items.length,
    seconds: Math.round(seconds)
  };
}

/* ---------------- 从分镜生成骨架 ---------------- */

/**
 * 一条主线：每个镜头一个节点，按章节/镜号顺序串起来，末尾挂一个结局。
 * 有台词的镜头把台词填进字幕；没有成片的镜头也建节点（空媒体），后面可以补。
 */
export async function buildFromShots(project, opts = {}) {
  const source = ["final", "preview", "upscale", "auto"].includes(opts.source) ? opts.source : "auto";
  const chapterIds = Array.isArray(opts.chapterIds) && opts.chapterIds.length ? new Set(opts.chapterIds) : null;
  const nodes = [];
  let seq = 0;
  const durationCache = new Map();

  const pickMedia = (shot) => {
    if (source === "final" && shot.final?.rel) return { ref: shot.final, source: "final" };
    if (source === "preview" && shot.preview?.rel) return { ref: shot.preview, source: "preview" };
    if (source === "upscale" && shot.upscale?.rel) return { ref: shot.upscale, source: "upscale" };
    if (shot.final?.rel) return { ref: shot.final, source: "final" };
    if (shot.preview?.rel) return { ref: shot.preview, source: "preview" };
    if (shot.upscale?.rel) return { ref: shot.upscale, source: "upscale" };
    return null;
  };

  for (const chapter of project.chapters || []) {
    if (chapterIds && !chapterIds.has(chapter.id)) continue;
    for (const shot of chapter.shots || []) {
      const media = pickMedia(shot);
      let durationMs = 0;
      if (media) {
        const abs = store.mediaAbsPath(project.id, media.ref.rel);
        if (!durationCache.has(abs)) durationCache.set(abs, await probeDuration(abs).catch(() => 0));
        const seconds = durationCache.get(abs) || 0;
        durationMs = Math.round((seconds || (shot.length || 80) / 25) * 1000);
      }
      seq += 1;
      const node = {
        id: `n_${project.id.slice(-6)}_${seq}_${Math.random().toString(36).slice(2, 5)}`,
        code: `${String((project.chapters || []).indexOf(chapter) + 1).padStart(2, "0")}-${String(shot.no || seq).padStart(2, "0")}`,
        title: shot.title || `镜头 ${seq}`,
        kind: "scene",
        dialogue: String(shot.dialogue || ""),
        speaker: String((shot.characterNames || [])[0] || ""),
        media: {
          kind: media ? "video" : "none",
          rel: media ? media.ref.rel : "",
          posterRel: "",
          audioRel: "",
          durationMs,
          shotId: shot.id,
          chapterId: chapter.id,
          source: media ? media.source : ""
        },
        shotId: shot.id,
        next: "",
        choices: [],
        events: [],
        position: { x: 80 + (seq - 1) * 300, y: 80 }
      };
      nodes.push(node);
    }
  }

  const now = nowIso();
  if (!nodes.length) {
    const story = blankStory(project, { source: "blank" });
    return story;
  }
  const endingId = nid("n");
  nodes.push({
    id: endingId,
    code: `${String(nodes.length + 1).padStart(2, "0")}`,
    title: "结局 · 未命名",
    kind: "ending",
    dialogue: "",
    speaker: "",
    media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 0, shotId: "", chapterId: "", source: "" },
    shotId: "",
    next: "",
    choices: [],
    events: [],
    ending: { kind: "good", title: "结局 · 未命名", text: "" },
    position: { x: 80 + nodes.length * 300, y: 80 }
  });
  for (let i = 0; i < nodes.length - 1; i += 1) nodes[i].next = nodes[i + 1].id;

  return normalizeStory(
    {
      version: STORY_VERSION,
      id: nid("story"),
      projectId: project.id,
      title: `${project.title} · 互动版`,
      intro: project.intro || "",
      aspect: project.aspect || "16:9",
      cover: "",
      source: "shots",
      startNodeId: nodes[0].id,
      variables: [],
      items: [],
      nodes,
      createdAt: now,
      updatedAt: now
    },
    { projectId: project.id }
  );
}

/** 分层自动排版：按 BFS 深度分列，同列上下排开 */
export function autoLayout(story) {
  const byId = new Map(story.nodes.map((n) => [n.id, n]));
  const depthOf = new Map();
  const order = [];
  const queue = [[story.startNodeId, 0]];
  while (queue.length) {
    const [id, depth] = queue.shift();
    if (!byId.has(id)) continue;
    if (depthOf.has(id) && depthOf.get(id) <= depth) continue;
    depthOf.set(id, depth);
    if (!order.includes(id)) order.push(id);
    const node = byId.get(id);
    const targets = [
      node.next,
      ...(node.choices || []).map((c) => c.targetNodeId),
      node.qte?.timeoutNodeId,
      ...(node.explore?.hotspots || []).map((h) => h.targetNodeId),
      ...(node.drag?.targets || []).map((t) => t.targetNodeId)
    ].filter(Boolean);
    for (const target of targets) if (!depthOf.has(target) || depthOf.get(target) > depth + 1) queue.push([target, depth + 1]);
  }
  let orphanDepth = (Math.max(0, ...depthOf.values()) || 0) + 1;
  for (const node of story.nodes) if (!depthOf.has(node.id)) depthOf.set(node.id, orphanDepth);

  const columns = new Map();
  for (const node of story.nodes) {
    const depth = depthOf.get(node.id) || 0;
    if (!columns.has(depth)) columns.set(depth, []);
    columns.get(depth).push(node);
  }
  for (const [depth, list] of columns) {
    list.forEach((node, index) => {
      node.position = { x: 80 + depth * 320, y: 80 + index * 220 };
    });
  }
  return story;
}

/* ---------------- 播放用 story（把 rel 换成 URL） ---------------- */

export function decorateForPlay(story, projectId, opts = {}) {
  const base = opts.assetBase || `/media/${encodeURIComponent(projectId)}/`;
  const enc = (rel) => rel.split("/").map(encodeURIComponent).join("/");
  const wrap = (rel) => (rel ? (/^https?:|^data:|^\.?\//.test(rel) ? rel : base + enc(rel)) : "");
  const nodes = story.nodes.map((node) => ({
    ...node,
    media: {
      ...node.media,
      src: wrap(node.media.rel),
      poster: wrap(node.media.posterRel),
      audio: wrap(node.media.audioRel)
    }
  }));
  return { ...story, nodes, coverUrl: wrap(story.cover) };
}

/* ---------------- 试玩页 ---------------- */

export async function playerHtml(projectId) {
  const project = await store.loadProject(projectId);
  const story = await ensureStory(project);
  const playable = decorateForPlay(story, projectId);
  const payload = JSON.stringify({
    story: playable,
    config: { mode: "studio", projectTitle: project.title, home: `/api/projects/${projectId}/interactive` }
  }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(playable.title)} · 互动影游试玩</title>
<link rel="stylesheet" href="/interactive/player.css" />
</head>
<body>
<div id="iv-root"></div>
<script>window.__INTERACTIVE__ = ${payload};</script>
<script src="/interactive/player.js"></script>
</body>
</html>`;
}

function escapeHtml(text) {
  return String(text || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------------- 导出离线网页包 ---------------- */

/**
 * zip 结构：
 *   index.html          —— 打开即玩，story.json 走相对路径
 *   story.json
 *   player.js / player.css
 *   assets/<文件>        —— 只有被节点引用到的媒体才会拷
 *   README.txt
 */
export async function exportZip(project, story, res) {
  const dir = store.projectDir(project.id);
  const copy = new Map(); // rel -> export 内相对路径
  const want = new Set();
  for (const node of story.nodes) {
    for (const rel of [node.media?.rel, node.media?.posterRel, node.media?.audioRel]) if (rel) want.add(rel);
  }
  if (story.cover) want.add(story.cover);

  let seq = 0;
  for (const rel of want) {
    const abs = store.mediaAbsPath(project.id, rel);
    if (!fs.existsSync(abs)) continue;
    seq += 1;
    const ext = path.extname(abs) || "";
    const stem = store.safeName(path.basename(abs, ext), `media${seq}`);
    copy.set(rel, `assets/${String(seq).padStart(3, "0")}-${stem}${ext}`);
  }

  const exported = normalizeStory(
    {
      ...story,
      cover: story.cover && copy.has(story.cover) ? copy.get(story.cover) : "",
      nodes: story.nodes.map((node) => ({
        ...node,
        media: {
          ...node.media,
          rel: node.media?.rel ? copy.get(node.media.rel) || "" : "",
          posterRel: node.media?.posterRel ? copy.get(node.media.posterRel) || "" : "",
          audioRel: node.media?.audioRel ? copy.get(node.media.audioRel) || "" : ""
        }
      }))
    },
    { projectId: project.id }
  );
  const playable = decorateForPlay(exported, project.id, { assetBase: "./" });
  const stats = storyStats(exported);

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(playable.title)}</title>
<link rel="stylesheet" href="./player.css" />
</head>
<body>
<div id="iv-root"></div>
<script>window.__INTERACTIVE__ = ${JSON.stringify({ story: playable, config: { mode: "offline" } }).replace(/</g, "\\u003c")};</script>
<script src="./player.js"></script>
</body>
</html>`;

  const readme = `《${playable.title}》· 互动影游离线包
====================================

打开方式
  双击 index.html 用浏览器打开即可游玩（Chrome / Edge / Safari 都行）。
  不要只把 index.html 单独拖出去——assets 目录要跟它放在一起。

内容
  节点 ${stats.nodes} · 选项 ${stats.choices} · 结局 ${stats.endings} · 素材 ${copy.size}
  存档与结局解锁记录存在浏览器 localStorage 里（换浏览器 = 重新开始）。

分享
  整个文件夹打包发给别人，或上传到任意静态托管（OSS / GitHub Pages / Netlify），
  index.html 就是入口；手机浏览器可直接玩。

声明
  由 H3 导演工作台导出（互动影游）。` ;

  res.attachment(`${store.safeName(project.title)}-互动影游.zip`);
  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("error", (error) => res.destroy(error));
  archive.pipe(res);
  archive.append(html, { name: "index.html" });
  archive.append(JSON.stringify(playable, null, 2), { name: "story.json" });
  archive.append(readme, { name: "README.txt" });
  archive.file(path.join(playAssetDir(), "player.js"), { name: "player.js" });
  archive.file(path.join(playAssetDir(), "player.css"), { name: "player.css" });
  for (const [rel, target] of copy) {
    archive.file(store.mediaAbsPath(project.id, rel), { name: target });
  }
  await archive.finalize();
  void dir;
  return stats;
}

/* ---------------- 路由挂载 ---------------- */

export function mount(app, wrap) {
  // 播放器引擎（在线试玩与离线包共用同一份）
  app.use(
    "/interactive",
    express.static(playAssetDir(), {
      index: false,
      setHeaders: (res) => res.setHeader("Cache-Control", "no-cache")
    })
  );

  app.get("/api/projects/:id/interactive", wrap(async (req, res) => {
    const project = await store.loadProject(req.params.id);
    const story = await ensureStory(project);
    const { issues, errors, warns } = validateStory(story);
    res.json({ ok: true, story, stats: storyStats(story), issues, errors, warns });
  }));

  app.put("/api/projects/:id/interactive", wrap(async (req, res) => {
    const project = await store.loadProject(req.params.id);
    const body = req.body || {};
    const story = await saveStory(project.id, { ...(body.story || body), projectId: project.id });
    const { issues, errors, warns } = validateStory(story);
    res.json({ ok: true, story, stats: storyStats(story), issues, errors, warns });
  }));

  app.post("/api/projects/:id/interactive/build", wrap(async (req, res) => {
    const project = await store.loadProject(req.params.id);
    const body = req.body || {};
    const story = body.mode === "blank" ? blankStory(project) : await buildFromShots(project, body);
    autoLayout(story);
    const saved = await saveStory(project.id, story);
    const { issues, errors, warns } = validateStory(saved);
    res.json({ ok: true, story: saved, stats: storyStats(saved), issues, errors, warns });
  }));

  app.post("/api/projects/:id/interactive/layout", wrap(async (req, res) => {
    const project = await store.loadProject(req.params.id);
    const story = await ensureStory(project);
    autoLayout(story);
    const saved = await saveStory(project.id, story);
    res.json({ ok: true, story: saved, stats: storyStats(saved) });
  }));

  // 一个镜头改了片源之后，把节点里的媒体同步过来
  app.post("/api/projects/:id/interactive/sync-media", wrap(async (req, res) => {
    const project = await store.loadProject(req.params.id);
    const story = await ensureStory(project);
    const source = ["final", "preview", "upscale", "auto"].includes(req.body?.source) ? req.body.source : "auto";
    let changed = 0;
    for (const node of story.nodes) {
      if (!node.media?.shotId) continue;
      const found = store.findShot(project, node.media.shotId);
      if (!found) continue;
      const shot = found.shot;
      const pick =
        source === "final" ? shot.final :
        source === "preview" ? shot.preview :
        source === "upscale" ? shot.upscale :
        shot.final || shot.preview || shot.upscale;
      if (!pick?.rel) continue;
      if (node.media.rel !== pick.rel) {
        node.media.rel = pick.rel;
        node.media.kind = "video";
        const abs = store.mediaAbsPath(project.id, pick.rel);
        const seconds = await probeDuration(abs).catch(() => 0);
        node.media.durationMs = Math.round((seconds || 0) * 1000) || node.media.durationMs;
        changed += 1;
      }
      if (shot.dialogue && !node.dialogue) node.dialogue = shot.dialogue;
    }
    const saved = await saveStory(project.id, story);
    res.json({ ok: true, story: saved, changed, stats: storyStats(saved) });
  }));

  app.get("/api/projects/:id/interactive/play", wrap(async (req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(await playerHtml(req.params.id));
  }));

  app.get("/api/projects/:id/interactive/export", wrap(async (req, res) => {
    const project = await store.loadProject(req.params.id);
    const story = await ensureStory(project);
    await exportZip(project, story, res);
  }));
}
