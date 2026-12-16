import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { toast, toastError } from "../toast";
import type { Asset, AssetCanvas, CanvasNode, Project, Variant } from "../types";
import { IconCopy, IconTrash, IconUpload } from "../icons";

const TYPE_LABEL: Record<string, string> = { character: "角色资产", scene: "场景资产", prop: "道具资产" };
const ORDER = ["character", "scene", "prop"];
const CARD_W = 132;
const IMG_H = 104;
const CARD_H = 134;
const GAP = 12;
const PAD = 16;
const HEAD = 24;
const MAX_W = 2300;
const SNAP = 6;

const QUICK_PROMPTS = [
  "同一个人换一个机位，保持长相与服装不变",
  "拉近做特写，五官更清楚",
  "把背景换成夜里的街景，人物不变"
];

type ExtendDir = "none" | "right" | "left" | "up" | "down";
const EXTEND_DIRS: { key: ExtendDir; label: string }[] = [
  { key: "right", label: "向右" },
  { key: "left", label: "向左" },
  { key: "up", label: "向上" },
  { key: "down", label: "向下" },
  { key: "none", label: "不改画幅" }
];
const DIR_GLYPH: Record<string, string> = { right: "▶", left: "◀", up: "▲", down: "▼" };
const DIR_TEXT: Record<string, string> = { right: "右", left: "左", up: "上", down: "下" };
const EXTEND_PROMPT: Record<Exclude<ExtendDir, "none">, string> = {
  right:
    "右侧留白补出主体所在的室内环境（墙面、窗户、家具与虚化背景），人物与左侧原有画面完全保持不变，统一光线与色调",
  left: "左侧留白补出主体所在的室内环境（墙面、窗户、家具与虚化背景），人物与右侧原有画面完全保持不变，统一光线与色调",
  up: "上方留白补出主体所在场景的环境（天花板、灯光与远景，按场景来），人物与下方原有画面完全保持不变，统一光线与色调",
  down: "下方留白补出主体所在场景的环境（地面、桌面与前景，按场景来），人物与上方原有画面完全保持不变，统一光线与色调"
};

/**
 * 位置延伸：把原图垫进一块更大的白底画布，留白那一侧交给模型补内容。
 * 实测「只给原图 + 说往右延伸」模型只会把原图重画一遍，垫白底才真的往外长。
 */
async function padForExtend(src: string, dir: Exclude<ExtendDir, "none">, factor: number) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const sw = img.naturalWidth || 1024;
  const sh = img.naturalHeight || 1024;
  const horizontal = dir === "left" || dir === "right";
  const long = Math.max(sw, sh) * factor;
  const scale = long > 1536 ? 1536 / long : 1;
  const round16 = (value: number) => Math.max(256, Math.round((value * scale) / 16) * 16);
  const tw = round16(horizontal ? sw * factor : sw);
  const th = round16(horizontal ? sh : sh * factor);
  const dw = horizontal ? Math.round(tw / factor) : tw;
  const dh = horizontal ? th : Math.round(th / factor);
  const canvas = document.createElement("canvas");
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器没给画布，做不了位置延伸");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, tw, th);
  const dx = dir === "left" ? tw - dw : 0;
  const dy = dir === "up" ? th - dh : 0;
  ctx.drawImage(img, dx, dy, dw, dh);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("画布导出失败了，再试一次");
  return { blob, width: tw, height: th };
}

type Placed = { asset: Asset; variant: Variant; x: number; y: number };
type Frame = { asset: Asset; x: number; y: number; w: number; h: number };
type Pos = { x: number; y: number };
type Guide = { axis: "v" | "h"; at: number };
type ClipItem = { assetId: string; variantId: string };
type MenuState = { x: number; y: number; kind: "canvas" | "card"; assetId?: string; variantId?: string };

/** 按资产分簇铺开：每个资产一块，块里是它所有变体的卡片，存了位置的就按存的来。 */
function buildLayout(assets: Asset[]) {
  const placed: Placed[] = [];
  const frames: Frame[] = [];
  const sections: { type: string; x: number; y: number }[] = [];
  let y = 48;

  for (const type of ORDER) {
    const list = assets.filter((a) => a.type === type);
    if (!list.length) continue;
    sections.push({ type, x: 26, y: y - 28 });
    let x = 26;
    let rowH = 0;
    for (const asset of list) {
      const count = Math.max(1, asset.variants.length);
      const cols = Math.min(4, count);
      const rows = Math.ceil(count / cols);
      const w = PAD * 2 + cols * CARD_W + (cols - 1) * GAP;
      const h = PAD * 2 + HEAD + rows * CARD_H + (rows - 1) * GAP;
      if (x > 26 && x + w > MAX_W) {
        x = 26;
        y += rowH + 34;
        rowH = 0;
      }
      frames.push({ asset, x, y, w, h });
      asset.variants.forEach((variant, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const saved = asset.canvas?.nodes?.[variant.id];
        placed.push({
          asset,
          variant,
          x: saved?.x ?? x + PAD + col * (CARD_W + GAP),
          y: saved?.y ?? y + PAD + HEAD + row * (CARD_H + GAP)
        });
      });
      x += w + 34;
      rowH = Math.max(rowH, h);
    }
    y += rowH + 72;
  }
  return { placed, frames, sections };
}

/** 拖拽时的吸附：把被拖卡片的三条边（左/中/右、上/中/下）跟别的卡片对齐，返回修正量与参考线。 */
function snapDelta(x: number, y: number, others: Pos[], k: number) {
  const tol = SNAP / Math.max(0.2, k);
  const xs = [0, CARD_W / 2, CARD_W];
  const ys = [0, CARD_H / 2, CARD_H];
  let bestX: { d: number; at: number } | null = null;
  let bestY: { d: number; at: number } | null = null;
  for (const o of others) {
    for (const ex of xs) {
      for (const ox of xs) {
        const d = o.x + ox - (x + ex);
        if (Math.abs(d) <= tol && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, at: o.x + ox };
      }
    }
    for (const ey of ys) {
      for (const oy of ys) {
        const d = o.y + oy - (y + ey);
        if (Math.abs(d) <= tol && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, at: o.y + oy };
      }
    }
  }
  const guides: Guide[] = [];
  if (bestX) guides.push({ axis: "v", at: bestX.at });
  if (bestY) guides.push({ axis: "h", at: bestY.at });
  return { dx: bestX?.d || 0, dy: bestY?.d || 0, guides };
}

export function AssetsCanvas({
  project,
  setProject,
  filter,
  activeId,
  activeVariant,
  focusTick,
  onSelect,
  onOpenInspector,
  onRefresh
}: {
  project: Project;
  setProject: (p: Project) => void;
  filter: string;
  activeId: string;
  activeVariant: string;
  focusTick: number;
  onSelect: (assetId: string, variantId: string) => void;
  onOpenInspector: (variantId: string) => void;
  onRefresh: () => Promise<Project>;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const projectRef = useRef(project);
  projectRef.current = project;

  const [view, setView] = useState({ x: 32, y: 24, k: 0.9 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [panning, setPanning] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [dragPos, setDragPos] = useState<Record<string, Pos> | null>(null);
  const dragPosRef = useRef<Record<string, Pos> | null>(null);
  dragPosRef.current = dragPos;
  const [guides, setGuides] = useState<Guide[]>([]);
  const [box, setBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [multi, setMulti] = useState<string[]>([]);
  const [clip, setClip] = useState<ClipItem[]>([]);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [showMap, setShowMap] = useState(true);
  const [hoverId, setHoverId] = useState("");
  const [pasting, setPasting] = useState(false);
  const [flashAt, setFlashAt] = useState(0);

  const dragRef = useRef<
    | null
    | { mode: "pan"; sx: number; sy: number; ox: number; oy: number }
    | { mode: "card"; sx: number; sy: number; ids: { vid: string; assetId: string; x: number; y: number }[]; primary: Pos }
    | { mode: "box"; x1: number; y1: number }
  >(null);

  const [prompt, setPrompt] = useState("");
  const [sizeKey, setSizeKey] = useState("auto");
  const [extendDir, setExtendDir] = useState<ExtendDir>("none");
  const [extendFactor, setExtendFactor] = useState(1.5);
  /* 卡片悬浮条上的延伸方向：先点箭头选方向，再点「确认延伸」才真出图（防误点直接跑 GPU） */
  const [pick, setPick] = useState<{ vid: string; dir: Exclude<ExtendDir, "none"> } | null>(null);
  const [srcSize, setSrcSize] = useState({ w: 0, h: 0 });
  const [busy, setBusy] = useState(false);
  // 向右箭头现在是「出三视图」：跑的时候单独记着哪张在出，并在卡片上显示已用时
  const [threeBusy, setThreeBusy] = useState("");
  const [threeSince, setThreeSince] = useState(0);
  const [, setThreeTick] = useState(0);
  const [ttsText, setTtsText] = useState("");
  const [ttsBusy, setTtsBusy] = useState(false);
  const [upBusy, setUpBusy] = useState(false);

  const { placed, frames, sections } = useMemo(() => buildLayout(project.assets), [project.assets]);

  // 三视图要跑 1-3 分钟：每秒重渲染一次，卡片上一直显示「出三视图 …已用 Ns」
  useEffect(() => {
    if (!threeSince) return;
    const timer = window.setInterval(() => setThreeTick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [threeSince]);

  const effective = useMemo(
    () =>
      placed.map((p) => {
        const moved = dragPos?.[p.variant.id];
        return moved ? { ...p, x: moved.x, y: moved.y } : p;
      }),
    [placed, dragPos]
  );

  const selIds = useMemo(() => {
    const set = new Set(multi);
    if (activeVariant) set.add(activeVariant);
    return set;
  }, [multi, activeVariant]);

  // 指针事件绑在 window 上、要长期存活：读最新状态走 ref，别让监听器跟着每次拖动重装
  const effRef = useRef(effective);
  effRef.current = effective;
  const cbRef = useRef({ onSelect, onRefresh });
  cbRef.current = { onSelect, onRefresh };

  // 簇框按卡片实际位置算，拖走一张框也跟着收
  const liveFrames = useMemo(
    () =>
      frames.map((frame) => {
        const cards = effective.filter((p) => p.asset.id === frame.asset.id);
        if (!cards.length) return frame;
        const x = Math.min(...cards.map((c) => c.x)) - 14;
        const y = Math.min(...cards.map((c) => c.y)) - 34;
        const w = Math.max(...cards.map((c) => c.x + CARD_W)) + 14 - x;
        const h = Math.max(...cards.map((c) => c.y + CARD_H)) + 14 - y;
        return { asset: frame.asset, x, y, w, h };
      }),
    [frames, effective]
  );

  /* 连线：按变体的父图 id 画；父图不存在/跨资产/成环的都算坏线 */
  const edges = useMemo(() => {
    const byId = new Map(effective.map((p) => [p.variant.id, p]));
    const out: { key: string; d: string; bad: boolean }[] = [];
    for (const p of effective) {
      const parentId = p.variant.parent;
      if (!parentId) continue;
      const parent = byId.get(parentId);
      let bad = !parent || parent.asset.id !== p.asset.id;
      if (!bad) {
        // 顺着父图往上走一圈，撞到自己就是成环
        const seen = new Set<string>([p.variant.id]);
        let cursor: Placed | undefined = parent;
        while (cursor?.variant.parent) {
          if (seen.has(cursor.variant.id)) {
            bad = true;
            break;
          }
          seen.add(cursor.variant.id);
          cursor = byId.get(cursor.variant.parent);
          if (!cursor) {
            bad = true;
            break;
          }
        }
      }
      if (!parent) {
        out.push({ key: p.variant.id, d: "", bad: true });
        continue;
      }
      const x1 = parent.x + CARD_W;
      const y1 = parent.y + IMG_H / 2;
      const x2 = p.x;
      const y2 = p.y + IMG_H / 2;
      const dx = Math.max(40, Math.abs(x2 - x1) / 2);
      out.push({ key: p.variant.id, d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`, bad });
    }
    return out;
  }, [effective]);

  const badEdges = edges.filter((e) => e.bad).length;
  const flashing = Date.now() - flashAt < 1600;

  const selected = effective.find((p) => p.asset.id === activeId && p.variant.id === activeVariant) || null;

  /* 换了延伸方向：提示词还是默认/空的，就跟着换成对应的延伸说法 */
  useEffect(() => {
    if (extendDir === "none") return;
    const next = EXTEND_PROMPT[extendDir];
    setPrompt((prev) => (prev.trim() && !Object.values(EXTEND_PROMPT).includes(prev) ? prev : next));
  }, [extendDir]);

  /* 容器尺寸（小地图算视口框要用） */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toWorld = (cx: number, cy: number) => {
    const el = wrapRef.current;
    const rect = el?.getBoundingClientRect() || { left: 0, top: 0 };
    const { k, x, y } = viewRef.current;
    return { x: (cx - rect.left - x) / k, y: (cy - rect.top - y) / k };
  };

  /* 拖拽 / 平移 / 框选：pointermove 绑在 window 上，拖出画布也不丢 */
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.mode === "pan") {
        setView((prev) => ({ ...prev, x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy }));
      } else if (d.mode === "box") {
        const w = toWorld(e.clientX, e.clientY);
        setBox({ x1: d.x1, y1: d.y1, x2: w.x, y2: w.y });
      } else {
        const k = viewRef.current.k;
        const rawDx = (e.clientX - d.sx) / k;
        const rawDy = (e.clientY - d.sy) / k;
        const moving = new Set(d.ids.map((i) => i.vid));
        const others = effRef.current.filter((p) => !moving.has(p.variant.id)).map((p) => ({ x: p.x, y: p.y }));
        const snap = snapDelta(d.primary.x + rawDx, d.primary.y + rawDy, others, k);
        setGuides(snap.guides);
        const dx = rawDx + snap.dx;
        const dy = rawDy + snap.dy;
        const next: Record<string, Pos> = {};
        for (const item of d.ids) next[item.vid] = { x: Math.round(item.x + dx), y: Math.round(item.y + dy) };
        setDragPos(next);
      }
    };
    const up = (e: PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      setPanning(false);
      if (!d) return;
      if (d.mode === "box") {
        const w = toWorld(e.clientX, e.clientY);
        const x1 = Math.min(d.x1, w.x);
        const x2 = Math.max(d.x1, w.x);
        const y1 = Math.min(d.y1, w.y);
        const y2 = Math.max(d.y1, w.y);
        setBox(null);
        if (x2 - x1 < 4 && y2 - y1 < 4) return;
        const hits = effRef.current.filter(
          (p) => p.x + CARD_W >= x1 && p.x <= x2 && p.y + CARD_H >= y1 && p.y <= y2
        );
        setMulti(hits.map((p) => p.variant.id));
        if (hits.length) cbRef.current.onSelect(hits[0].asset.id, hits[0].variant.id);
        return;
      }
      if (d.mode !== "card") return;
      const moved = dragPosRef.current;
      setDragPos(null);
      setGuides([]);
      if (Math.abs(e.clientX - d.sx) < 2 && Math.abs(e.clientY - d.sy) < 2) return;
      const entries = d.ids.map((item) => ({
        assetId: item.assetId,
        vid: item.vid,
        x: moved?.[item.vid]?.x ?? item.x,
        y: moved?.[item.vid]?.y ?? item.y
      }));
      void persistNodes(entries);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  /* 滚轮缩放（React 的 onWheel 是被动监听，挡不住页面滚动，只能自己挂） */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      setView((prev) => {
        const k = Math.min(1.8, Math.max(0.25, prev.k * (e.deltaY < 0 ? 1.12 : 0.9)));
        const ratio = k / prev.k;
        return { k, x: mx - (mx - prev.x) * ratio, y: my - (my - prev.y) * ratio };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  /* 左栏点资产：把这一簇挪到画面中间 */
  useEffect(() => {
    if (!focusTick) return;
    const el = wrapRef.current;
    const frame = frames.find((f) => f.asset.id === activeId);
    if (!el || !frame) return;
    const rect = el.getBoundingClientRect();
    const k = Math.min(1.3, Math.max(0.45, Math.min(rect.width / (frame.w + 220), rect.height / (frame.h + 220))));
    setView({ k, x: rect.width / 2 - (frame.x + frame.w / 2) * k, y: rect.height / 2 - (frame.y + frame.h / 2) * k });
  }, [focusTick]);

  useEffect(() => {
    setSrcSize({ w: 0, h: 0 });
  }, [activeVariant]);

  const setLocalCanvas = (assetId: string, canvas: AssetCanvas) => {
    const current = projectRef.current;
    setProject({ ...current, assets: current.assets.map((a) => (a.id === assetId ? { ...a, canvas } : a)) });
  };

  async function persistNode(assetId: string, vid: string, patch: Partial<CanvasNode>) {
    const current = projectRef.current;
    const asset = current.assets.find((a) => a.id === assetId);
    if (!asset) return;
    const canvas: AssetCanvas = { nodes: { ...(asset.canvas?.nodes || {}) } };
    const prevNode = canvas.nodes[vid] || { x: 0, y: 0 };
    canvas.nodes[vid] = { ...prevNode, ...patch };
    setLocalCanvas(assetId, canvas);
    try {
      await api.patchAsset(current.id, assetId, { canvas });
    } catch (error) {
      toastError(error);
    }
  }

  /** 一次写多张卡片的位置（按资产合并，一个资产只发一次 PATCH） */
  async function persistNodes(entries: { assetId: string; vid: string; x: number; y: number }[]) {
    const current = projectRef.current;
    const byAsset = new Map<string, AssetCanvas>();
    for (const entry of entries) {
      const asset = current.assets.find((a) => a.id === entry.assetId);
      if (!asset) continue;
      const canvas = byAsset.get(entry.assetId) || { nodes: { ...(asset.canvas?.nodes || {}) } };
      canvas.nodes[entry.vid] = { ...(canvas.nodes[entry.vid] || { x: 0, y: 0 }), x: entry.x, y: entry.y };
      byAsset.set(entry.assetId, canvas);
    }
    if (!byAsset.size) return;
    setProject({
      ...current,
      assets: current.assets.map((a) => (byAsset.has(a.id) ? { ...a, canvas: byAsset.get(a.id)! } : a))
    });
    for (const [aid, canvas] of byAsset) {
      try {
        await api.patchAsset(current.id, aid, { canvas });
      } catch (error) {
        toastError(error);
      }
    }
  }

  const startBackground = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    const target = e.target as HTMLElement;
    if (target.closest(".cv-card, .cv-panel, .cv-toolbar, .cv-menu, .cv-map")) return;
    if (e.button === 1 || spaceDown) {
      e.preventDefault();
      dragRef.current = { mode: "pan", sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
      setPanning(true);
      return;
    }
    if (e.button !== 0) return;
    setPick(null);
    const w = toWorld(e.clientX, e.clientY);
    dragRef.current = { mode: "box", x1: w.x, y1: w.y };
    setBox({ x1: w.x, y1: w.y, x2: w.x, y2: w.y });
    if (!e.shiftKey) setMulti([]);
  };

  const toggleMulti = (vid: string) => {
    setMulti((prev) => (prev.includes(vid) ? prev.filter((id) => id !== vid) : [...prev, vid]));
  };

  const startCard = (e: React.PointerEvent, p: Placed) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      toggleMulti(p.variant.id);
      return;
    }
    const already = selIds.has(p.variant.id);
    if (!already) {
      setMulti([]);
      onSelect(p.asset.id, p.variant.id);
    }
    const ids = effective
      .filter((q) => q.variant.id === p.variant.id || (already && selIds.has(q.variant.id)))
      .map((q) => ({ vid: q.variant.id, assetId: q.asset.id, x: q.x, y: q.y }));
    dragRef.current = { mode: "card", sx: e.clientX, sy: e.clientY, ids, primary: { x: p.x, y: p.y } };
    const start: Record<string, Pos> = {};
    for (const item of ids) start[item.vid] = { x: item.x, y: item.y };
    setDragPos(start);
  };

  const fit = () => {
    const el = wrapRef.current;
    if (!el || !effective.length) return;
    const rect = el.getBoundingClientRect();
    const minX = Math.min(...effective.map((p) => p.x)) - 60;
    const minY = Math.min(...effective.map((p) => p.y)) - 60;
    const maxX = Math.max(...effective.map((p) => p.x + CARD_W)) + 60;
    const maxY = Math.max(...effective.map((p) => p.y + CARD_H)) + 60;
    const w = maxX - minX;
    const h = maxY - minY;
    const k = Math.min(1.4, Math.max(0.2, Math.min(rect.width / (w + 80), rect.height / (h + 80))));
    setView({ k, x: (rect.width - w * k) / 2 - minX * k, y: (rect.height - h * k) / 2 - minY * k });
  };

  /* 刚出的一张：先亮边，2.6 秒后自己退掉 */
  const [fresh, setFresh] = useState("");
  useEffect(() => {
    if (!fresh) return;
    const timer = window.setTimeout(() => setFresh(""), 2600);
    return () => window.clearTimeout(timer);
  }, [fresh]);

  /* 第一次进来：直接落在最新出图的那一簇上；一张图都没有才退回整块适配 */
  const fittedRef = useRef(false);
  useEffect(() => {
    if (fittedRef.current || !effective.length) return;
    fittedRef.current = true;
    const newest = effective.reduce((best, p) =>
      (p.variant.createdAt || "") > (best.variant.createdAt || "") ? p : best
    );
    const el = wrapRef.current;
    const frame = frames.find((f) => f.asset.id === newest.asset.id);
    if (!el || !frame) {
      const timer = window.setTimeout(fit, 30);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => {
      const rect = el.getBoundingClientRect();
      const k = Math.min(1.1, Math.max(0.5, Math.min(rect.width / (frame.w + 220), rect.height / (frame.h + 220))));
      setView({ k, x: rect.width / 2 - (frame.x + frame.w / 2) * k, y: rect.height / 2 - (frame.y + frame.h / 2) * k });
      setFresh(newest.variant.id);
    }, 30);
    return () => window.clearTimeout(timer);
  }, [effective.length]);

  /* 新出的图自己飞到眼前：盯着变体 id 清单，多出来的那张就居中对齐 */
  const knownIdsRef = useRef<Set<string> | null>(null);
  const [flyTo, setFlyTo] = useState("");

  useEffect(() => {
    const ids = new Set<string>();
    for (const asset of project.assets) for (const variant of asset.variants) ids.add(variant.id);
    const known = knownIdsRef.current;
    knownIdsRef.current = ids;
    if (!known) return;
    let fresh = "";
    for (const id of ids) if (!known.has(id)) fresh = id;
    if (fresh) setFlyTo(fresh);
  }, [project.assets]);

  useEffect(() => {
    if (!flyTo) return;
    const el = wrapRef.current;
    const card = effective.find((p) => p.variant.id === flyTo);
    if (!el || !card) return;
    const rect = el.getBoundingClientRect();
    const k = Math.min(viewRef.current.k, 1);
    setView({
      k,
      x: rect.width / 2 - (card.x + CARD_W / 2) * k,
      y: rect.height / 2 - (card.y + CARD_H / 2) * k
    });
    setFresh(flyTo);
    setFlyTo("");
  }, [flyTo, effective]);

  const dims = useMemo(() => {
    const fitLong = (w: number, h: number) => {
      const long = Math.max(w, h) || 1024;
      const scale = long > 1536 ? 1536 / long : 1;
      return { width: Math.round((w * scale) / 16) * 16, height: Math.round((h * scale) / 16) * 16 };
    };
    if (sizeKey === "auto") return fitLong(srcSize.w || 1024, srcSize.h || 1024);
    const table: Record<string, [number, number]> = {
      "1:1": [1024, 1024],
      "16:9": [1536, 864],
      "9:16": [864, 1536],
      "3:4": [1152, 1536]
    };
    const pair = table[sizeKey] || table["1:1"];
    return { width: pair[0], height: pair[1] };
  }, [sizeKey, srcSize]);

  /** 从某张图往外延伸（右键 / 悬浮工具条 / 右侧面板都走这里） */
  /** 用这张图当 <Picture 1> 出角色三视图（tela 横排三联），默认 3072×2048 那档 */
  const makeThreeView = async (p: Placed) => {
    if (!p.variant.url) {
      toast("这张图没有源文件，出不了三视图");
      return;
    }
    setThreeBusy(p.variant.id);
    setThreeSince(Date.now());
    try {
      const form = new FormData();
      form.set("variantId", p.variant.id);
      form.set("layout", "three");
      const out = await api.cardViews(project.id, p.asset.id, form);
      await onRefresh();
      onSelect(p.asset.id, out.variant.id);
      toast(`三视图出完了（${out.seconds} 秒），已存成新变体`);
    } catch (error) {
      toastError(error);
    } finally {
      setThreeBusy("");
      setThreeSince(0);
    }
  };

  const generateExtend = async (p: Placed, dir: Exclude<ExtendDir, "none">, text: string) => {
    if (!p.variant.url) {
      toast("这张图没有源文件，延伸不了");
      return;
    }
    if (!text.trim()) {
      toast("先写一句要补什么");
      return;
    }
    setBusy(true);
    try {
      const padded = await padForExtend(p.variant.url, dir, extendFactor);
      const form = new FormData();
      form.set("image", padded.blob, "extend.png");
      form.set("variantId", p.variant.id);
      form.set("prompt", text.trim());
      form.set("label", `向${DIR_TEXT[dir]}延伸`);
      form.set("width", String(padded.width));
      form.set("height", String(padded.height));
      const out = await api.img2imgUpload(project.id, p.asset.id, form);
      const stepX = CARD_W + 72;
      const stepY = CARD_H + 72;
      const nx = dir === "left" ? p.x - stepX : dir === "up" || dir === "down" ? p.x : p.x + stepX;
      const ny = dir === "up" ? p.y - stepY : dir === "down" ? p.y + stepY : p.y;
      const canvas: AssetCanvas = { nodes: { ...(p.asset.canvas?.nodes || {}) } };
      canvas.nodes[out.variant.id] = { x: Math.round(nx), y: Math.round(ny) };
      await api.patchAsset(project.id, p.asset.id, { canvas });
      await onRefresh();
      onSelect(p.asset.id, out.variant.id);
      setPrompt("");
      toast(`出图了（${out.seconds} 秒），已经挂在选中这张图的旁边`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const runImg2img = async () => {
    if (!selected || !prompt.trim()) return;
    if (extendDir !== "none") {
      await generateExtend(selected, extendDir, prompt);
      return;
    }
    setBusy(true);
    try {
      const out = await api.img2img(project.id, selected.asset.id, {
        variantId: selected.variant.id,
        prompt: prompt.trim(),
        width: dims.width,
        height: dims.height
      });
      const stepX = CARD_W + 72;
      const nx = selected.x + stepX;
      const canvas: AssetCanvas = { nodes: { ...(selected.asset.canvas?.nodes || {}) } };
      canvas.nodes[out.variant.id] = { x: Math.round(nx), y: Math.round(selected.y) };
      await api.patchAsset(project.id, selected.asset.id, { canvas });
      await onRefresh();
      onSelect(selected.asset.id, out.variant.id);
      setPrompt("");
      toast(`出图了（${out.seconds} 秒），已经挂在选中这张图的旁边`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const bindSound = async (soundId: string) => {
    if (!selected) return;
    await persistNode(selected.asset.id, selected.variant.id, { soundId: soundId || undefined });
    toast(soundId ? "已经把这段声音绑到这张图上" : "已解除这张图的配音");
  };

  const makeVoice = async () => {
    if (!selected || !ttsText.trim()) return;
    setTtsBusy(true);
    try {
      await api.generateSound(project.id, selected.asset.id, {
        text: ttsText.trim(),
        label: ttsText.trim().slice(0, 14),
        count: 1
      });
      await onRefresh();
      toast("配音已合成，点这行「绑定」挂到这张图上");
      setTtsText("");
    } catch (error) {
      toastError(error);
    } finally {
      setTtsBusy(false);
    }
  };

  const uploadSound = async (file: File) => {
    if (!selected) return;
    setUpBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const out = await api.uploadVoice(project.id, selected.asset.id, form);
      await onRefresh();
      await persistNode(selected.asset.id, selected.variant.id, { soundId: out.sound.id });
      toast("声音已上传并绑到这张图上");
    } catch (error) {
      toastError(error);
    } finally {
      setUpBusy(false);
    }
  };

  const uploadImage = async (file: File) => {
    if (!activeId) {
      toast("先在左边选一个资产，再往画布加图");
      return;
    }
    setUpBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("label", "画布导入");
      await api.addVariant(project.id, activeId, form);
      await onRefresh();
      toast("已加到画布");
    } catch (error) {
      toastError(error);
    } finally {
      setUpBusy(false);
    }
  };

  const resetActive = async (assetId = activeId) => {
    const asset = project.assets.find((a) => a.id === assetId);
    if (!asset) return;
    if (!window.confirm(`把「${asset.name}」的图按默认布局重新排一遍？`)) return;
    setLocalCanvas(asset.id, { nodes: {} });
    try {
      await api.patchAsset(project.id, asset.id, { canvas: { nodes: {} } });
    } catch (error) {
      toastError(error);
    }
  };

  const autoLayoutAll = async () => {
    if (!window.confirm("把整张画布按默认布局重排一遍？（手动拖过的位置会清掉）")) return;
    try {
      for (const a of project.assets) {
        if (a.canvas?.nodes && Object.keys(a.canvas.nodes).length) {
          await api.patchAsset(project.id, a.id, { canvas: { nodes: {} } });
        }
      }
      await onRefresh();
      window.setTimeout(fit, 80);
      toast("已按默认布局重排");
    } catch (error) {
      toastError(error);
    }
  };

  const copySelected = () => {
    const items = effective.filter((p) => selIds.has(p.variant.id)).map((p) => ({ assetId: p.asset.id, variantId: p.variant.id }));
    if (!items.length) {
      toast("先选一张图再复制");
      return;
    }
    setClip(items);
    toast(`复制了 ${items.length} 张，右键「粘贴」或 Ctrl+V`);
  };

  const paste = async (source: ClipItem[] = clip) => {
    if (!source.length) {
      toast("剪贴板是空的，先复制一张图");
      return;
    }
    setPasting(true);
    try {
      const made: { assetId: string; vid: string }[] = [];
      const patches = new Map<string, AssetCanvas>();
      for (const item of source) {
        const out = await api.duplicateVariant(project.id, item.assetId, item.variantId);
        made.push({ assetId: item.assetId, vid: out.variant.id });
        const srcPlaced = effective.find((p) => p.variant.id === item.variantId);
        const asset = projectRef.current.assets.find((a) => a.id === item.assetId);
        const canvas = patches.get(item.assetId) || { nodes: { ...(asset?.canvas?.nodes || {}) } };
        canvas.nodes[out.variant.id] = {
          x: Math.round((srcPlaced?.x ?? 40) + 36),
          y: Math.round((srcPlaced?.y ?? 40) + 36)
        };
        patches.set(item.assetId, canvas);
      }
      for (const [aid, canvas] of patches) await api.patchAsset(project.id, aid, { canvas });
      await onRefresh();
      setMulti(made.map((m) => m.vid));
      if (made.length) onSelect(made[0].assetId, made[0].vid);
      toast(`粘了 ${made.length} 张`);
    } catch (error) {
      toastError(error);
    } finally {
      setPasting(false);
    }
  };

  const removeSelected = async () => {
    const items = effective.filter((p) => selIds.has(p.variant.id));
    if (!items.length) return;
    const ask = items.length === 1 ? `删掉「${items[0].variant.label || "这张图"}」？` : `删掉选中的 ${items.length} 张图？`;
    if (!window.confirm(ask)) return;
    try {
      for (const p of items) await api.deleteVariant(project.id, p.asset.id, p.variant.id);
      setMulti([]);
      await onRefresh();
      toast("删掉了");
    } catch (error) {
      toastError(error);
    }
  };

  const validate = () => {
    setFlashAt(Date.now());
    toast(badEdges ? `有 ${badEdges} 条连线有问题：父图被删、跨资产或成环` : `连线都正常（${edges.length} 条）`);
  };

  const openMenu = (e: React.MouseEvent, kind: "canvas" | "card", target?: Placed) => {
    e.preventDefault();
    e.stopPropagation();
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setMenu({
      x: Math.max(6, Math.min(e.clientX - rect.left, rect.width - 200)),
      y: Math.max(6, Math.min(e.clientY - rect.top, rect.height - 24)),
      kind,
      assetId: target?.asset.id,
      variantId: target?.variant.id
    });
    if (target && !selIds.has(target.variant.id)) {
      setMulti([]);
      onSelect(target.asset.id, target.variant.id);
    }
  };

  /* 右键菜单：点外面 / 滚轮 / Esc 都收起来 */
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("wheel", close, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("wheel", close);
    };
  }, [menu]);

  /* 键盘：空格平移、Esc 清选、Ctrl+A/C/V/D、Delete、Ctrl+0 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (e.code === "Space") {
        e.preventDefault();
        setSpaceDown(true);
        return;
      }
      const meta = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") {
        setMenu(null);
        setMulti([]);
        return;
      }
      if (meta && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setMulti(effective.map((p) => p.variant.id));
        return;
      }
      if (meta && e.key.toLowerCase() === "c") {
        copySelected();
        return;
      }
      if (meta && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void paste();
        return;
      }
      if (meta && e.key.toLowerCase() === "d") {
        e.preventDefault();
        const items = effective
          .filter((p) => selIds.has(p.variant.id))
          .map((p) => ({ assetId: p.asset.id, variantId: p.variant.id }));
        if (items.length) void paste(items);
        return;
      }
      if (meta && e.key === "0") {
        e.preventDefault();
        fit();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        void removeSelected();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onUp);
    };
  }, [effective, selIds, clip]);

  const bound = selected ? selected.asset.sounds?.find((s) => s.id === selected.asset.canvas?.nodes?.[selected.variant.id]?.soundId) : null;
  // 上传是往头插、生成是往尾推，两种都存，所以按时间倒序取最近几段
  const recentSounds = (selected?.asset.sounds || [])
    .slice()
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 6);

  /* 小地图：卡片包围盒 ∪ 当前视口 */
  const viewRect = { x: -view.x / view.k, y: -view.y / view.k, w: size.w / view.k, h: size.h / view.k };
  const mapBounds = useMemo(() => {
    const xs = effective.flatMap((p) => [p.x, p.x + CARD_W]).concat([viewRect.x, viewRect.x + viewRect.w]);
    const ys = effective.flatMap((p) => [p.y, p.y + CARD_H]).concat([viewRect.y, viewRect.y + viewRect.h]);
    const minX = Math.min(...xs) - 60;
    const minY = Math.min(...ys) - 60;
    const maxX = Math.max(...xs) + 60;
    const maxY = Math.max(...ys) + 60;
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }, [effective, viewRect.x, viewRect.y, viewRect.w, viewRect.h]);

  const mapJump = (e: React.MouseEvent) => {
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const fy = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const wx = mapBounds.x + fx * mapBounds.w;
    const wy = mapBounds.y + fy * mapBounds.h;
    setView((v) => ({ ...v, x: size.w / 2 - wx * v.k, y: size.h / 2 - wy * v.k }));
  };

  const menuTarget = menu?.kind === "card" ? effective.find((p) => p.variant.id === menu.variantId) : null;
  const menuSelCount = effective.filter((p) => selIds.has(p.variant.id)).length;

  const menuItem = (label: string, onClick: () => void, extra?: { hint?: string; disabled?: boolean; danger?: boolean }) => (
    <button
      key={label}
      className={`cv-menu-item${extra?.danger ? " danger" : ""}`}
      disabled={extra?.disabled}
      onClick={() => {
        setMenu(null);
        onClick();
      }}
    >
      <span>{label}</span>
      {extra?.hint && <em>{extra.hint}</em>}
    </button>
  );

  return (
    <div
      className={`cv-wrap${panning ? " panning" : ""}`}
      ref={wrapRef}
      onPointerDown={startBackground}
      onContextMenu={(e) => openMenu(e, "canvas")}
      style={{ cursor: panning ? "grabbing" : box ? "crosshair" : spaceDown ? "grab" : "default" }}
    >
      <div className="cv-toolbar">
        <strong style={{ fontSize: 12.5 }}>画布</strong>
        <span className="cv-hint">滚轮缩放 · 空白拖=框选 · 中键/空格拖=平移 · 双击开详情 · 右键出菜单</span>
        <div className="spacer" />
        <button className={`btn ghost sm${badEdges ? " warn" : ""}`} onClick={validate} title="校验父子连线">
          校验{badEdges ? ` ${badEdges}` : ""}
        </button>
        <button className={`btn ghost sm${showMap ? " on" : ""}`} onClick={() => setShowMap((v) => !v)} title="小地图">
          小地图
        </button>
        <button className="btn ghost sm" onClick={() => setView((v) => ({ ...v, k: Math.max(0.25, v.k / 1.2) }))}>
          −
        </button>
        <span className="mono" style={{ fontSize: 11, color: "var(--faint)", width: 38, textAlign: "center" }}>
          {Math.round(view.k * 100)}%
        </span>
        <button className="btn ghost sm" onClick={() => setView((v) => ({ ...v, k: Math.min(1.8, v.k * 1.2) }))}>
          ＋
        </button>
        <button className="btn ghost sm" onClick={fit}>
          适应
        </button>
        <button className="btn ghost sm" disabled={!activeId || upBusy} onClick={() => fileRef.current?.click()}>
          <IconUpload size={12} /> 加图
        </button>
        <button className="btn ghost sm" disabled={!activeId} onClick={() => void resetActive()}>
          重排
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void uploadImage(f);
          }}
        />
      </div>

      <div className="cv-layer" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className="cv-edges">
          {edges.map((edge) => (
            <path key={edge.key} d={edge.d} className={`${edge.bad ? "bad" : ""}${edge.bad && flashing ? " flash" : ""}`} />
          ))}
        </svg>

        {sections.map((section) => (
          <div key={section.type} className="cv-section" style={{ left: section.x, top: section.y }}>
            {TYPE_LABEL[section.type] || section.type}
          </div>
        ))}

        {liveFrames.map((frame) => (
          <div
            key={frame.asset.id}
            className={`cv-group${frame.asset.id === activeId ? " on" : ""}`}
            style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}
          >
            <div className="cv-group-label">
              {frame.asset.name}
              <span>{frame.asset.variants.length} 图</span>
            </div>
          </div>
        ))}

        {guides.map((g, i) =>
          g.axis === "v" ? (
            <div key={`v${i}`} className="cv-guide v" style={{ left: g.at }} />
          ) : (
            <div key={`h${i}`} className="cv-guide h" style={{ top: g.at }} />
          )
        )}

        {box && (
          <div
            className="cv-box"
            style={{
              left: Math.min(box.x1, box.x2),
              top: Math.min(box.y1, box.y2),
              width: Math.abs(box.x2 - box.x1),
              height: Math.abs(box.y2 - box.y1)
            }}
          />
        )}

        {effective.map((p) => {
          const v = p.variant;
          const isVideo = /\.(mp4|webm)$/i.test(v.file || "");
          const isSel = selIds.has(v.id);
          const isPrimary = v.id === activeVariant && p.asset.id === activeId;
          const isDim = filter !== "all" && p.asset.type !== filter;
          const node = p.asset.canvas?.nodes?.[v.id];
          return (
            <div
              key={v.id}
              className={`cv-card${isPrimary ? " sel" : ""}${isSel ? " multi" : ""}${isDim ? " dim" : ""}${
                hoverId === v.id && !dragPos ? " hover" : ""
              }${fresh === v.id ? " fresh" : ""}`}
              style={{ left: p.x, top: p.y, width: CARD_W }}
              onPointerDown={(e) => startCard(e, p)}
              onPointerEnter={() => {
                setHoverId(v.id);
                setPick((prev) => (prev && prev.vid !== v.id ? null : prev));
              }}
              onPointerLeave={() => setHoverId((prev) => (prev === v.id ? "" : prev))}
              onDoubleClick={() => onOpenInspector(v.id)}
              onContextMenu={(e) => openMenu(e, "card", p)}
            >
              {v.id === p.asset.cover && <span className="cv-badge">封面</span>}
              {node?.soundId && (
                <span className="cv-badge audio" title="这张图绑了声音">
                  ♪
                </span>
              )}
              {isVideo ? (
                <video src={v.url} muted loop playsInline />
              ) : v.url ? (
                <img src={v.url} alt={v.label} loading={fresh === v.id ? "eager" : "lazy"} draggable={false} />
              ) : (
                <div className="cv-ph">无图</div>
              )}
              {threeBusy === v.id && (
                <div className="cv-busy">
                  <span className="spin" />
                  出三视图 {threeSince ? `${Math.round((Date.now() - threeSince) / 1000)}s` : ""}
                </div>
              )}
              <div className="cv-cap">
                <span title={v.label}>{v.label || "变体"}</span>
              </div>
              <div className="cv-tools" onPointerDown={(e) => e.stopPropagation()}>
                {pick && pick.vid === v.id && (
                  <button
                    className="confirm"
                    disabled={busy || !!threeBusy}
                    title={`确认向${DIR_TEXT[pick.dir]}延伸出图`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const dir = pick.dir;
                      setPick(null);
                      void generateExtend(p, dir, prompt.trim() || EXTEND_PROMPT[dir]);
                    }}
                  >
                    ✓ 确认
                  </button>
                )}
                <button
                  key="three"
                  title="出三视图（tela 同款角色卡 · 正/背去头身体 + 脸特写）"
                  disabled={busy || !!threeBusy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void makeThreeView(p);
                  }}
                >
                  {threeBusy === v.id ? "…" : DIR_GLYPH.right}
                </button>
                {(["left", "up", "down"] as const).map((dir) => (
                  <button
                    key={dir}
                    className={pick && pick.vid === v.id && pick.dir === dir ? "pick" : undefined}
                    title={`向${DIR_TEXT[dir]}延伸（先选方向，再点 ✓ 确认）`}
                    disabled={busy || !!threeBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPick((prev) => (prev && prev.vid === v.id && prev.dir === dir ? null : { vid: v.id, dir }));
                    }}
                  >
                    {DIR_GLYPH[dir]}
                  </button>
                ))}
                <button
                  title="复制这张图"
                  onClick={(e) => {
                    e.stopPropagation();
                    setClip([{ assetId: p.asset.id, variantId: v.id }]);
                    toast("已复制，右键「粘贴」或 Ctrl+V");
                  }}
                >
                  <IconCopy size={11} />
                </button>
                <button
                  title="删掉这张图"
                  onClick={(e) => {
                    e.stopPropagation();
                    void (async () => {
                      if (!window.confirm(`删掉「${v.label || "这张图"}」？`)) return;
                      try {
                        await api.deleteVariant(project.id, p.asset.id, v.id);
                        await onRefresh();
                      } catch (error) {
                        toastError(error);
                      }
                    })();
                  }}
                >
                  <IconTrash size={11} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {showMap && effective.length > 0 && (
        <div className="cv-map" onClick={mapJump} title="点一下跳到那里">
          <svg viewBox={`${mapBounds.x} ${mapBounds.y} ${mapBounds.w} ${mapBounds.h}`} preserveAspectRatio="none">
            {liveFrames.map((f) => (
              <rect key={f.asset.id} x={f.x} y={f.y} width={f.w} height={f.h} className="map-frame" />
            ))}
            {effective.map((p) => (
              <rect
                key={p.variant.id}
                x={p.x}
                y={p.y}
                width={CARD_W}
                height={CARD_H}
                className={`map-card${selIds.has(p.variant.id) ? " on" : ""}`}
              />
            ))}
            <rect x={viewRect.x} y={viewRect.y} width={viewRect.w} height={viewRect.h} className="map-view" />
          </svg>
        </div>
      )}

      {!project.assets.length && (
        <div className="cv-empty">
          <strong>画布还是空的</strong>
          <span>左边「导入资产图」建第一个资产，图会作为节点出现在这里</span>
        </div>
      )}

      {menu && (
        <div
          className="cv-menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {menu.kind === "card" && menuTarget ? (
            <>
              {menuItem("打开详情", () => onOpenInspector(menuTarget.variant.id), { hint: "双击" })}
              {menuSelCount > 1 && menuItem(`复制选中的 ${menuSelCount} 张`, copySelected, { hint: "Ctrl+C" })}
              {menuSelCount <= 1 && menuItem("复制这张图", copySelected, { hint: "Ctrl+C" })}
              {(["right", "left", "up", "down"] as const).map((dir) =>
                menuItem(`向${DIR_TEXT[dir]}延伸`, () => void generateExtend(menuTarget, dir, prompt.trim() || EXTEND_PROMPT[dir]), {
                  hint: DIR_GLYPH[dir],
                  disabled: busy || !menuTarget.variant.url
                })
              )}
              {menuItem("粘贴到画布", () => void paste(), { hint: "Ctrl+V", disabled: !clip.length || pasting })}
              {menuItem("设为封面", () => {
                void (async () => {
                  try {
                    await api.setCover(project.id, menuTarget.asset.id, menuTarget.variant.id);
                    await onRefresh();
                    toast("已设为封面");
                  } catch (error) {
                    toastError(error);
                  }
                })();
              })}
              {menuTarget.asset.canvas?.nodes?.[menuTarget.variant.id]?.soundId &&
                menuItem(
                  "解绑配音",
                  () => void persistNode(menuTarget.asset.id, menuTarget.variant.id, { soundId: undefined }).then(() => {
                    toast("已解除这张图的配音");
                  })
                )}
              {menuItem("重排这一簇", () => void resetActive(menuTarget.asset.id))}
              <div className="cv-menu-sep" />
              {menuItem(menuSelCount > 1 ? `删除选中的 ${menuSelCount} 张` : "删除这张图", () => void removeSelected(), {
                hint: "Del",
                danger: true
              })}
            </>
          ) : (
            <>
              {menuItem("自动布局（整理全部）", () => void autoLayoutAll(), { hint: "按资产分簇" })}
              {menuItem(`适应视野`, fit, { hint: "Ctrl+0" })}
              {menuItem("全选", () => setMulti(effective.map((p) => p.variant.id)), { hint: "Ctrl+A" })}
              {menuItem("粘贴到画布", () => void paste(), { hint: "Ctrl+V", disabled: !clip.length || pasting })}
              {menuItem("加图到当前资产", () => fileRef.current?.click(), { disabled: !activeId })}
              {menuItem(showMap ? "隐藏小地图" : "显示小地图", () => setShowMap((v) => !v))}
              <div className="cv-menu-sep" />
              {menuItem("校验连线", validate, { hint: badEdges ? `${badEdges} 条异常` : "正常" })}
            </>
          )}
        </div>
      )}

      <aside className="cv-panel" onPointerDown={(e) => e.stopPropagation()}>
        {!selected ? (
          <div className="cv-panel-hint">
            <strong>点一张图</strong>
            <span>可以在这张图上做延伸（图生图），也可以把配音绑到它上面。</span>
          </div>
        ) : (
          <>
            <div className="cv-panel-head">
              {selected.variant.url ? (
                <img
                  src={selected.variant.url}
                  alt=""
                  onLoad={(e) => setSrcSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                />
              ) : (
                <div className="cv-ph">无图</div>
              )}
              <div style={{ minWidth: 0 }}>
                <div className="nm">{selected.asset.name}</div>
                <div className="ty">
                  {selected.variant.label || "变体"}
                  {selected.variant.parent ? " · 延伸图" : ""}
                </div>
              </div>
              <button className="btn ghost sm" onClick={() => onOpenInspector(selected.variant.id)}>
                详情
              </button>
            </div>

            <div className="cv-block">
              <div className="cv-block-title">图生图 · 这张改成什么样</div>
              <textarea
                className="textarea"
                rows={3}
                value={prompt}
                placeholder="例如：向右延伸画面，补出右边被裁掉的走廊；同一个人，光别变"
                onChange={(e) => setPrompt(e.target.value)}
              />
              <div className="cv-chips">
                {QUICK_PROMPTS.map((text, i) => (
                  <button
                    key={text}
                    className="btn ghost sm"
                    onClick={() => setPrompt(text)}
                  >
                    {["换机位", "切特写", "换背景"][i]}
                  </button>
                ))}
              </div>
              <div className="cv-tip">位置延伸</div>
              <div className="cv-chips">
                {EXTEND_DIRS.map((item) => (
                  <button
                    key={item.key}
                    className={`btn ghost sm${extendDir === item.key ? " on" : ""}`}
                    onClick={() => setExtendDir(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {extendDir !== "none" && (
                <div className="cv-chips">
                  {[1.5, 2].map((factor) => (
                    <button
                      key={factor}
                      className={`btn ghost sm${extendFactor === factor ? " on" : ""}`}
                      onClick={() => setExtendFactor(factor)}
                    >
                      延伸 ×{factor}
                    </button>
                  ))}
                </div>
              )}
              <div className="row">
                <select
                  className="select"
                  value={sizeKey}
                  disabled={extendDir !== "none"}
                  onChange={(e) => setSizeKey(e.target.value)}
                >
                  <option value="auto">原图比例</option>
                  <option value="1:1">1:1</option>
                  <option value="16:9">16:9</option>
                  <option value="9:16">9:16</option>
                  <option value="3:4">3:4</option>
                </select>
                <button className="btn primary" disabled={busy || !prompt.trim()} onClick={() => void runImg2img()}>
                  {busy ? "出图中…" : extendDir === "none" ? "生成新图" : "生成延伸图"}
                </button>
              </div>
              <div className="cv-tip">
                {extendDir === "none"
                  ? `${dims.width}×${dims.height}，出完挂在这张右边并连线；约 1–3 分钟。`
                  : `先把这张图垫成更宽/更高的画幅再补内容（×${extendFactor}），出完挂在${EXTEND_DIRS.find((d) => d.key === extendDir)?.label.replace("向", "")}侧并连线；要指定补什么（街景/森林/办公室）就改上面那句，写得越具体补得越准。`}
              </div>
            </div>

            <div className="cv-block">
              <div className="cv-block-title">
                声音
                {bound && <span className="tag ok">已绑</span>}
                <div className="spacer" />
                <button className="btn ghost sm" onClick={() => void onRefresh()}>
                  刷新
                </button>
              </div>
              {bound?.url ? (
                <>
                  <audio controls preload="auto" src={bound.url} />
                  <div className="row">
                    <span style={{ fontSize: 11, color: "var(--faint)" }}>{bound.label}</span>
                    <div className="spacer" />
                    <button className="btn ghost sm" onClick={() => void bindSound("")}>
                      解除
                    </button>
                  </div>
                </>
              ) : (
                <div className="cv-tip">这张图还没绑声音：下面出一段配音，或上传一段。</div>
              )}
              <div className="row">
                <input
                  className="input"
                  value={ttsText}
                  placeholder="一句台词，直接出配音"
                  onChange={(e) => setTtsText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void makeVoice();
                  }}
                />
                <button className="btn" disabled={ttsBusy || !ttsText.trim()} onClick={() => void makeVoice()}>
                  {ttsBusy ? "提交中…" : "配音"}
                </button>
              </div>
              <label className="btn ghost sm" style={{ width: "100%" }}>
                <IconUpload size={12} /> {upBusy ? "上传中…" : "上传一段音频当这条图的配音"}
                <input
                  type="file"
                  accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void uploadSound(f);
                  }}
                />
              </label>
              <div className="cv-sounds">
                {recentSounds.map((s) => (
                  <div key={s.id} className={`cv-sound${bound?.id === s.id ? " on" : ""}`}>
                    <span title={s.text || s.label}>{s.label || "样音"}</span>
                    <button className="btn ghost sm" onClick={() => void bindSound(s.id)}>
                      {bound?.id === s.id ? "已绑" : "绑定"}
                    </button>
                  </div>
                ))}
                {!recentSounds.length && <span className="cv-tip">这个资产还没有声音素材。</span>}
              </div>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
