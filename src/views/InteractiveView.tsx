import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ClipboardList, Download, FileText, Film, GitBranch, Image as ImageIcon, Images, LayoutGrid, Link2, Loader2, Play, Plus, RefreshCw, Save, Trash2, Unlink, X } from "lucide-react";
import { interactiveGames } from "../api";
import { toast, toastError } from "../toast";
import { FileIngestDialog } from "./InteractiveFileDialog";
import { GameAssetShelf } from "./GameAssetShelf";
import type {
  Aspect,
  EndingKind,
  IStoryCondition,
  IStoryDragTarget,
  IStoryEffect,
  IStoryHotspot,
  IStoryNode,
  IStoryVariable,
  IShotOptionChapter,
  IProductionRow,
  InteractiveGame,
  InteractiveGamePayload,
  InteractiveIssue,
  InteractiveMediaFile,
  InteractiveSource,
  InteractiveStats,
  InteractiveStory,
  InteractiveNodeKind
} from "../types";
import "../interactive.css";

const KIND_LABEL: Record<InteractiveNodeKind, string> = {
  scene: "剧情",
  qte: "限时 QTE",
  explore: "移动探索",
  drag: "道具解谜",
  ending: "结局"
};

const ENDING_LABEL: Record<EndingKind, string> = {
  good: "好结局",
  bad: "坏结局",
  true: "真结局",
  hidden: "隐藏结局",
  neutral: "普通结局"
};

const OP_LABEL: Record<IStoryCondition["op"], string> = {
  ">=": "≥",
  "<=": "≤",
  ">": ">",
  "<": "<",
  "==": "=",
  "!=": "≠",
  has: "持有道具",
  not: "未持有"
};

const EFFECT_LABEL: Record<IStoryEffect["kind"], string> = {
  set: "变量设为",
  add: "变量加减",
  item: "获得道具",
  dropItem: "失去道具"
};

const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function fmtDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function mediaSeconds(node: IStoryNode) {
  return Math.round(((node.media?.durationMs || 0) / 1000) * 100) / 100;
}

/** 一个节点所有的出口（去重，用于画线） */
function nodeTargets(node: IStoryNode): { id: string; kind: string }[] {
  const list: { id: string; kind: string }[] = [];
  if (node.next) list.push({ id: node.next, kind: "next" });
  for (const choice of node.choices || []) if (choice.targetNodeId) list.push({ id: choice.targetNodeId, kind: "choice" });
  if (node.qte?.timeoutNodeId) list.push({ id: node.qte.timeoutNodeId, kind: "timeout" });
  for (const hotspot of node.explore?.hotspots || []) if (hotspot.targetNodeId) list.push({ id: hotspot.targetNodeId, kind: "hotspot" });
  for (const target of node.drag?.targets || []) if (target.targetNodeId) list.push({ id: target.targetNodeId, kind: "drag" });
  const seen = new Set<string>();
  return list.filter((item) => (seen.has(item.id + item.kind) ? false : (seen.add(item.id + item.kind), true)));
}

export function InteractiveView({
  game,
  focusNodeId,
  onBack
}: {
  game: InteractiveGame;
  /** 从分镜编辑台 / 资产库点进某个节点时，直接选中它 */
  focusNodeId?: string;
  onBack: () => void;
}) {
  const [story, setStory] = useState<InteractiveStory | null>(null);
  const [stats, setStats] = useState<InteractiveStats | null>(null);
  const [issues, setIssues] = useState<InteractiveIssue[]>([]);
  const [files, setFiles] = useState<InteractiveMediaFile[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [tab, setTab] = useState<"node" | "vars" | "ending" | "checks">("node");
  const [zoom, setZoom] = useState(0.85);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [playOpen, setPlayOpen] = useState(false);
  const [playStamp, setPlayStamp] = useState(0);
  const [loading, setLoading] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [fileOpen, setFileOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [prodOpen, setProdOpen] = useState(false);
  /** 素材库弹层：角色 / 场景 / 道具 + 提示词 + 出图 */
  const [assetOpen, setAssetOpen] = useState(false);
  /** 短剧项目清单：绑镜头、素材清单都要选项目 */
  const [projects, setProjects] = useState<InteractiveSource[]>([]);
  const editSeq = useRef(0);
  const storyRef = useRef<InteractiveStory | null>(null);
  storyRef.current = story;
  const mediaBaseUrl = `/interactive-media/${game.id}/`;

  const mediaUrlOf = useCallback(
    (rel: string) => (rel ? mediaBaseUrl + rel.split("\\").join("/").split("/").map(encodeURIComponent).join("/") : ""),
    [mediaBaseUrl]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await interactiveGames.get(game.id);
      setStory(res.story);
      setStats(res.stats);
      setIssues(res.issues);
      setFiles(res.files || []);
      setDirty(false);
      const want =
        focusNodeId && res.story.nodes.some((node) => node.id === focusNodeId) ? focusNodeId : "";
      if (want) {
        setTab("node");
        setSelectedId(want);
      } else {
        setSelectedId((prev) => (res.story.nodes.some((n) => n.id === prev) ? prev : res.story.startNodeId));
      }
    } catch (error) {
      toastError(error);
    } finally {
      setLoading(false);
    }
  }, [game.id, focusNodeId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 短剧项目清单（绑镜头用）：只拉一次，进作品时刷新 */
  useEffect(() => {
    void (async () => {
      try {
        const res = await interactiveGames.sources();
        setProjects(res.projects);
      } catch {
        setProjects([]);
      }
    })();
  }, [game.id]);

  /* 自动保存：改完 0.8 秒落盘 */
  useEffect(() => {
    if (!dirty || !story) return;
    const seq = editSeq.current;
    const timer = window.setTimeout(async () => {
      try {
        setSaveState("saving");
        const res = await interactiveGames.save(game.id, { story });
        setStats(res.stats);
        setIssues(res.issues);
        setSaveState("saved");
        if (editSeq.current === seq) setDirty(false);
      } catch (error) {
        setSaveState("error");
        toastError(error);
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [story, dirty, game.id]);

  const patchStory = useCallback((fn: (draft: InteractiveStory) => void) => {
    setStory((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev) as InteractiveStory;
      fn(next);
      return next;
    });
    editSeq.current += 1;
    setDirty(true);
    setSaveState("idle");
  }, []);

  const patchNode = useCallback(
    (id: string, fn: (node: IStoryNode, draft: InteractiveStory) => void) => {
      patchStory((draft) => {
        const node = draft.nodes.find((n) => n.id === id);
        if (node) fn(node, draft);
      });
    },
    [patchStory]
  );

  const flush = useCallback(async () => {
    const current = storyRef.current;
    if (!current) return null;
    try {
      setSaveState("saving");
      const res = await interactiveGames.save(game.id, { story: current });
      setStats(res.stats);
      setIssues(res.issues);
      setDirty(false);
      setSaveState("saved");
      return res.story;
    } catch (error) {
      setSaveState("error");
      toastError(error);
      throw error;
    }
  }, [game.id]);

  /* ---------------- 操作 ---------------- */

  /** 从短剧分镜导入：素材会复制进这件作品自己的媒体库 */
  const importFromProject = async (projectId: string, mode: "replace" | "append", source: string) => {
    setImportOpen(false);
    if (mode === "replace" && story && story.nodes.length > 2 && !window.confirm("会用新的分镜重建整部互动影游（手改的分支会没），确定？")) return;
    try {
      await flush().catch(() => null);
      const res = await interactiveGames.importShots(game.id, { projectId, mode, source });
      setStory(res.story);
      setStats(res.stats);
      setIssues(res.issues);
      setFiles(res.files || []);
      setSelectedId(res.story.startNodeId);
      setDirty(false);
      setSaveState("saved");
      toast(`已导入 ${res.imported} 个分镜节点（素材已复制到作品里）`);
    } catch (error) {
      toastError(error);
    }
  };

  const relayout = async () => {
    try {
      await flush();
      const res = await interactiveGames.layout(game.id);
      setStory(res.story);
      setStats(res.stats);
      toast("已按剧情层级重排");
    } catch (error) {
      toastError(error);
    }
  };

  const syncMedia = async (source: string) => {
    setSyncOpen(false);
    try {
      const res = await interactiveGames.syncMedia(game.id, source);
      setStory(res.story);
      setStats(res.stats);
      setFiles(res.files || []);
      toast(res.changed ? `已同步 ${res.changed} 个节点的片源` : "片源都是最新的");
    } catch (error) {
      toastError(error);
    }
  };

  const playtest = async () => {
    try {
      await flush();
      setPlayStamp(Date.now());
      setPlayOpen(true);
    } catch (error) {
      /* flush 已经提示过 */
    }
  };

  const exportPack = async () => {
    try {
      const saved = await flush();
      const errors = issues.filter((i) => i.level === "error").length;
      if (errors && !window.confirm(`还有 ${errors} 个错误没修，导出后可能卡分支。仍然导出？`)) return;
      const anchor = document.createElement("a");
      anchor.href = interactiveGames.exportUrl(game.id);
      anchor.download = "";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      toast(saved ? "正在打包离线网页包…" : "正在打包…");
    } catch (error) {
      /* 已提示 */
    }
  };

  const addNode = (kind: InteractiveNodeKind = "scene") => {
    if (!story) return;
    const id = uid("n");
    const code = String(story.nodes.length + 1).padStart(2, "0");
    const anchor = story.nodes.find((n) => n.id === selectedId) || story.nodes[0];
    const baseX = (anchor?.position.x || 80) + 320;
    const baseY = anchor?.position.y || 80;
    patchStory((draft) => {
      const node: IStoryNode = {
        id,
        code,
        title: kind === "ending" ? "结局 · 未命名" : `新节点 ${code}`,
        kind,
        dialogue: "",
        speaker: "",
        media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 8000, shotId: "", chapterId: "", source: "" },
        next: "",
        choices: [],
        events: [],
        position: { x: baseX, y: baseY + 20 },
        ...(kind === "qte" ? { qte: { timeLimitMs: 6000, timeoutNodeId: "" } } : {}),
        ...(kind === "explore" ? { explore: { walk: true, hotspots: [] } } : {}),
        ...(kind === "drag" ? { drag: { items: [], targets: [] } } : {}),
        ...(kind === "ending" ? { ending: { kind: "good" as EndingKind, title: "结局 · 未命名", text: "" } } : {})
      };
      draft.nodes.push(node);
      // 顺手把当前节点接上，省一次拖线
      if (anchor && anchor.kind !== "ending" && !anchor.next && !anchor.choices.length) {
        const target = draft.nodes.find((n) => n.id === anchor.id);
        if (target) target.next = id;
      }
    });
    setSelectedId(id);
    setTab("node");
  };

  /** 在同一关后面再加一镜：code 走 01 / 01.2 / 01.3，标题统一标「第 i/N 镜」 */
  const addShot = () => {
    if (!story) return;
    const anchorNode = story.nodes.find((n) => n.id === selectedId) || story.nodes[0];
    if (!anchorNode) return;
    const baseCode = String(anchorNode.code || "01").split(".")[0];
    const mates = story.nodes
      .filter((n) => !String(n.code || "").includes("-") && String(n.code || "").split(".")[0] === baseCode && n.kind !== "ending")
      .sort((a, b) => String(a.code).localeCompare(String(b.code)));
    const last = mates[mates.length - 1] || anchorNode;
    const baseTitle = String(mates[0]?.title || anchorNode.title || "新关卡").replace(/\s*·\s*第\s*\d+\s*\/\s*\d+\s*镜$/, "");
    const id = uid("n");
    const code = `${baseCode}.${mates.length + 1}`;
    const canChain = !last.choices.length && last.kind !== "ending";
    const after = canChain ? last.next : "";
    patchStory((draft) => {
      const node: IStoryNode = {
        id,
        code,
        title: baseTitle,
        kind: "scene",
        dialogue: "",
        speaker: "",
        media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 6000, shotId: "", chapterId: "", source: "" },
        next: after,
        choices: [],
        events: [],
        position: { x: (last.position.x || 80) + 340, y: last.position.y || 80 }
      };
      draft.nodes.push(node);
      if (canChain) {
        const tail = draft.nodes.find((n) => n.id === last.id);
        if (tail) tail.next = id;
      }
      // 同关统一重新标镜号
      const total = mates.length + 1;
      const sameLevel = draft.nodes
        .filter((n) => !String(n.code || "").includes("-") && String(n.code || "").split(".")[0] === baseCode && n.kind !== "ending")
        .sort((a, b) => String(a.code).localeCompare(String(b.code)));
      sameLevel.forEach((n, index) => {
        n.title = total > 1 ? `${baseTitle} · 第 ${index + 1}/${total} 镜` : baseTitle;
      });
    });
    setSelectedId(id);
    setTab("node");
    toast(canChain ? `加了第 ${mates.length + 1} 镜，已接在上一镜后面` : `加了第 ${mates.length + 1} 镜；这一关最后一镜带着抉择，新镜要自己连线`);
  };

  const deleteNode = (id: string) => {
    if (!story) return;
    if (!window.confirm("删掉这个节点？指向它的连线会一并清空。")) return;
    patchStory((draft) => {
      draft.nodes = draft.nodes.filter((n) => n.id !== id);
      for (const node of draft.nodes) {
        if (node.next === id) node.next = "";
        node.choices = node.choices.filter((c) => c.targetNodeId !== id);
        if (node.qte?.timeoutNodeId === id) node.qte.timeoutNodeId = "";
        if (node.explore) node.explore.hotspots = node.explore.hotspots.filter((h) => h.targetNodeId !== id);
        if (node.drag) node.drag.targets = node.drag.targets.filter((t) => t.targetNodeId !== id && t.failNodeId !== id);
      }
      if (draft.startNodeId === id) draft.startNodeId = draft.nodes[0]?.id || "";
    });
    setSelectedId(story.startNodeId === id ? "" : selectedId);
  };

  const selected = story?.nodes.find((n) => n.id === selectedId) || null;
  const errorCount = issues.filter((i) => i.level === "error").length;
  const warnCount = issues.length - errorCount;

  /* ---------------- 画布 ---------------- */

  const world = useMemo(() => {
    if (!story) return { width: 1200, height: 700 };
    const maxX = Math.max(600, ...story.nodes.map((n) => n.position.x + 300));
    const maxY = Math.max(400, ...story.nodes.map((n) => n.position.y + 200));
    return { width: maxX, height: maxY };
  }, [story]);

  const canvasRef = useRef<HTMLDivElement | null>(null);

  /** 把所有节点缩放到一屏里（首次载入、点「适应」都走它） */
  const fitView = useCallback(() => {
    const canvas = canvasRef.current;
    const nodes = storyRef.current?.nodes || [];
    if (!canvas || !nodes.length) return false;
    const minX = Math.min(...nodes.map((n) => n.position.x));
    const minY = Math.min(...nodes.map((n) => n.position.y));
    const maxX = Math.max(...nodes.map((n) => n.position.x + 264));
    const maxY = Math.max(...nodes.map((n) => n.position.y + 120));
    const availW = Math.max(200, canvas.clientWidth - 40);
    const availH = Math.max(160, canvas.clientHeight - 40);
    // 低于 45% 卡片就只剩色块了，宁可让用户横向滚
    const next = Math.min(1, Math.max(0.45, Math.min(availW / Math.max(1, maxX - minX), availH / Math.max(1, maxY - minY))));
    const rounded = Math.round(next * 100) / 100;
    setZoom(rounded);
    window.requestAnimationFrame(() => {
      canvas.scrollLeft = Math.max(0, (minX - 16) * rounded);
      canvas.scrollTop = Math.max(0, (minY - 16) * rounded);
    });
    return true;
  }, []);

  const fitSeq = useRef("");
  useEffect(() => {
    if (!story || !story.nodes.length) return;
    const key = `${story.id}:${story.nodes.length}`;
    if (fitSeq.current === key) return;
    const timer = window.setTimeout(() => {
      if (fitView()) fitSeq.current = key;
    }, 90);
    return () => window.clearTimeout(timer);
  }, [story, fitView]);

  const dragRef = useRef<{ id: string; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const onNodePointerDown = (event: React.PointerEvent, node: IStoryNode) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelectedId(node.id);
    setTab("node");
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragRef.current = { id: node.id, startX: event.clientX, startY: event.clientY, originX: node.position.x, originY: node.position.y, moved: false };
  };

  const onNodePointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / zoom;
    const dy = (event.clientY - drag.startY) / zoom;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.moved = true;
    patchNode(drag.id, (node) => {
      node.position = { x: Math.max(0, Math.round(drag.originX + dx)), y: Math.max(0, Math.round(drag.originY + dy)) };
    });
  };

  const endNodeDrag = () => {
    dragRef.current = null;
  };

  const onCanvasPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0 && event.button !== 1) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    panRef.current = { x: event.clientX, y: event.clientY, left: canvas.scrollLeft, top: canvas.scrollTop };
  };
  const onCanvasPointerMove = (event: React.PointerEvent) => {
    const pan = panRef.current;
    const canvas = canvasRef.current;
    if (!pan || !canvas) return;
    canvas.scrollLeft = pan.left - (event.clientX - pan.x);
    canvas.scrollTop = pan.top - (event.clientY - pan.y);
  };
  const endPan = () => {
    panRef.current = null;
  };

  if (loading && !story) {
    return (
      <div className="iview iview-loading">
        <Loader2 size={18} className="iv-spin" /> 正在读取互动工程…
      </div>
    );
  }
  if (!story) {
    return (
      <div className="iview iview-loading">
        <AlertTriangle size={18} /> 读不到互动工程
        <button className="btn sm" onClick={() => void load()}>
          重试
        </button>
      </div>
    );
  }

  // 作品自己的素材库：导入分镜时复制进来的片子都在这
  const mediaOptions = files.map((file) => ({
    rel: file.rel,
    label: `${file.rel} · ${(file.size / 1024 / 1024).toFixed(1)}MB`,
    isVideo: /\.(mp4|webm|mov|m4v)$/i.test(file.rel),
    isImage: /\.(png|jpe?g|webp|gif)$/i.test(file.rel)
  }));

  return (
    <div className="iview">
      <div className="iv-bar">
        <div className="iv-bar-left">
          <button className="btn ghost sm" onClick={onBack} title="回到互动影游作品列表">
            ‹ 作品
          </button>
          <span className="iv-bar-sub">{story.title}</span>
          <span className={`iv-save iv-save-${saveState}`}>
            {saveState === "saving" ? <Loader2 size={12} className="iv-spin" /> : saveState === "error" ? <AlertTriangle size={12} /> : <Save size={12} />}
            {saveState === "saving" ? "保存中" : saveState === "error" ? "保存失败" : dirty ? "未保存" : "已保存"}
          </span>
        </div>
        <div className="iv-bar-mid">
          {stats && (
            <>
              <span className="iv-chip">{stats.nodes} 节点</span>
              <span className="iv-chip">{stats.choices} 选项</span>
              <span className="iv-chip">{stats.endings} 结局</span>
              <span className="iv-chip">{stats.maxDepth} 层</span>
              <span className="iv-chip">{fmtDuration(stats.seconds)}</span>
              <span className={`iv-chip ${errorCount ? "bad" : "good"}`}>
                {errorCount ? `${errorCount} 错误` : "无错误"}
                {warnCount ? ` · ${warnCount} 提醒` : ""}
              </span>
            </>
          )}
        </div>
        <div className="iv-bar-right">
          <button className="btn sm" onClick={() => setImportOpen(true)} title="把某个短剧项目的分镜导进来（片源会复制到本作品）">
            <GitBranch size={14} /> 导入分镜
          </button>
          <div className="iv-menu-wrap">
            <button className="btn sm" onClick={() => setSyncOpen((v) => !v)} title="镜头重新出片后，把节点的片源换到最新版">
              <RefreshCw size={14} /> 同步片源
            </button>
            {syncOpen && (
              <div className="iv-menu" onMouseLeave={() => setSyncOpen(false)}>
                <button onClick={() => void syncMedia("auto")}>优先成片</button>
                <button onClick={() => void syncMedia("preview")}>只用预览</button>
                <button onClick={() => void syncMedia("final")}>只用成片</button>
              </div>
            )}
          </div>
          <button className="btn sm" onClick={() => setAssetOpen(true)} title="作品素材库：角色 / 场景 / 道具的图和提示词，一条条出图">
            <Images size={14} /> 素材库
          </button>
          <button className="btn sm" onClick={() => setProdOpen(true)} title="按节点看：绑了哪条短剧镜头、图 / 片齐不齐，缺什么从短剧那边取">
            <ClipboardList size={14} /> 素材清单
          </button>
          <button className="btn sm" onClick={() => void relayout()} title="按剧情层级重新排布节点">
            <LayoutGrid size={14} /> 自动排版
          </button>
          <button className={`btn sm${errorCount ? " bad" : ""}`} onClick={() => setTab("checks")}>
            校验 {errorCount ? `· ${errorCount}` : ""}
          </button>
          <button className="btn sm" onClick={() => void exportPack()} title="导出可离线双击游玩的网页包">
            <Download size={14} /> 导出离线包
          </button>
          <button className="btn primary sm" onClick={() => void playtest()}>
            <Play size={14} /> 试玩
          </button>
        </div>
      </div>

      <div className="iv-body">
        <div className="iv-canvas-wrap">
          <div className="iv-canvas-tools">
            <button className="btn sm" onClick={() => addNode("scene")} title="在当前节点右侧加一个剧情节点">
              <Plus size={14} /> 节点
            </button>
            <button className="btn ghost sm" onClick={() => addNode("qte")}>QTE</button>
            <button className="btn ghost sm" onClick={() => addNode("explore")}>探索</button>
            <button className="btn ghost sm" onClick={() => addNode("drag")}>解谜</button>
            <button className="btn ghost sm" onClick={() => addNode("ending")}>结局</button>
            <button className="btn ghost sm" onClick={addShot} title="在当前这一关后面再加一镜（同一关的第二个场景）">加一镜</button>
            <span className="iv-zoom">
              <button className="btn ghost sm" onClick={() => setZoom((z) => Math.max(0.35, Math.round((z - 0.1) * 100) / 100))}>−</button>
              <span className="mono">{Math.round(zoom * 100)}%</span>
              <button className="btn ghost sm" onClick={() => setZoom((z) => Math.min(1.4, Math.round((z + 0.1) * 100) / 100))}>+</button>
              <button className="btn ghost sm" onClick={fitView} title="缩放到能看到全部节点">适应</button>
            </span>
          </div>

          <div
            className="iv-canvas"
            ref={canvasRef}
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={endPan}
            onPointerLeave={endPan}
          >
            <div className="iv-world" style={{ width: world.width, height: world.height, transform: `scale(${zoom})` }}>
              <svg className="iv-edges" width={world.width} height={world.height}>
                {story.nodes.flatMap((node) =>
                  nodeTargets(node).map((target, index) => {
                    const to = story.nodes.find((n) => n.id === target.id);
                    if (!to) return null;
                    const x1 = node.position.x + 264;
                    const y1 = node.position.y + 44;
                    const x2 = to.position.x;
                    const y2 = to.position.y + 44;
                    const mid = Math.max(40, Math.abs(x2 - x1) / 2);
                    const d = `M ${x1} ${y1} C ${x1 + mid} ${y1}, ${x2 - mid} ${y2}, ${x2} ${y2}`;
                    const active = selectedId === node.id || selectedId === target.id;
                    return (
                      <path
                        key={`${node.id}-${target.id}-${target.kind}-${index}`}
                        d={d}
                        className={`iv-edge iv-edge-${target.kind}${active ? " on" : ""}`}
                      />
                    );
                  })
                )}
              </svg>
              {story.nodes.map((node) => {
                const isStart = node.id === story.startNodeId;
                const targets = nodeTargets(node);
                return (
                  <div
                    key={node.id}
                    className={`iv-node iv-node-${node.kind}${selectedId === node.id ? " on" : ""}${isStart ? " start" : ""}`}
                    style={{ left: node.position.x, top: node.position.y }}
                    onPointerDown={(event) => onNodePointerDown(event, node)}
                    onPointerMove={onNodePointerMove}
                    onPointerUp={endNodeDrag}
                    onPointerCancel={endNodeDrag}
                    onDoubleClick={() => {
                      setSelectedId(node.id);
                      setTab("node");
                    }}
                  >
                    <div className="iv-node-head">
                      <span className="iv-node-code">{node.code}</span>
                      <span className="iv-node-kind">{KIND_LABEL[node.kind]}</span>
                      {isStart && <span className="iv-node-start">起点</span>}
                    </div>
                    <div className="iv-node-title">{node.title || "未命名"}</div>
                    <div className="iv-node-meta">
                      {node.media?.rel ? <span className="iv-node-media on">有片源</span> : <span className="iv-node-media">空画面</span>}
                      {node.dialogue ? <span className="iv-node-line">有台词</span> : null}
                      {node.choices.length ? <span className="iv-node-branch">{node.choices.length} 选项</span> : targets.length ? <span className="iv-node-branch">{targets.length} 出口</span> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <aside className="iv-side">
          <div className="iv-tabs">
            <button className={tab === "node" ? "on" : ""} onClick={() => setTab("node")}>节点</button>
            <button className={tab === "vars" ? "on" : ""} onClick={() => setTab("vars")}>
              变量 / 道具{story.variables.length + story.items.length ? ` · ${story.variables.length + story.items.length}` : ""}
            </button>
            <button className={tab === "ending" ? "on" : ""} onClick={() => setTab("ending")}>结局</button>
            <button className={tab === "checks" ? "on" : ""} onClick={() => setTab("checks")}>
              校验{issues.length ? ` · ${issues.length}` : ""}
            </button>
          </div>

          <div className="iv-side-body">
            {tab === "node" && (
              selected ? (
                <NodeInspector
                  node={selected}
                  story={story}
                  gid={game.id}
                  projects={projects}
                  mediaUrlOf={mediaUrlOf}
                  mediaOptions={mediaOptions}
                  patchNode={patchNode}
                  patchStory={patchStory}
                  onDelete={() => deleteNode(selected.id)}
                  onSelect={setSelectedId}
                  onGenerated={(payload) => {
                    if (payload.story) setStory(payload.story);
                    if (payload.stats) setStats(payload.stats);
                    if (payload.issues) setIssues(payload.issues);
                    if (payload.files) setFiles(payload.files);
                    setDirty(false);
                  }}
                />
              ) : (
                <StoryInspector story={story} patchStory={patchStory} />
              )
            )}
            {tab === "vars" && <VarsPanel story={story} patchStory={patchStory} />}
            {tab === "ending" && <EndingsPanel story={story} onSelect={(id) => { setSelectedId(id); setTab("node"); }} onAdd={() => addNode("ending")} />}
            {tab === "checks" && (
              <IssuesPanel
                issues={issues}
                errorCount={errorCount}
                warnCount={warnCount}
                onSelect={(id) => {
                  if (!id) return;
                  setSelectedId(id);
                  setTab("node");
                }}
                onRecheck={() => void flush()}
              />
            )}
          </div>
        </aside>
      </div>

      {playOpen && (
        <div className="iv-play">
          <div className="iv-play-bar">
            <span>试玩 · {story.title}</span>
            <div className="iv-play-actions">
              <button className="btn ghost sm" onClick={() => setPlayStamp(Date.now())}>
                <RefreshCw size={13} /> 重载
              </button>
              <button className="btn sm" onClick={() => setPlayOpen(false)}>
                <X size={14} /> 关闭
              </button>
            </div>
          </div>
          <iframe key={playStamp} title="互动影游试玩" src={interactiveGames.playUrl(game.id, playStamp)} />
        </div>
      )}

      {assetOpen && (
        <div className="gal-mask" onPointerDown={() => setAssetOpen(false)}>
          <div className="gal-modal" style={{ width: "min(1120px, 96vw)", maxHeight: "90vh" }} onPointerDown={(event) => event.stopPropagation()}>
            <div className="gal-modal-head">
              <span>素材库 · 角色 / 场景 / 道具（出图直接落进作品）</span>
              <button className="btn ghost sm" onClick={() => setAssetOpen(false)}>
                <X size={13} /> 关闭
              </button>
            </div>
            <div className="gal-modal-body">
              <GameAssetShelf
                gid={game.id}
                aspect={story.aspect}
                onFilesChanged={(next) => setFiles(next)}
                onUseAsRef={(rel) => {
                  const target = story.nodes.find((node) => node.id === selectedId);
                  if (!target) {
                    toastError("先在画布上选一个节点，再把图塞进它的参考图");
                    return;
                  }
                  if ((target.promptRefs || []).includes(rel)) {
                    toast("这张图已经在参考图里了");
                    return;
                  }
                  if ((target.promptRefs || []).length >= 8) {
                    toastError("参考图最多 8 张，先摘掉一张");
                    return;
                  }
                  patchNode(target.id, (node) => {
                    node.promptRefs = [...(node.promptRefs || []), rel];
                  });
                  toast(`已加进「${target.code}」的参考图清单`);
                }}
                onPickPrompt={(prompt) => {
                  const target = story.nodes.find((node) => node.id === selectedId);
                  if (!target) {
                    toastError("先在画布上选一个节点");
                    return;
                  }
                  patchNode(target.id, (node) => {
                    node.prompt = prompt;
                  });
                  toast(`已填进「${target.code}」的分镜提示词`);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {prodOpen && (
        <ProductionPanel
          gid={game.id}
          projects={projects}
          onClose={() => setProdOpen(false)}
          onJump={(nodeId) => {
            setSelectedId(nodeId);
            setTab("node");
            setProdOpen(false);
          }}
          onUpdated={(payload) => {
            if (payload.story) setStory(payload.story);
            if (payload.stats) setStats(payload.stats);
            if (payload.issues) setIssues(payload.issues);
            if (payload.files) setFiles(payload.files);
            setDirty(false);
          }}
        />
      )}

      {importOpen && (
        <ImportDialog
          onClose={() => setImportOpen(false)}
          onConfirm={importFromProject}
          onFileMode={() => {
            setImportOpen(false);
            setFileOpen(true);
          }}
        />
      )}

      {fileOpen && (
        <FileIngestDialog
          game={game}
          onClose={() => setFileOpen(false)}
          onDone={(payload) => {
            setFileOpen(false);
            setStory(payload.story);
            setStats(payload.stats);
            setIssues(payload.issues);
            setFiles(payload.files || []);
            setSelectedId(payload.story.startNodeId);
            setDirty(false);
            setSaveState("saved");
          }}
        />
      )}
    </div>
  );
}

/* ---------------- 素材清单：每个节点还缺什么 ---------------- */

function ProductionPanel({
  gid,
  projects,
  onClose,
  onJump,
  onUpdated
}: {
  gid: string;
  projects: InteractiveSource[];
  onClose: () => void;
  onJump: (nodeId: string) => void;
  onUpdated: (payload: Partial<InteractiveGamePayload>) => void;
}) {
  const [rows, setRows] = useState<IProductionRow[]>([]);
  const [totals, setTotals] = useState<{ nodes: number; linked: number; image: number; video: number; prompt: number } | null>(null);
  const [projectId, setProjectId] = useState(projects.find((p) => p.shots > 0)?.id || projects[0]?.id || "");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await interactiveGames.production(gid);
      setRows(res.rows);
      setTotals(res.totals);
    } catch (error) {
      toastError(error);
    }
  }, [gid]);

  useEffect(() => {
    void load();
  }, [load]);

  const autoLink = async () => {
    if (!projectId) {
      toastError("先选一个短剧项目");
      return;
    }
    setBusy("auto");
    setMsg("");
    try {
      const res = await interactiveGames.linkAuto(gid, { projectId, overwrite: false });
      onUpdated(res);
      await load();
      setMsg(`按主干顺序绑了 ${res.linked} 关（互动 ${res.nodes} 关 / 短剧 ${res.shots} 镜）`);
      toast(`绑上 ${res.linked} 关`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const pullAll = async (what: "image" | "video") => {
    setBusy(what);
    setMsg("");
    try {
      const res = await interactiveGames.pullMedia(gid, { what, overwrite: true });
      onUpdated(res);
      await load();
      const missing = res.missing.length ? `，${res.missing.length} 关短剧那边还没出${what === "image" ? "图" : "片"}` : "";
      setMsg(`取到 ${res.pulled.length} 关的${what === "image" ? "图" : "片"}${missing}`);
      toast(`取到 ${res.pulled.length} 关`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const pullOne = async (nodeId: string, what: "image" | "video") => {
    setBusy(`${nodeId}:${what}`);
    try {
      const res = await interactiveGames.pullMedia(gid, { what, nodeId, overwrite: true });
      onUpdated(res);
      await load();
      const got = res.pulled[0]?.got.join("、");
      toast(got ? `已取${got}` : res.missing[0]?.why || "没有可用素材");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="iv-modal-mask" onPointerDown={onClose}>
      <div className="iv-modal iv-prod" onPointerDown={(event) => event.stopPropagation()}>
        <div className="iv-modal-head">
          <span>素材清单 · 每关还缺什么</span>
          <button className="btn ghost sm" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        <div className="iv-modal-body">
          <div className="iv-hintbox">
            流程和短剧一样：短剧那边先把素材图、分镜图、片全部出完 → 这里把镜头绑到互动节点上 → 取图 / 取片 → 加玩法。互动这边不再重复生产画面。
          </div>
          {totals && (
            <div className="iv-prod-totals">
              <div><b>{totals.nodes}</b><span>互动关</span></div>
              <div><b>{totals.linked}</b><span>已绑镜头</span></div>
              <div><b>{totals.image}</b><span>有图</span></div>
              <div><b>{totals.video}</b><span>有片</span></div>
              <div><b>{totals.prompt}</b><span>有提示词</span></div>
            </div>
          )}
          <div className="iv-prod-tools">
            <select className="iv-gen-pick" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">选短剧项目</option>
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}（{item.shots} 镜）
                </option>
              ))}
            </select>
            <button className="btn sm" disabled={Boolean(busy)} onClick={() => void autoLink()} title="从起点顺着剧情主干，依次对到短剧镜头（已绑的不动）">
              <Link2 size={13} /> {busy === "auto" ? "绑定中…" : "按顺序自动绑"}
            </button>
            <button className="btn ghost sm" disabled={Boolean(busy)} onClick={() => void pullAll("image")}>
              <ImageIcon size={13} /> {busy === "image" ? "取图中…" : "全部取图"}
            </button>
            <button className="btn ghost sm" disabled={Boolean(busy)} onClick={() => void pullAll("video")}>
              <Film size={13} /> {busy === "video" ? "取片中…" : "全部取片"}
            </button>
          </div>
          {msg ? <div className="iv-hintbox">{msg}</div> : null}
          <div className="iv-prod-list">
            <div className="iv-prod-row head">
              <span>关</span>
              <span>镜头</span>
              <span>图</span>
              <span>片</span>
              <span>提示词</span>
              <span>取</span>
            </div>
            {rows.map((row) => (
              <div className="iv-prod-row" key={row.nodeId}>
                <button className="iv-prod-name" onClick={() => onJump(row.nodeId)} title="跳到这一关">
                  {row.code} {row.title}
                </button>
                <span className={row.linked ? "iv-prod-shot" : "iv-prod-shot bad"}>{row.linked ? row.shotLabel || "已绑" : "未绑"}</span>
                <span className={row.hasImage ? "ok" : "no"}>{row.hasImage ? "✓" : "—"}</span>
                <span className={row.hasVideo ? "ok" : "no"}>{row.hasVideo ? "✓" : "—"}</span>
                <span className={row.hasPrompt ? "ok" : "no"}>{row.hasPrompt ? "✓" : "—"}</span>
                <span className="iv-prod-act">
                  <button
                    className="btn ghost sm"
                    disabled={!row.linked || Boolean(busy)}
                    onClick={() => void pullOne(row.nodeId, "image")}
                    title="取这一关的分镜图"
                  >
                    {busy === `${row.nodeId}:image` ? "…" : "图"}
                  </button>
                  <button
                    className="btn ghost sm"
                    disabled={!row.linked || Boolean(busy)}
                    onClick={() => void pullOne(row.nodeId, "video")}
                    title="取这一关的成片"
                  >
                    {busy === `${row.nodeId}:video` ? "…" : "片"}
                  </button>
                </span>
              </div>
            ))}
            {!rows.length && <div className="iv-hintbox">这件作品还没有可排的剧情节点。</div>}
          </div>
        </div>
        <div className="iv-modal-foot">
          <button className="btn ghost sm" onClick={() => void load()} style={{ marginRight: "auto" }}>
            <RefreshCw size={13} /> 刷新
          </button>
          <button className="btn primary sm" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 导入分镜 ---------------- */

function ImportDialog({
  onClose,
  onConfirm,
  onFileMode
}: {
  onClose: () => void;
  onConfirm: (projectId: string, mode: "replace" | "append", source: string) => void;
  onFileMode: () => void;
}) {
  const [sources, setSources] = useState<InteractiveSource[] | null>(null);
  const [projectId, setProjectId] = useState("");
  const [mode, setMode] = useState<"replace" | "append">("replace");
  const [source, setSource] = useState("auto");

  useEffect(() => {
    void (async () => {
      try {
        const res = await interactiveGames.sources();
        setSources(res.projects);
        const first = res.projects.find((p) => p.shots > 0) || res.projects[0];
        if (first) setProjectId(first.id);
      } catch (error) {
        toastError(error);
        setSources([]);
      }
    })();
  }, []);

  const picked = sources?.find((p) => p.id === projectId);

  return (
    <div className="iv-modal-mask" onPointerDown={onClose}>
      <div className="iv-modal" onPointerDown={(event) => event.stopPropagation()}>
        <div className="iv-modal-head">
          <span>从短剧分镜导入</span>
          <button className="btn ghost sm" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        <div className="iv-modal-body">
          <div className="iv-hintbox">
            片源会<strong>复制</strong>进这件作品自己的媒体库，导入之后就不再依赖那个短剧项目——项目删了、出片覆盖了，互动影游照旧能玩。
          </div>
          <label className="ivf">
            <span>素材来源项目</span>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {(sources || []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}（{p.chapters} 章 · {p.shots} 镜）
                </option>
              ))}
              {sources && !sources.length && <option value="">没有可导入的项目</option>}
            </select>
          </label>
          <label className="ivf">
            <span>导入口径</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as "replace" | "append")}>
              <option value="replace">重建整部（按分镜重排剧情）</option>
              <option value="append">接在后面（保留现有分支）</option>
            </select>
          </label>
          <label className="ivf">
            <span>用哪一版片子</span>
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="auto">自动（成片优先，没有就用预览）</option>
              <option value="preview">只用预览</option>
              <option value="final">只用成片</option>
              <option value="upscale">只用超分</option>
            </select>
          </label>
          {picked && (
            <div className="iv-hintbox">
              将导入 {picked.shots} 个镜头，按「{picked.aspect}」画幅排布剧情骨架。
            </div>
          )}
        </div>
        <div className="iv-modal-foot">
          <button className="btn ghost sm" onClick={onFileMode} style={{ marginRight: "auto" }}>
            <FileText size={13} /> 没有分镜？上传剧本 / 分镜表
          </button>
          <button className="btn ghost sm" onClick={onClose}>
            取消
          </button>
          <button className="btn primary sm" disabled={!projectId} onClick={() => onConfirm(projectId, mode, source)}>
            开始导入
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 工程信息（没选节点时） ---------------- */

function StoryInspector({ story, patchStory }: { story: InteractiveStory; patchStory: (fn: (draft: InteractiveStory) => void) => void }) {
  return (
    <div className="iv-form">
      <div className="iv-hintbox">点画布上的节点来改它的内容；这里是整份互动工程的信息。</div>
      <label className="ivf">
        <span>作品名</span>
        <input value={story.title} onChange={(e) => patchStory((d) => { d.title = e.target.value; })} />
      </label>
      <label className="ivf">
        <span>一句话简介</span>
        <textarea rows={3} value={story.intro} onChange={(e) => patchStory((d) => { d.intro = e.target.value; })} />
      </label>
      <label className="ivf">
        <span>画幅</span>
        <select value={story.aspect} onChange={(e) => patchStory((d) => { d.aspect = e.target.value as Aspect; })}>
          {["16:9", "9:16", "1:1", "4:3"].map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
      </label>
      <label className="ivf">
        <span>封面（项目内相对路径）</span>
        <input value={story.cover} placeholder="例如 shots/shot_xxx/preview-xxx.mp4" onChange={(e) => patchStory((d) => { d.cover = e.target.value; })} />
      </label>
      <label className="ivf">
        <span>起始节点</span>
        <select value={story.startNodeId} onChange={(e) => patchStory((d) => { d.startNodeId = e.target.value; })}>
          {story.nodes.map((node) => (
            <option key={node.id} value={node.id}>{node.code} {node.title}</option>
          ))}
        </select>
      </label>
      <div className="iv-stats">
        <div><b>{story.nodes.length}</b><span>节点</span></div>
        <div><b>{story.nodes.filter((n) => n.kind === "ending").length}</b><span>结局</span></div>
        <div><b>{story.variables.length}</b><span>变量</span></div>
        <div><b>{story.items.length}</b><span>道具</span></div>
      </div>
    </div>
  );
}

/* ---------------- 绑短剧镜头：图 / 片在短剧那边做完，这边只负责绑 + 取 ---------------- */

function ShotLinkBlock({
  node,
  gid,
  projects,
  onUpdated
}: {
  node: IStoryNode;
  gid: string;
  projects: InteractiveSource[];
  onUpdated: (payload: Partial<InteractiveGamePayload>) => void;
}) {
  const [projectId, setProjectId] = useState(node.link?.projectId || "");
  const [chapters, setChapters] = useState<IShotOptionChapter[]>([]);
  const [shotId, setShotId] = useState(node.link?.shotId || "");
  const [busy, setBusy] = useState<"" | "load" | "link" | "image" | "video">("");
  const [msg, setMsg] = useState("");

  // 没绑过就先选中素材最多的那个短剧项目，省一步
  useEffect(() => {
    if (node.link?.projectId) {
      setProjectId(node.link.projectId);
      return;
    }
    if (!projects.length) return;
    setProjectId((prev) => prev || (projects.find((p) => p.shots > 0) || projects[0]).id);
  }, [node.link?.projectId, projects]);

  useEffect(() => {
    if (!projectId) {
      setChapters([]);
      return;
    }
    let alive = true;
    setBusy("load");
    void (async () => {
      try {
        const res = await interactiveGames.shotOptions(gid, projectId);
        if (!alive) return;
        setChapters(res.chapters);
      } catch (error) {
        if (alive) toastError(error);
      } finally {
        if (alive) setBusy("");
      }
    })();
    return () => {
      alive = false;
    };
  }, [gid, projectId]);

  useEffect(() => {
    setShotId(node.link?.shotId || "");
  }, [node.id, node.link?.shotId]);

  const link = async (nextShotId: string) => {
    setBusy("link");
    setMsg("");
    try {
      const res = await interactiveGames.linkNode(gid, node.id, { projectId, shotId: nextShotId });
      onUpdated(res);
      setMsg(nextShotId ? "已绑上这条镜头" : "已解绑");
      toast(nextShotId ? "已绑上这条镜头" : "已解绑");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const pull = async (what: "image" | "video") => {
    setBusy(what);
    setMsg("");
    try {
      const res = await interactiveGames.pullMedia(gid, { what, nodeId: node.id, overwrite: true });
      onUpdated(res);
      const got = res.pulled[0]?.got.join("、") || "";
      const miss = res.missing[0]?.why || "";
      setMsg(got ? `取到了${got}` : miss || "短剧那边这条镜头还没有可用素材");
      toast(got ? `已取${got}` : miss || "这条镜头还没有可用素材");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const bound = node.link?.shotId ? node.link : null;

  return (
    <>
      <div className="iv-sec">镜头来源（短剧那边做完，这里绑）</div>
      <div className="iv-gen">
        <div className="iv-gen-bar">
          <span className={bound ? "iv-gen-tag" : "iv-gen-tag bad"}>{bound ? `已绑 ${bound.label}` : "还没绑短剧镜头"}</span>
          <span className="iv-gen-gap" />
          {bound ? (
            <button className="btn ghost sm" disabled={Boolean(busy)} onClick={() => void link("")} title="只解绑，不动已经取进来的素材">
              <Unlink size={13} /> 解绑
            </button>
          ) : null}
        </div>
        {bound ? <div className="iv-gen-hint">{bound.projectTitle || bound.projectId}</div> : null}
        <div className="iv-gen-row">
          <span className="iv-gen-lab">项目</span>
          <select
            className="iv-gen-pick"
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              setShotId("");
            }}
          >
            <option value="">选一个短剧项目</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}（{item.chapters} 章 · {item.shots} 镜）
              </option>
            ))}
          </select>
        </div>
        <div className="iv-gen-row">
          <span className="iv-gen-lab">镜头</span>
          <select className="iv-gen-pick" value={shotId} onChange={(e) => setShotId(e.target.value)} disabled={!chapters.length}>
            <option value="">{busy === "load" ? "读取镜头…" : chapters.length ? "选一条镜头" : "这个项目还没镜头"}</option>
            {chapters.map((chapter) => (
              <optgroup key={chapter.id} label={chapter.title}>
                {chapter.shots.map((shot) => (
                  <option key={shot.shotId} value={shot.shotId}>
                    {shot.code} {shot.title}
                    {shot.hasFinal ? " · 成片" : shot.hasPreview ? " · 预览" : shot.hasUpscale ? " · 超分" : shot.hasFirstImage ? " · 首帧图" : " · 空"}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="iv-gen-row">
          <span className="iv-gen-lab">取素材</span>
          <button className="btn sm" disabled={!shotId || Boolean(busy)} onClick={() => void link(shotId)}>
            <Link2 size={13} /> {bound && bound.shotId === shotId ? "重新绑这条" : "绑这条镜头"}
          </button>
          <button className="btn ghost sm" disabled={!bound || Boolean(busy)} onClick={() => void pull("image")} title="有片就抽这一镜的第一帧，没片就用首帧资产图，落成本节点的画面">
            <ImageIcon size={13} /> {busy === "image" ? "取图中…" : "取分镜图"}
          </button>
          <button className="btn ghost sm" disabled={!bound || Boolean(busy)} onClick={() => void pull("video")} title="把这一镜的成片拷进本作品，直接当这一关的片源">
            <Film size={13} /> {busy === "video" ? "取片中…" : "取成片"}
          </button>
        </div>
        <div className="iv-gen-hint">
          {msg || "短剧那边把素材图、分镜图、片都出完，这边只绑镜头 + 加玩法，不用重复生产。"}
        </div>
      </div>
    </>
  );
}

/* ---------------- 从分镜台选一镜的画面 ---------------- */

/**
 * 分镜台里已经把每一镜的图 / 片出好了，这一关想复用哪一条，直接从下拉里挑——
 * 挑完把那条镜头的图 / 片复制成这一关的画面（同一个场景在几条支线上复用，不用重复出）。
 */
function ShotPickBlock({
  node,
  story,
  gid,
  onUpdated
}: {
  node: IStoryNode;
  story: InteractiveStory;
  gid: string;
  onUpdated: (payload: Partial<InteractiveGamePayload>) => void;
}) {
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const options = story.nodes.filter(
    (item) => item.id !== node.id && (item.media?.rel || item.media?.posterRel)
  );

  const use = async () => {
    if (!from) {
      setMsg("先挑一条已经出过图 / 片的镜头");
      return;
    }
    setBusy(true);
    try {
      const res = await interactiveGames.useNodeShot(gid, node.id, from);
      onUpdated({
        story: res.story,
        stats: res.stats,
        issues: res.issues,
        errors: res.errors,
        warns: res.warns,
        files: res.files
      } as Partial<InteractiveGamePayload>);
      setMsg(`用「${res.from}」的${res.got}换上了`);
    } catch (error) {
      setMsg(error instanceof Error ? error.message : "换画面失败了");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="iv-sec">
      <div className="iv-sec-head">
        <span>从分镜台选画面</span>
        <span className="iv-dim">{options.length} 镜有图 / 片可选</span>
      </div>
      <div className="iv-pick">
        <select className="iv-gen-pick" value={from} onChange={(event) => setFrom(event.target.value)}>
          <option value="">挑一条镜头…</option>
          {options.map((item) => (
            <option key={item.id} value={item.id}>
              {item.code} {item.title}
              {item.media?.kind === "video" ? " · 有片" : item.media?.rel ? " · 有图" : " · 只有首帧"}
            </option>
          ))}
        </select>
        <button className="btn sm" onClick={() => void use()} disabled={busy}>
          {busy ? "换着…" : "用这镜的画面"}
        </button>
      </div>
      {msg && <div className="iv-hint">{msg}</div>}
    </div>
  );
}

/* ---------------- 节点检查器 ---------------- */

interface MediaOption {
  rel: string;
  label: string;
  isVideo: boolean;
  isImage: boolean;
}

function NodeInspector({
  node,
  story,
  gid,
  projects,
  mediaUrlOf,
  mediaOptions,
  patchNode,
  patchStory,
  onDelete,
  onSelect,
  onGenerated
}: {
  node: IStoryNode;
  story: InteractiveStory;
  gid: string;
  /** 短剧项目清单：绑镜头用 */
  projects: InteractiveSource[];
  mediaUrlOf: (rel: string) => string;
  mediaOptions: MediaOption[];
  patchNode: (id: string, fn: (node: IStoryNode, draft: InteractiveStory) => void) => void;
  patchStory: (fn: (draft: InteractiveStory) => void) => void;
  onDelete: () => void;
  onSelect: (id: string) => void;
  /** 出完画面：把服务端存好的 story / 校验 / 素材清单灌回去 */
  onGenerated: (payload: Partial<InteractiveGamePayload>) => void;
}) {
  const set = (fn: (target: IStoryNode) => void) => patchNode(node.id, (target) => fn(target));

  /* ---- 画面生成：和视频生产一个口径 ---- */
  const [genBusy, setGenBusy] = useState<"" | "image" | "video" | "segment" | "upscale">("");
  const [genMsg, setGenMsg] = useState("");
  const [firstPick, setFirstPick] = useState("");
  const [genSeconds, setGenSeconds] = useState(6);
  const [segStart, setSegStart] = useState(0);
  const [segEnd, setSegEnd] = useState(3);
  const genAspect = (story.aspect || "16:9") as Aspect;

  /** 主线上的上一关（尾帧承接用）：谁默认指向它 */
  const prevNode = useMemo(() => {
    const direct = story.nodes.filter((n) => n.next === node.id && n.kind !== "ending");
    if (direct.length) return direct[0];
    const viaChoice = story.nodes.filter((n) => (n.choices || []).some((c) => c.targetNodeId === node.id));
    return viaChoice[0] || null;
  }, [story.nodes, node.id]);
  const prevTailRel = prevNode?.tailRel || "";

  useEffect(() => {
    const sec = Math.round((node.media.durationMs || 0) / 1000);
    setGenSeconds(sec >= 3 && sec <= 15 ? sec : 6);
    setSegStart(0);
    setSegEnd(Math.max(3, Math.min(15, sec || 3)));
    setFirstPick(prevTailRel ? "@prev-tail" : "");
  }, [node.id, node.media.durationMs, prevTailRel]);

  const runGenerate = async (mode: "image" | "video") => {
    if (!(node.prompt || "").trim()) {
      toastError("先在提示词里写一段：这段就是投给模型的正文");
      return;
    }
    setGenBusy(mode);
    setGenMsg("");
    const started = Date.now();
    try {
      const res = await interactiveGames.generateNode(gid, node.id, {
        mode,
        prompt: node.prompt,
        aspect: genAspect,
        seconds: genSeconds,
        refs: node.promptRefs || [],
        firstFrameRel: firstPick
      });
      onGenerated(res);
      const cost = ((Date.now() - started) / 1000).toFixed(1);
      setGenMsg(
        mode === "image"
          ? `定帧已出（${cost}s），已挂到这一关；想出片就直接点「出片」，拿它当首帧。`
          : `出片完成：片长 ${res.seconds || genSeconds}s，从点下到挂好用了 ${cost}s。`
      );
      toast(mode === "image" ? "定帧已挂到这一关" : "片源已挂到这一关");
    } catch (error) {
      toastError(error);
    } finally {
      setGenBusy("");
    }
  };

  /** 掐一段重抽：只重做 [segStart, segEnd]，其余保留 */
  const runSegment = async () => {
    const start = Math.max(0, segStart);
    const end = Math.max(start + 3, segEnd);
    setGenBusy("segment");
    setGenMsg("");
    const started = Date.now();
    try {
      const res = await interactiveGames.regenerateSegment(gid, node.id, {
        start,
        end,
        prompt: node.prompt,
        aspect: genAspect
      });
      onGenerated(res);
      setGenMsg(
        `第 ${Math.round(res.range.start)}–${Math.round(res.range.end)} 秒重抽好并拼回去了（段长 ${res.range.segSec}s），从点下到挂好 ${((Date.now() - started) / 1000).toFixed(1)}s。`
      );
      toast("这一段已重抽并拼回整条");
    } catch (error) {
      toastError(error);
    } finally {
      setGenBusy("");
    }
  };

  /** 超分 2× */
  const runUpscale = async () => {
    setGenBusy("upscale");
    setGenMsg("");
    const started = Date.now();
    try {
      const res = await interactiveGames.upscaleNode(gid, node.id, { scale: 2 });
      onGenerated(res);
      const size = res.size ? `${res.size.width}×${res.size.height}` : "尺寸未知";
      setGenMsg(`超分完成：${size}，tela 跑了 ${res.wallSec}s，从点下到挂好 ${((Date.now() - started) / 1000).toFixed(1)}s。`);
      toast("超分版已挂到这一关");
    } catch (error) {
      toastError(error);
    } finally {
      setGenBusy("");
    }
  };

  const changeKind = (kind: InteractiveNodeKind) => {
    set((target) => {
      target.kind = kind;
      if (kind === "qte" && !target.qte) target.qte = { timeLimitMs: 6000, timeoutNodeId: target.next || "" };
      if (kind === "explore" && !target.explore) target.explore = { walk: true, hotspots: [] };
      if (kind === "drag" && !target.drag) target.drag = { items: [], targets: [] };
      if (kind === "ending" && !target.ending) target.ending = { kind: "good", title: target.title, text: "" };
      if (kind === "ending") target.next = "";
    });
  };

  return (
    <div className="iv-form">
      <div className="iv-node-headline">
        <span className={`iv-kind-dot iv-kind-${node.kind}`} />
        <input className="iv-title-input" value={node.title} onChange={(e) => set((t) => { t.title = e.target.value; })} />
      </div>
      <div className="iv-row2">
        <label className="ivf">
          <span>编号</span>
          <input value={node.code} onChange={(e) => set((t) => { t.code = e.target.value; })} />
        </label>
        <label className="ivf">
          <span>类型</span>
          <select value={node.kind} onChange={(e) => changeKind(e.target.value as InteractiveNodeKind)}>
            {(Object.keys(KIND_LABEL) as InteractiveNodeKind[]).map((kind) => (
              <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="iv-row-btns">
        <button className="btn ghost sm" disabled={story.startNodeId === node.id} onClick={() => patchStory((d) => { d.startNodeId = node.id; })}>
          {story.startNodeId === node.id ? "这是起点" : "设为起点"}
        </button>
        <button className="btn danger sm" onClick={onDelete}>
          <Trash2 size={13} /> 删除节点
        </button>
      </div>

      <div className="iv-sec">画面</div>
      {node.note ? (
        <label className="ivf">
          <span>画面描述（从文件带进来的原文）</span>
          <textarea rows={3} value={node.note} onChange={(e) => set((t) => { t.note = e.target.value; })} />
        </label>
      ) : null}

      {node.gameplay ? (
        <div className="iv-docplay">
          <div className="iv-docplay-head">
            <span>文档里写的玩法</span>
            {node.kind === "scene" ? (
              <button
                className="btn ghost sm"
                title="把这关按文档里的玩法做成真节点（探索 / 解谜会先给一个居中热点，再自己摆位置）"
                onClick={() => {
                  const text = node.gameplay || "";
                  const kind: InteractiveNodeKind = /解谜|拖|组合|拼|分类|道具/.test(text) ? "drag" : "explore";
                  // 热点得有个出口，不然试玩会卡在这关：先接默认下一个，没有就接编号后面的主线节点
                  const fallbackTarget =
                    node.next ||
                    story.nodes.find((n) => /^\d+$/.test(n.code) && n.code > node.code && n.kind !== "ending")?.id ||
                    "";
                  changeKind(kind);
                  set((t) => {
                    if (kind === "explore") {
                      t.explore = {
                        walk: true,
                        hotspots: [
                          {
                            id: `hs_${Date.now().toString(36)}`,
                            label: (text.match(/[「"]([^」"]{2,10})[」"]/) || [])[1] || "线索",
                            hint: text.slice(0, 60),
                            x: 0.5,
                            y: 0.5,
                            targetNodeId: fallbackTarget,
                            conditions: [],
                            effects: []
                          }
                        ]
                      };
                    } else {
                      t.drag = { items: [], targets: [] };
                    }
                  });
                  toast(kind === "explore" ? "已切成移动探索节点，热点先放在画面正中，去下面调位置" : "已切成道具解谜节点，去下面加道具和目标");
                }}
              >
                按玩法做成{/解谜|拖|组合|拼|分类|道具/.test(node.gameplay || "") ? "解谜" : "探索"}节点
              </button>
            ) : null}
          </div>
          <p>{node.gameplay}</p>
        </div>
      ) : null}

      <ShotLinkBlock node={node} gid={gid} projects={projects} onUpdated={onGenerated} />

      <ShotPickBlock node={node} story={story} gid={gid} onUpdated={onGenerated} />

      <div className="iv-sec">画面生成</div>
      <div className="iv-gen">
        <div className="iv-gen-bar">
          <span className="iv-gen-tag">{genAspect} · {node.media.kind === "video" ? "视频" : node.media.kind === "image" ? "图片" : "空画面"}</span>
          <span className="iv-gen-chars">{(node.prompt || "").length} 字 → 投给模型</span>
          <span className="iv-gen-gap" />
          <label className="iv-gen-field" title="按内容定，3–15 秒；tela 会就近取帧数档">
            时长
            <input
              type="number"
              min={3}
              max={15}
              step={1}
              value={genSeconds}
              onChange={(e) => setGenSeconds(Math.max(3, Math.min(15, Number(e.target.value) || 6)))}
            />
            秒
          </label>
          <div className="iv-gen-actions">
            <button className="btn sm" disabled={Boolean(genBusy)} onClick={() => void runGenerate("image")}>
              {genBusy === "image" ? "出图中…" : "出定帧"}
            </button>
            <button className="btn primary sm" disabled={Boolean(genBusy)} onClick={() => void runGenerate("video")}>
              {genBusy === "video" ? "出片中…" : "出片"}
            </button>
          </div>
        </div>

        <textarea
          className="iv-gen-prompt"
          rows={9}
          value={node.prompt || ""}
          placeholder={"分镜提示词：写什么就投什么。\n参考图按 <Picture 1>、<Picture 2> 对应下面的清单；首帧出片时会自动排到第一位。"}
          onChange={(e) => set((t) => { t.prompt = e.target.value; })}
        />

        <div className="iv-gen-row">
          <span className="iv-gen-lab">参考图清单</span>
          <div className="iv-gen-chips">
            {(node.promptRefs || []).length ? (
              (node.promptRefs || []).map((rel, index) => (
                <button
                  key={rel}
                  className="iv-gen-chip"
                  title="点掉就把这张从参考图清单里去掉"
                  onClick={() => set((t) => { t.promptRefs = (t.promptRefs || []).filter((item) => item !== rel); })}
                >
                  <b>图{index + 1}</b>
                  {rel.split("/").pop()}
                  <span className="iv-gen-x">×</span>
                </button>
              ))
            ) : (
              <span className="iv-gen-empty">还没加参考图：纯文字出画面也能出，加了才锁得住人和景</span>
            )}
          </div>
          <select
            className="iv-gen-pick"
            value=""
            onChange={(e) => {
              const rel = e.target.value;
              if (!rel) return;
              set((t) => {
                const list = t.promptRefs || [];
                if (!list.includes(rel)) t.promptRefs = [...list, rel];
              });
            }}
          >
            <option value="">+ 从作品素材加图</option>
            {mediaOptions.filter((option) => option.isImage).map((option) => (
              <option key={option.rel} value={option.rel}>{option.label}</option>
            ))}
          </select>
        </div>

        <div className="iv-gen-row">
          <span className="iv-gen-lab">首帧</span>
          <select className="iv-gen-pick" value={firstPick} onChange={(e) => setFirstPick(e.target.value)}>
            <option value="">自动：先按提示词出一张定帧，再拿它当首帧</option>
            {prevTailRel ? <option value="@prev-tail">接上一关尾帧（{prevTailRel.split("/").pop()}）</option> : null}
            {node.tailRel ? <option value={node.tailRel}>本关尾帧：{node.tailRel.split("/").pop()}</option> : null}
            {mediaOptions.filter((option) => option.isImage).map((option) => (
              <option key={option.rel} value={option.rel}>用素材：{option.label}</option>
            ))}
          </select>
          <span className="iv-gen-hint">出片时首帧固定排第一位，参考图从第二张算</span>
        </div>

        {node.media.kind === "video" && node.media.rel ? (
          <div className="iv-gen-row iv-gen-tools">
            <span className="iv-gen-lab">接着修</span>
            <label className="iv-gen-field" title="只重做这一段，其余保留；段首帧从原片抽，接得上">
              <input
                type="number"
                min={0}
                step={0.5}
                value={segStart}
                onChange={(e) => setSegStart(Math.max(0, Number(e.target.value) || 0))}
              />
              –
              <input
                type="number"
                min={3}
                step={0.5}
                value={segEnd}
                onChange={(e) => setSegEnd(Math.max(0, Number(e.target.value) || 0))}
              />
              秒
            </label>
            <button className="btn ghost sm" disabled={Boolean(genBusy)} onClick={() => void runSegment()}>
              {genBusy === "segment" ? "重抽这一段…" : "掐这一段重抽"}
            </button>
            <button className="btn ghost sm" disabled={Boolean(genBusy)} onClick={() => void runUpscale()}>
              {genBusy === "upscale" ? "放大中…" : "超分 2×"}
            </button>
          </div>
        ) : null}

        {genBusy === "video" ? (
          <div className="iv-gen-msg">本机 tela 在出片，几分钟一条；这期间先去别的节点，回来再看。</div>
        ) : genBusy === "segment" ? (
          <div className="iv-gen-msg">正在抽段首帧 → 重抽这一段 → 拼回整条，几分钟；拼回的整条只保留画面，声音留给旁白层。</div>
        ) : genBusy === "upscale" ? (
          <div className="iv-gen-msg">超分独占显存，先放掉 tela daemon 再跑，短剧那边正在出的片会被打断，跑完会自动热回来。</div>
        ) : genMsg ? (
          <div className="iv-gen-msg">{genMsg}</div>
        ) : null}
      </div>

      {node.media.rel ? (
        node.media.kind === "image" ? (
          <img className="iv-preview" src={mediaUrlOf(node.media.rel)} alt="" />
        ) : (
          <video className="iv-preview" src={mediaUrlOf(node.media.rel)} controls preload="metadata" />
        )
      ) : (
        <div className="iv-preview iv-preview-empty">还没有画面</div>
      )}

      <div className="iv-sec">或者直接挂已有素材</div>
      <label className="ivf">
        <span>用作品里的素材</span>
        <select
          value={mediaOptions.some((o) => o.rel === node.media.rel) ? node.media.rel : ""}
          onChange={(e) => {
            const value = e.target.value;
            if (!value) {
              set((t) => {
                t.media = { ...t.media, kind: "none", rel: "", shotId: "", chapterId: "", source: "", durationMs: 0 };
              });
              return;
            }
            const option = mediaOptions.find((o) => o.rel === value);
            if (!option) return;
            set((t) => {
              t.media.kind = option.isImage ? "image" : "video";
              t.media.rel = option.rel;
            });
          }}
        >
          <option value="">（不挂画面）</option>
          {mediaOptions.map((option) => (
            <option key={option.rel} value={option.rel}>{option.label}</option>
          ))}
        </select>
      </label>
      <div className="iv-row2">
        <label className="ivf">
          <span>片源路径</span>
          <input value={node.media.rel} placeholder="shots/…/preview.mp4" onChange={(e) => set((t) => { t.media.rel = e.target.value; t.media.kind = e.target.value ? t.media.kind === "none" ? "video" : t.media.kind : "none"; })} />
        </label>
        <label className="ivf">
          <span>时长（秒）</span>
          <input
            type="number"
            min={0}
            step={0.05}
            value={mediaSeconds(node)}
            onChange={(e) => set((t) => { t.media.durationMs = Math.max(0, Number(e.target.value) || 0) * 1000; })}
          />
        </label>
      </div>

      <div className="iv-sec">台词</div>
      <div className="iv-row2">
        <label className="ivf">
          <span>说话人</span>
          <input value={node.speaker} onChange={(e) => set((t) => { t.speaker = e.target.value; })} />
        </label>
        <label className="ivf">
          <span>画面类型</span>
          <select value={node.media.kind} onChange={(e) => set((t) => { t.media.kind = e.target.value as "video" | "image" | "none"; })}>
            <option value="video">视频</option>
            <option value="image">图片</option>
            <option value="none">空画面</option>
          </select>
        </label>
      </div>
      <label className="ivf">
        <span>字幕 / 旁白</span>
        <textarea rows={3} value={node.dialogue} onChange={(e) => set((t) => { t.dialogue = e.target.value; })} />
      </label>

      {node.kind !== "ending" && (
        <>
          <div className="iv-sec">出口</div>
          <label className="ivf">
            <span>默认下一个节点</span>
            <select value={node.next} onChange={(e) => set((t) => { t.next = e.target.value; })}>
              <option value="">（不接）</option>
              {story.nodes.filter((n) => n.id !== node.id).map((n) => (
                <option key={n.id} value={n.id}>{n.code} {n.title}</option>
              ))}
            </select>
          </label>

          {node.kind === "qte" && (
            <div className="iv-card">
              <div className="iv-card-title">QTE 设置</div>
              <div className="iv-row2">
                <label className="ivf">
                  <span>限时（秒）</span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={Math.round((node.qte?.timeLimitMs || 6000) / 1000)}
                    onChange={(e) => set((t) => { t.qte = { timeLimitMs: Math.max(1000, (Number(e.target.value) || 6) * 1000), timeoutNodeId: t.qte?.timeoutNodeId || "" }; })}
                  />
                </label>
                <label className="ivf">
                  <span>超时去向</span>
                  <select value={node.qte?.timeoutNodeId || ""} onChange={(e) => set((t) => { t.qte = { timeLimitMs: t.qte?.timeLimitMs || 6000, timeoutNodeId: e.target.value }; })}>
                    <option value="">（用默认下一个）</option>
                    {story.nodes.filter((n) => n.id !== node.id).map((n) => (
                      <option key={n.id} value={n.id}>{n.code} {n.title}</option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          )}

          {node.kind === "explore" && (
            <ExploreEditor node={node} story={story} set={set} />
          )}
          {node.kind === "drag" && (
            <DragEditor node={node} story={story} set={set} />
          )}

          <div className="iv-sec">选项</div>
          <ChoicesEditor node={node} story={story} patchNode={patchNode} onSelect={onSelect} />
        </>
      )}

      {node.kind === "ending" && (
        <>
          <div className="iv-sec">结局</div>
          <div className="iv-row2">
            <label className="ivf">
              <span>结局类型</span>
              <select value={node.ending?.kind || "good"} onChange={(e) => set((t) => { t.ending = { kind: e.target.value as EndingKind, title: t.ending?.title || t.title, text: t.ending?.text || "" }; })}>
                {(Object.keys(ENDING_LABEL) as EndingKind[]).map((kind) => (
                  <option key={kind} value={kind}>{ENDING_LABEL[kind]}</option>
                ))}
              </select>
            </label>
            <label className="ivf">
              <span>结局卡标题</span>
              <input value={node.ending?.title || ""} onChange={(e) => set((t) => { t.ending = { kind: t.ending?.kind || "good", title: e.target.value, text: t.ending?.text || "" }; })} />
            </label>
          </div>
          <label className="ivf">
            <span>结局文案</span>
            <textarea rows={4} value={node.ending?.text || ""} onChange={(e) => set((t) => { t.ending = { kind: t.ending?.kind || "good", title: t.ending?.title || "", text: e.target.value }; })} />
          </label>
        </>
      )}

      <div className="iv-sec">进入这个节点时（自动生效）</div>
      <EffectEditor
        value={node.events}
        onChange={(next) => set((t) => { t.events = next; })}
        variables={story.variables}
        items={story.items}
        emptyHint="例如一进场就让某个角色好感 +1。"
      />
    </div>
  );
}

/* ---------------- 选项编辑 ---------------- */

function ChoicesEditor({
  node,
  story,
  patchNode,
  onSelect
}: {
  node: IStoryNode;
  story: InteractiveStory;
  patchNode: (id: string, fn: (node: IStoryNode, draft: InteractiveStory) => void) => void;
  onSelect: (id: string) => void;
}) {
  const others = story.nodes.filter((n) => n.id !== node.id);
  return (
    <div className="iv-choices-edit">
      {node.choices.map((choice, index) => (
        <div className="iv-card" key={choice.id}>
          <div className="iv-card-head">
            <span>选项 {index + 1}</span>
            <button
              className="iv-icon-btn"
              title="删掉这个选项"
              onClick={() => patchNode(node.id, (n) => { n.choices = n.choices.filter((c) => c.id !== choice.id); })}
            >
              <Trash2 size={13} />
            </button>
          </div>
          <label className="ivf">
            <span>按钮文字</span>
            <input
              value={choice.label}
              onChange={(e) => patchNode(node.id, (n) => { const c = n.choices.find((x) => x.id === choice.id); if (c) c.label = e.target.value; })}
            />
          </label>
          <label className="ivf">
            <span>跳到</span>
            <div className="iv-inline">
              <select
                value={choice.targetNodeId}
                onChange={(e) => patchNode(node.id, (n) => { const c = n.choices.find((x) => x.id === choice.id); if (c) c.targetNodeId = e.target.value; })}
              >
                <option value="">（未设）</option>
                {others.map((n) => (
                  <option key={n.id} value={n.id}>{n.code} {n.title}</option>
                ))}
              </select>
              {choice.targetNodeId && (
                <button className="btn ghost sm" onClick={() => onSelect(choice.targetNodeId)}>去看</button>
              )}
            </div>
          </label>
          <div className="iv-checks">
            <label>
              <input
                type="checkbox"
                checked={choice.hidden}
                onChange={(e) => patchNode(node.id, (n) => { const c = n.choices.find((x) => x.id === choice.id); if (c) c.hidden = e.target.checked; })}
              />
              条件不满足时隐藏（隐藏路线）
            </label>
            <label>
              <input
                type="checkbox"
                checked={choice.once}
                onChange={(e) => patchNode(node.id, (n) => { const c = n.choices.find((x) => x.id === choice.id); if (c) c.once = e.target.checked; })}
              />
              只能选一次
            </label>
          </div>
          <div className="iv-sub-label">出现条件（全部满足才出现/可选）</div>
          <ConditionEditor
            value={choice.conditions}
            onChange={(next) => patchNode(node.id, (n) => { const c = n.choices.find((x) => x.id === choice.id); if (c) c.conditions = next; })}
            variables={story.variables}
            items={story.items}
          />
          <div className="iv-sub-label">选了之后</div>
          <EffectEditor
            value={choice.effects}
            onChange={(next) => patchNode(node.id, (n) => { const c = n.choices.find((x) => x.id === choice.id); if (c) c.effects = next; })}
            variables={story.variables}
            items={story.items}
          />
        </div>
      ))}
      <button
        className="btn ghost sm"
        disabled={node.choices.length >= 4}
        onClick={() =>
          patchNode(node.id, (n) => {
            n.choices.push({
              id: uid("c"),
              label: `选项 ${n.choices.length + 1}`,
              targetNodeId: "",
              conditions: [],
              effects: [],
              hidden: false,
              once: false,
              note: ""
            });
          })
        }
      >
        <Plus size={13} /> 加一个选项（最多 4 个）
      </button>
      {!node.choices.length && <div className="iv-hintbox">没有选项 = 播完就顺着「默认下一个节点」走。要分支就加选项。</div>}
    </div>
  );
}

/* ---------------- 探索编辑 ---------------- */

function ExploreEditor({ node, story, set }: { node: IStoryNode; story: InteractiveStory; set: (fn: (t: IStoryNode) => void) => void }) {
  const hotspots = node.explore?.hotspots || [];
  return (
    <div className="iv-card">
      <div className="iv-card-title">移动探索</div>
      <label className="iv-checkline">
        <input type="checkbox" checked={node.explore?.walk !== false} onChange={(e) => set((t) => { t.explore = { walk: e.target.checked, hotspots: t.explore?.hotspots || [] }; })} />
        需要走过去才能触发（关掉 = 点热点直接跳）
      </label>
      <div className="iv-sub-label">热点（坐标是画面百分比，0–100）</div>
      {hotspots.map((hotspot) => (
        <div className="iv-mini-card" key={hotspot.id}>
          <div className="iv-row3">
            <input
              className="ivf-inline wide"
              value={hotspot.label}
              placeholder="热点名"
              onChange={(e) => set((t) => { const h = t.explore?.hotspots.find((x) => x.id === hotspot.id); if (h) h.label = e.target.value; })}
            />
            <input className="ivf-inline" type="number" value={Math.round(hotspot.x * 100)} onChange={(e) => set((t) => { const h = t.explore?.hotspots.find((x) => x.id === hotspot.id); if (h) h.x = Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)); })} />
            <input className="ivf-inline" type="number" value={Math.round(hotspot.y * 100)} onChange={(e) => set((t) => { const h = t.explore?.hotspots.find((x) => x.id === hotspot.id); if (h) h.y = Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)); })} />
            <button className="iv-icon-btn" onClick={() => set((t) => { if (t.explore) t.explore.hotspots = t.explore.hotspots.filter((x) => x.id !== hotspot.id); })}>
              <Trash2 size={13} />
            </button>
          </div>
          <input
            className="ivf-inline wide"
            value={hotspot.hint}
            placeholder="靠近时的提示语"
            onChange={(e) => set((t) => { const h = t.explore?.hotspots.find((x) => x.id === hotspot.id); if (h) h.hint = e.target.value; })}
          />
          <select
            className="ivf-inline wide"
            value={hotspot.targetNodeId}
            onChange={(e) => set((t) => { const h = t.explore?.hotspots.find((x) => x.id === hotspot.id); if (h) h.targetNodeId = e.target.value; })}
          >
            <option value="">（未设去向）</option>
            {story.nodes.filter((n) => n.id !== node.id).map((n) => (
              <option key={n.id} value={n.id}>{n.code} {n.title}</option>
            ))}
          </select>
          <ConditionEditor
            value={hotspot.conditions}
            onChange={(next) => set((t) => { const h = t.explore?.hotspots.find((x) => x.id === hotspot.id); if (h) h.conditions = next; })}
            variables={story.variables}
            items={story.items}
            compact
          />
          <EffectEditor
            value={hotspot.effects}
            onChange={(next) => set((t) => { const h = t.explore?.hotspots.find((x) => x.id === hotspot.id); if (h) h.effects = next; })}
            variables={story.variables}
            items={story.items}
            compact
          />
        </div>
      ))}
      <button
        className="btn ghost sm"
        disabled={hotspots.length >= 12}
        onClick={() =>
          set((t) => {
            if (!t.explore) t.explore = { walk: true, hotspots: [] };
            t.explore.hotspots.push({
              id: uid("h"),
              label: `热点 ${t.explore.hotspots.length + 1}`,
              hint: "",
              x: 0.5,
              y: 0.5,
              targetNodeId: "",
              conditions: [],
              effects: []
            });
          })
        }
      >
        <Plus size={13} /> 加热点
      </button>
    </div>
  );
}

/* ---------------- 解谜编辑 ---------------- */

function DragEditor({ node, story, set }: { node: IStoryNode; story: InteractiveStory; set: (fn: (t: IStoryNode) => void) => void }) {
  const targets = node.drag?.targets || [];
  const picked = node.drag?.items || [];
  return (
    <div className="iv-card">
      <div className="iv-card-title">道具解谜</div>
      <div className="iv-sub-label">本节点让玩家拿到的道具</div>
      <div className="iv-item-picker">
        {story.items.length ? story.items.map((item) => (
          <label key={item.id} className={`iv-item-chip${picked.includes(item.id) ? " on" : ""}`}>
            <input
              type="checkbox"
              checked={picked.includes(item.id)}
              onChange={(e) =>
                set((t) => {
                  if (!t.drag) t.drag = { items: [], targets: [] };
                  t.drag.items = e.target.checked ? [...t.drag.items, item.id] : t.drag.items.filter((x) => x !== item.id);
                })
              }
            />
            <span>{item.icon} {item.name}</span>
          </label>
        )) : <div className="iv-hintbox">先去「变量 / 道具」页建几个道具。</div>}
      </div>
      <div className="iv-sub-label">落点</div>
      {targets.map((target) => (
        <div className="iv-mini-card" key={target.id}>
          <div className="iv-row3">
            <input
              className="ivf-inline wide"
              value={target.label}
              onChange={(e) => set((t) => { const x = t.drag?.targets.find((y) => y.id === target.id); if (x) x.label = e.target.value; })}
            />
            <input className="ivf-inline" type="number" value={Math.round(target.x * 100)} onChange={(e) => set((t) => { const x = t.drag?.targets.find((y) => y.id === target.id); if (x) x.x = Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)); })} />
            <input className="ivf-inline" type="number" value={Math.round(target.y * 100)} onChange={(e) => set((t) => { const x = t.drag?.targets.find((y) => y.id === target.id); if (x) x.y = Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)); })} />
            <button className="iv-icon-btn" onClick={() => set((t) => { if (t.drag) t.drag.targets = t.drag.targets.filter((y) => y.id !== target.id); })}>
              <Trash2 size={13} />
            </button>
          </div>
          <div className="iv-row2">
            <label className="ivf">
              <span>要求的道具</span>
              <select value={target.acceptItemId} onChange={(e) => set((t) => { const x = t.drag?.targets.find((y) => y.id === target.id); if (x) x.acceptItemId = e.target.value; })}>
                <option value="">（任意）</option>
                {story.items.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
            </label>
            <label className="ivf">
              <span>成功去向</span>
              <select value={target.targetNodeId} onChange={(e) => set((t) => { const x = t.drag?.targets.find((y) => y.id === target.id); if (x) x.targetNodeId = e.target.value; })}>
                <option value="">（未设）</option>
                {story.nodes.filter((n) => n.id !== node.id).map((n) => (
                  <option key={n.id} value={n.id}>{n.code} {n.title}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="ivf">
            <span>失败去向（可留空 = 停在原地）</span>
            <select value={target.failNodeId} onChange={(e) => set((t) => { const x = t.drag?.targets.find((y) => y.id === target.id); if (x) x.failNodeId = e.target.value; })}>
              <option value="">（不跳）</option>
              {story.nodes.filter((n) => n.id !== node.id).map((n) => (
                <option key={n.id} value={n.id}>{n.code} {n.title}</option>
              ))}
            </select>
          </label>
          <EffectEditor
            value={target.effects}
            onChange={(next) => set((t) => { const x = t.drag?.targets.find((y) => y.id === target.id); if (x) x.effects = next; })}
            variables={story.variables}
            items={story.items}
            compact
          />
        </div>
      ))}
      <button
        className="btn ghost sm"
        onClick={() =>
          set((t) => {
            if (!t.drag) t.drag = { items: [], targets: [] };
            t.drag.targets.push({ id: uid("t"), label: `落点 ${t.drag.targets.length + 1}`, x: 0.5, y: 0.5, acceptItemId: "", targetNodeId: "", failNodeId: "", effects: [] });
          })
        }
      >
        <Plus size={13} /> 加落点
      </button>
    </div>
  );
}

/* ---------------- 条件 / 效果编辑 ---------------- */

function ConditionEditor({
  value,
  onChange,
  variables,
  items,
  compact
}: {
  value: IStoryCondition[];
  onChange: (next: IStoryCondition[]) => void;
  variables: IStoryVariable[];
  items: InteractiveStory["items"];
  compact?: boolean;
}) {
  const update = (index: number, next: Partial<IStoryCondition>) => {
    onChange(value.map((row, i) => (i === index ? { ...row, ...next } : row)));
  };
  return (
    <div className={`iv-cond${compact ? " compact" : ""}`}>
      {value.map((row, index) => {
        const isItem = row.op === "has" || row.op === "not";
        return (
          <div className="iv-cond-row" key={index}>
            <select
              value={isItem ? "item" : "var"}
              onChange={(e) => update(index, e.target.value === "item" ? { op: "has", varId: "", itemId: items[0]?.id || "" } : { op: ">=", itemId: "", varId: variables[0]?.id || "" })}
            >
              <option value="var">变量</option>
              <option value="item">道具</option>
            </select>
            {isItem ? (
              <>
                <select value={row.itemId} onChange={(e) => update(index, { itemId: e.target.value })}>
                  <option value="">（选道具）</option>
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                </select>
                <select value={row.op} onChange={(e) => update(index, { op: e.target.value as IStoryCondition["op"] })}>
                  <option value="has">持有</option>
                  <option value="not">未持有</option>
                </select>
              </>
            ) : (
              <>
                <select value={row.varId} onChange={(e) => update(index, { varId: e.target.value })}>
                  <option value="">（选变量）</option>
                  {variables.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                <select value={row.op} onChange={(e) => update(index, { op: e.target.value as IStoryCondition["op"] })}>
                  {(Object.keys(OP_LABEL) as IStoryCondition["op"][]).filter((op) => op !== "has" && op !== "not").map((op) => (
                    <option key={op} value={op}>{OP_LABEL[op]}</option>
                  ))}
                </select>
                <input type="number" value={row.value} onChange={(e) => update(index, { value: Number(e.target.value) || 0 })} />
              </>
            )}
            <button className="iv-icon-btn" onClick={() => onChange(value.filter((_, i) => i !== index))} title="删掉这条条件">
              <X size={13} />
            </button>
          </div>
        );
      })}
      <button
        className="iv-add-line"
        onClick={() =>
          onChange([
            ...value,
            variables.length
              ? { varId: variables[0].id, itemId: "", op: ">=", value: 0 }
              : { varId: "", itemId: items[0]?.id || "", op: "has", value: 0 }
          ])
        }
      >
        + 加条件
      </button>
    </div>
  );
}

function EffectEditor({
  value,
  onChange,
  variables,
  items,
  emptyHint,
  compact
}: {
  value: IStoryEffect[];
  onChange: (next: IStoryEffect[]) => void;
  variables: IStoryVariable[];
  items: InteractiveStory["items"];
  emptyHint?: string;
  compact?: boolean;
}) {
  const update = (index: number, next: Partial<IStoryEffect>) => {
    onChange(value.map((row, i) => (i === index ? { ...row, ...next } : row)));
  };
  return (
    <div className={`iv-cond${compact ? " compact" : ""}`}>
      {value.map((row, index) => {
        const isItem = row.kind === "item" || row.kind === "dropItem";
        return (
          <div className="iv-cond-row" key={index}>
            <select
              value={row.kind}
              onChange={(e) => {
                const kind = e.target.value as IStoryEffect["kind"];
                const item = kind === "item" || kind === "dropItem";
                update(index, { kind, varId: item ? "" : variables[0]?.id || "", itemId: item ? items[0]?.id || "" : "" });
              }}
            >
              {(Object.keys(EFFECT_LABEL) as IStoryEffect["kind"][]).map((kind) => (
                <option key={kind} value={kind}>{EFFECT_LABEL[kind]}</option>
              ))}
            </select>
            {isItem ? (
              <select value={row.itemId} onChange={(e) => update(index, { itemId: e.target.value })}>
                <option value="">（选道具）</option>
                {items.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
            ) : (
              <>
                <select value={row.varId} onChange={(e) => update(index, { varId: e.target.value })}>
                  <option value="">（选变量）</option>
                  {variables.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                <input type="number" value={row.value} onChange={(e) => update(index, { value: Number(e.target.value) || 0 })} />
              </>
            )}
            <button className="iv-icon-btn" onClick={() => onChange(value.filter((_, i) => i !== index))} title="删掉这条效果">
              <X size={13} />
            </button>
          </div>
        );
      })}
      <button
        className="iv-add-line"
        onClick={() =>
          onChange([
            ...value,
            variables.length
              ? { kind: "add", varId: variables[0].id, itemId: "", value: 1 }
              : { kind: "item", varId: "", itemId: items[0]?.id || "", value: 0 }
          ])
        }
      >
        + 加效果
      </button>
      {!value.length && emptyHint ? <div className="iv-hintbox">{emptyHint}</div> : null}
    </div>
  );
}

/* ---------------- 变量 / 道具 ---------------- */

function VarsPanel({ story, patchStory }: { story: InteractiveStory; patchStory: (fn: (draft: InteractiveStory) => void) => void }) {
  return (
    <div className="iv-form">
      <div className="iv-hintbox">
        变量就是「好感度 / 理智 / 线索数」这类数字，道具是玩家背包里的东西。选项的条件和效果都从这里取。
      </div>
      <div className="iv-sec">变量</div>
      {story.variables.map((variable) => (
        <div className="iv-card" key={variable.id}>
          <div className="iv-row3">
            <input
              className="ivf-inline wide"
              value={variable.name}
              onChange={(e) => patchStory((d) => { const v = d.variables.find((x) => x.id === variable.id); if (v) v.name = e.target.value; })}
            />
            <select
              className="ivf-inline"
              value={variable.type}
              onChange={(e) =>
                patchStory((d) => {
                  const v = d.variables.find((x) => x.id === variable.id);
                  if (v) {
                    v.type = e.target.value as "number" | "bool";
                    v.initial = v.type === "bool" ? Boolean(v.initial) : Number(v.initial) || 0;
                  }
                })
              }
            >
              <option value="number">数字</option>
              <option value="bool">开关</option>
            </select>
            <button className="iv-icon-btn" onClick={() => patchStory((d) => { d.variables = d.variables.filter((x) => x.id !== variable.id); })}>
              <Trash2 size={13} />
            </button>
          </div>
          <div className="iv-row2">
            <label className="ivf">
              <span>初始值</span>
              {variable.type === "bool" ? (
                <select
                  value={variable.initial ? "1" : "0"}
                  onChange={(e) => patchStory((d) => { const v = d.variables.find((x) => x.id === variable.id); if (v) v.initial = e.target.value === "1"; })}
                >
                  <option value="0">关</option>
                  <option value="1">开</option>
                </select>
              ) : (
                <input
                  type="number"
                  value={Number(variable.initial) || 0}
                  onChange={(e) => patchStory((d) => { const v = d.variables.find((x) => x.id === variable.id); if (v) v.initial = Number(e.target.value) || 0; })}
                />
              )}
            </label>
            <label className="ivf">
              <span>备注</span>
              <input
                value={variable.desc}
                placeholder="给自己看的说明"
                onChange={(e) => patchStory((d) => { const v = d.variables.find((x) => x.id === variable.id); if (v) v.desc = e.target.value; })}
              />
            </label>
          </div>
        </div>
      ))}
      <button
        className="btn ghost sm"
        onClick={() =>
          patchStory((d) => {
            d.variables.push({ id: uid("v"), name: `变量${d.variables.length + 1}`, type: "number", initial: 0, desc: "" });
          })
        }
      >
        <Plus size={13} /> 加变量
      </button>

      <div className="iv-sec">道具</div>
      {story.items.map((item) => (
        <div className="iv-row3 iv-item-row" key={item.id}>
          <input
            className="ivf-inline icon"
            value={item.icon}
            onChange={(e) => patchStory((d) => { const x = d.items.find((y) => y.id === item.id); if (x) x.icon = e.target.value; })}
          />
          <input
            className="ivf-inline wide"
            value={item.name}
            onChange={(e) => patchStory((d) => { const x = d.items.find((y) => y.id === item.id); if (x) x.name = e.target.value; })}
          />
          <input
            className="ivf-inline wide"
            value={item.desc}
            placeholder="说明"
            onChange={(e) => patchStory((d) => { const x = d.items.find((y) => y.id === item.id); if (x) x.desc = e.target.value; })}
          />
          <button className="iv-icon-btn" onClick={() => patchStory((d) => { d.items = d.items.filter((y) => y.id !== item.id); })}>
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      <button
        className="btn ghost sm"
        onClick={() => patchStory((d) => { d.items.push({ id: uid("item"), name: `道具${d.items.length + 1}`, icon: "🎒", desc: "" }); })}
      >
        <Plus size={13} /> 加道具
      </button>
    </div>
  );
}

/* ---------------- 结局面板 ---------------- */

function EndingsPanel({ story, onSelect, onAdd }: { story: InteractiveStory; onSelect: (id: string) => void; onAdd: () => void }) {
  const endings = story.nodes.filter((n) => n.kind === "ending");
  const kinds = endings.reduce<Record<string, number>>((acc, node) => {
    const kind = node.ending?.kind || "good";
    acc[kind] = (acc[kind] || 0) + 1;
    return acc;
  }, {});
  return (
    <div className="iv-form">
      <div className="iv-hintbox">结局越多，重玩价值越高。真结局 / 隐藏结局记得在选项上挂条件，不然玩家第一次就撞上了。</div>
      <div className="iv-statline">
        {Object.keys(ENDING_LABEL).map((kind) => (
          <span className="iv-chip" key={kind}>
            {ENDING_LABEL[kind as EndingKind]} · {kinds[kind] || 0}
          </span>
        ))}
      </div>
      {endings.map((node) => (
        <button className="iv-end-row" key={node.id} onClick={() => onSelect(node.id)}>
          <span className={`iv-kind-dot iv-ending-${node.ending?.kind || "good"}`} />
          <span className="iv-end-code">{node.code}</span>
          <span className="iv-end-title">{node.ending?.title || node.title}</span>
          <span className="iv-end-kind">{ENDING_LABEL[node.ending?.kind || "good"]}</span>
        </button>
      ))}
      {!endings.length && <div className="iv-hintbox">还没有结局节点，玩家会走到死路。</div>}
      <button className="btn ghost sm" onClick={onAdd}>
        <Plus size={13} /> 新建结局节点
      </button>
    </div>
  );
}

/* ---------------- 校验面板 ---------------- */

function IssuesPanel({
  issues,
  errorCount,
  warnCount,
  onSelect,
  onRecheck
}: {
  issues: InteractiveIssue[];
  errorCount: number;
  warnCount: number;
  onSelect: (nodeId: string) => void;
  onRecheck: () => void;
}) {
  return (
    <div className="iv-form">
      <div className="iv-issues-head">
        <span className={`iv-chip ${errorCount ? "bad" : "good"}`}>{errorCount ? `${errorCount} 个错误` : "没有错误"}</span>
        <span className="iv-chip">{warnCount} 个提醒</span>
        <button className="btn ghost sm" onClick={onRecheck}>
          <RefreshCw size={13} /> 重新校验
        </button>
      </div>
      {!issues.length && (
        <div className="iv-clean">
          <CheckCircle2 size={16} /> 分支闭合、片源齐全，可以导出了。
        </div>
      )}
      {issues.map((issue, index) => (
        <button className={`iv-issue ${issue.level}`} key={index} onClick={() => onSelect(issue.nodeId)}>
          <span className="iv-issue-level">{issue.level === "error" ? "错误" : "提醒"}</span>
          <span className="iv-issue-text">
            {issue.message}
            {issue.fix ? <em>{issue.fix}</em> : null}
          </span>
        </button>
      ))}
      <div className="iv-hintbox">
        校验是保存时自动跑的：标「错误」的分支会在试玩里卡住，标「提醒」的可以照常发布，但最好补一下。
      </div>
    </div>
  );
}
