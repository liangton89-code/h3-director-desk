import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { interactiveGames } from "../api";
import { toast, toastError } from "../toast";
import type { GameAsset, InteractiveGame, InteractiveSource, IShotBoard, IShotBoardRow } from "../types";
import { IconBranch, IconFilm, IconLayers, IconPlay, IconPlus, IconRefresh, IconSpark } from "../icons";
import "../interactive-hub.css";

const KIND_LABEL: Record<string, string> = {
  scene: "剧情",
  qte: "限时 QTE",
  explore: "移动探索",
  drag: "道具解谜",
  ending: "结局"
};

const ASSET_TYPE_LABEL: Record<string, string> = {
  character: "角色",
  scene: "场景",
  prop: "道具"
};

type Group = { stage: string; index: number; title: string; rows: IShotBoardRow[] };

/** 「关卡1 · 白骨直播（2024，林澈）」→「白骨直播（2024，林澈）」 */
function cleanStageTitle(text: string) {
  return String(text || "").replace(/^\s*关卡\s*\d+\s*[·.、:：-]\s*/, "").trim();
}

/**
 * 互动影游的「分镜编辑台」。
 *
 * 构造和短剧那台一模一样：左边 项目 → 章 / 关 → 镜，中间预览 + 出定帧 / 出片，右边提示词 / 参考图 / 素材。
 * 短剧的一级是「第 1 章」，影游的一级是「第 1 关」，镜号统一成 1-1、1-2、1-3——
 * 同一套生产逻辑，只是把「章」换成「关」，产出落在当前选中的这个项目 / 作品里。
 */
export function GameNodesView({
  game,
  onOpenNode,
  onOpenEditor,
  targetBar
}: {
  game: InteractiveGame;
  onOpenNode: (nodeId: string) => void;
  onOpenEditor: () => void;
  /** 顶上的「产出目标」选择器（短剧项目 / 互动影游都在这里换） */
  targetBar?: ReactNode;
}) {
  const [data, setData] = useState<IShotBoard | null>(null);
  const [assets, setAssets] = useState<GameAsset[]>([]);
  const [sources, setSources] = useState<InteractiveSource[]>([]);
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [seconds, setSeconds] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState("");
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [matOpen, setMatOpen] = useState(false);
  const [queue, setQueue] = useState<{ done: number; total: number } | null>(null);
  /* 副驾一展开，中间那栏就只剩四百多：按实际宽度收窄，别让三栏挤成一条 */
  const [width, setWidth] = useState(0);
  const [inspOpen, setInspOpen] = useState(true);
  const boxRef = useRef<ResizeObserver | null>(null);
  const boxEl = useRef<HTMLDivElement | null>(null);
  const tight = width > 0 && width < 980;
  const narrow = width > 0 && width < 1200;
  /** 数据还没到时不渲染三栏，所以宽度要挂在 ref 回调上量，不能用挂载时跑一次的 effect */
  const attachBox = useCallback((node: HTMLDivElement | null) => {
    boxRef.current?.disconnect();
    boxEl.current = node;
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    boxRef.current = observer;
  }, []);

  /* 窗口在后台/被遮挡时 ResizeObserver 回调会被浏览器压住，宽度就一直是 0（三栏被挤成一条）。
     再加一道同步量宽：resize 时量一次，另用低频定时器兜底。 */
  useEffect(() => {
    const measure = () => {
      const el = boxEl.current;
      if (el) setWidth(el.getBoundingClientRect().width);
    };
    window.addEventListener("resize", measure);
    const timer = window.setInterval(measure, 500);
    return () => {
      window.removeEventListener("resize", measure);
      window.clearInterval(timer);
      boxRef.current?.disconnect();
    };
  }, []);

  useEffect(() => {
    setInspOpen(!tight);
  }, [tight]);

  const load = useCallback(async () => {
    try {
      const [board, shelf, src] = await Promise.all([
        interactiveGames.shotBoard(game.id),
        interactiveGames.assetList(game.id),
        interactiveGames.sources()
      ]);
      setData(board);
      setAssets(shelf.assets || []);
      setSources(src.projects || []);
      setProjectId((prev) => prev || (src.projects || []).find((item) => item.shots > 0)?.id || (src.projects || [])[0]?.id || "");
      return board;
    } catch (error) {
      toastError(error);
      return null;
    }
  }, [game.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = data?.rows || [];

  /* 关 → 镜：同一关的多个场景连着排，镜号是「关序-镜序」 */
  const groups = useMemo<Group[]>(() => {
    const out: Group[] = [];
    for (const row of rows) {
      const last = out[out.length - 1];
      if (last && last.stage === row.stage) last.rows.push(row);
      else out.push({ stage: row.stage, index: out.length + 1, title: "", rows: [row] });
    }
    return out.map((group) => {
      const head = group.rows.find((row) => row.code === group.stage) || group.rows[0];
      const title = cleanStageTitle(head?.title || "") || `第 ${group.index} 关`;
      const ending = group.rows.every((row) => row.kind === "ending");
      return { ...group, title: ending && !/结局/.test(title) ? `结局 · ${title}` : title };
    });
  }, [rows]);

  const flat = useMemo(() => {
    const out: { row: IShotBoardRow; label: string; group: Group }[] = [];
    for (const group of groups) {
      group.rows.forEach((row, index) => out.push({ row, label: `${group.index}-${index + 1}`, group }));
    }
    return out;
  }, [groups]);

  const current = flat.find((item) => item.row.nodeId === selected) || flat[0] || null;
  const row = current?.row || null;

  useEffect(() => {
    if (!selected && flat[0]) setSelected(flat[0].row.nodeId);
  }, [flat, selected]);

  const promptOf = (item: IShotBoardRow) => drafts[item.nodeId] ?? item.prompt;
  const secondsOf = (item: IShotBoardRow) =>
    seconds[item.nodeId] ?? (item.dialogueSeconds && item.dialogueSeconds >= 3 ? Math.min(15, Math.round(item.dialogueSeconds)) : 6);

  const patchLocal = (nodeId: string, patch: Partial<IShotBoardRow>) => {
    setData((prev) => (prev ? { ...prev, rows: prev.rows.map((item) => (item.nodeId === nodeId ? { ...item, ...patch } : item)) } : prev));
  };

  const savePrompt = async (item: IShotBoardRow) => {
    const next = (drafts[item.nodeId] ?? item.prompt).trim();
    if (next === (item.prompt || "").trim()) return;
    try {
      await interactiveGames.patchNode(game.id, item.nodeId, { prompt: next });
      patchLocal(item.nodeId, { prompt: next });
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[item.nodeId];
        return copy;
      });
      toast(`「${item.code}」提示词已存`);
    } catch (error) {
      toastError(error);
    }
  };

  const saveDialogue = async (item: IShotBoardRow, value: string) => {
    if (value.trim() === (item.dialogue || "").trim()) return;
    try {
      await interactiveGames.patchNode(game.id, item.nodeId, { dialogue: value.trim() });
      patchLocal(item.nodeId, { dialogue: value.trim() });
      toast(`「${item.code}」台词已存`);
    } catch (error) {
      toastError(error);
    }
  };

  const generate = async (item: IShotBoardRow, mode: "image" | "video") => {
    const prompt = (drafts[item.nodeId] ?? item.prompt).trim();
    if (!prompt) {
      toastError("先写这一镜的提示词");
      return;
    }
    if (drafts[item.nodeId] !== undefined) {
      /* 有没存的改动，先落盘再跑，跑的和看到的才是同一版 */
      try {
        await interactiveGames.patchNode(game.id, item.nodeId, { prompt });
        patchLocal(item.nodeId, { prompt });
      } catch (error) {
        toastError(error);
        return;
      }
    }
    setBusy(`${item.nodeId}:${mode}`);
    try {
      const res = await interactiveGames.generateNode(game.id, item.nodeId, {
        mode,
        prompt,
        aspect: data?.aspect,
        seconds: mode === "video" ? secondsOf(item) : undefined,
        refs: item.refs.map((ref) => ref.rel)
      });
      const fresh = res.node;
      patchLocal(item.nodeId, {
        image: fresh?.media?.posterRel ? { rel: fresh.media.posterRel, url: res.poster?.url || item.image?.url || "" } : fresh?.media?.kind === "image" ? { rel: fresh.media.rel, url: res.media.url } : item.image,
        video: fresh?.media?.kind === "video" ? { rel: fresh.media.rel, url: res.media.url, durationMs: fresh.media.durationMs || 0 } : item.video,
        dialogueSeconds: Math.round((fresh?.media?.durationMs || 0) / 100) / 10
      });
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[item.nodeId];
        return copy;
      });
      await load();
      toast(`「${item.code}」${mode === "image" ? "定帧" : "片"}出来了`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  /** 补一批缺定帧的：传一组就只补这一关 */
  const batchImages = async (scope?: IShotBoardRow[]) => {
    const list = (scope || rows).filter((item) => item.kind !== "ending" && !item.image && (drafts[item.nodeId] ?? item.prompt).trim());
    if (!list.length) {
      toast("没有缺定帧的（或者缺提示词），不用出");
      return;
    }
    setQueue({ done: 0, total: list.length });
    for (let index = 0; index < list.length; index += 1) {
      setQueue({ done: index, total: list.length });
      await generate(list[index], "image");
    }
    setQueue(null);
    await load();
  };

  const addRef = async (item: IShotBoardRow, rel: string) => {
    if (!rel) return;
    if (item.refs.some((ref) => ref.rel === rel)) {
      toast("这张已经在参考图里了");
      return;
    }
    const next = [...item.refs.map((ref) => ref.rel), rel].slice(0, 8);
    try {
      await interactiveGames.patchNode(game.id, item.nodeId, { promptRefs: next });
      await load();
      toast(`「${item.code}」参考图 +1`);
    } catch (error) {
      toastError(error);
    }
  };

  const removeRef = async (item: IShotBoardRow, rel: string) => {
    try {
      await interactiveGames.patchNode(game.id, item.nodeId, { promptRefs: item.refs.filter((ref) => ref.rel !== rel).map((ref) => ref.rel) });
      await load();
    } catch (error) {
      toastError(error);
    }
  };

  const pull = async (item: IShotBoardRow) => {
    if (!item.linked) {
      toastError("这一镜还没绑短剧镜头，先绑或者用「一键串联」");
      return;
    }
    setBusy(`${item.nodeId}:pull`);
    try {
      const res = await interactiveGames.pullMedia(game.id, { nodeId: item.nodeId, what: "both", overwrite: true });
      toast(`「${item.code}」取了：${res.pulled[0]?.got?.join(" / ") || "没取到，短剧那边可能还没出"}`);
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const autofill = async () => {
    setBusy("autofill");
    try {
      const res = await interactiveGames.autofillRefs(game.id, {});
      await load();
      toast(res.note || `配上了 ${res.filled} 镜的参考图`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const wire = async () => {
    if (!projectId) {
      toastError("先选一个短剧项目");
      return;
    }
    setBusy("wire");
    try {
      const res = await interactiveGames.wireShots(game.id, { projectId, overwrite: false });
      await load();
      const miss = res.missing.length ? `，${res.missing.length} 镜缺片（${res.missing.slice(0, 3).map((item) => item.code).join("、")}…）` : "";
      toast(`串好了：绑 ${res.linked} 镜、取到 ${res.pulled.length} 镜的图 / 片${miss}`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const useOther = async (item: IShotBoardRow, fromNodeId: string) => {
    if (!fromNodeId) return;
    setBusy(`${item.nodeId}:use`);
    try {
      const res = await interactiveGames.useNodeShot(game.id, item.nodeId, fromNodeId);
      toast(`用「${res.from}」的画面换上了：${res.got}`);
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  /* 「下一处缺定帧 / 缺片」：点一下跳到那一镜，不用在树里找 */
  const jumpMissing = (what: "image" | "video") => {
    const start = Math.max(0, flat.findIndex((item) => item.row.nodeId === row?.nodeId));
    const order = [...flat.slice(start + 1), ...flat.slice(0, start + 1)];
    const hit = order.find((item) => item.row.kind !== "ending" && (what === "image" ? !item.row.image : !item.row.video));
    if (!hit) {
      toast(what === "image" ? "每一镜都有定帧了" : "每一镜都有片了");
      return;
    }
    setSelected(hit.row.nodeId);
  };

  if (!data) return <div className="gx-empty">正在读作品《{game.title}》的分镜编辑台…</div>;

  const totals = data.totals;
  const withImage = assets.filter((asset) => asset.coverRel);
  const pickedRefs = new Set((row?.refs || []).map((ref) => ref.rel));
  const otherSources = flat.filter((item) => item.row.nodeId !== row?.nodeId && (item.row.image || item.row.video));
  const imgBusy = row ? busy === `${row.nodeId}:image` : false;
  const vidBusy = row ? busy === `${row.nodeId}:video` : false;
  const pullBusy = row ? busy === `${row.nodeId}:pull` : false;

  return (
    <div className={`shots-layout gnv${narrow ? " narrow" : ""}${tight ? " tight" : ""}${tight && inspOpen ? " insp-on" : ""}`} ref={attachBox}>
      {/* ---- 左：作品 → 关 → 镜 ---- */}
      <div className="col">
        <div className="side-head">
          <div className="side-title">
            <span className="project-name" title={game.title}>
              {game.title}
            </span>
            <span className="tag mono">{data.aspect}</span>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            {targetBar}
          </div>
          <div className="row gnv-stats">
            <span>
              {totals.nodes} 镜 / {totals.stages} 关
            </span>
            <span>定帧 {totals.image}</span>
            <span>片 {totals.video}</span>
            <span>参考图 {totals.refs}</span>
          </div>
          <div className="row" style={{ marginTop: 6, flexWrap: "wrap", gap: 6 }}>
            <button className="btn sm" disabled={Boolean(busy)} onClick={() => void batchImages()} title="缺定帧的按顺序一张张出">
              {queue ? `出图 ${queue.done}/${queue.total}` : "全排定帧"}
            </button>
            <button className="btn sm" disabled={Boolean(busy)} onClick={() => void autofill()} title="提示词里提到的角色 / 场景 / 道具，自动把素材库那张图挂成参考图">
              <IconSpark size={12} /> {busy === "autofill" ? "配图中…" : "配参考图"}
            </button>
            <button className="btn sm" disabled={Boolean(busy)} onClick={() => void wire()} title="按顺序把每关绑到短剧镜头，再把图 / 片全取进作品">
              {busy === "wire" ? "串联中…" : "一键串联"}
            </button>
            <button className="btn sm" onClick={onOpenEditor} title="玩法、抉择、条件、结局判定都在互动编辑器里改">
              互动编辑器
            </button>
            <button className="btn sm ghost" onClick={() => void load()} title="重新读一遍分镜编辑台">
              <IconRefresh size={12} /> 刷新
            </button>
            {tight && (
              <button className="btn sm" onClick={() => setInspOpen((prev) => !prev)} title="主区窄的时候，预览和提示词用这个来回切">
                {inspOpen ? "回预览" : "提示词"}
              </button>
            )}
          </div>
          <select
            className="select"
            style={{ marginTop: 6 }}
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            title="串联到哪一个短剧项目"
          >
            <option value="">串联到短剧项目…</option>
            {sources.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}（{item.shots} 镜）
              </option>
            ))}
          </select>
          <div className="row gnv-stats" style={{ marginTop: 6 }}>
            <span>素材 {data.withImage}/{data.assets} 有图</span>
            <span>缺定帧 {totals.nodes - totals.image}</span>
            <span>缺片 {totals.nodes - totals.video}</span>
          </div>
        </div>

        <div className="pane-body">
          <div className="tree">
            {groups.map((group) => {
              const open = closed[group.stage] !== true;
              const missing = group.rows.filter((item) => item.kind !== "ending" && !item.image).length;
              return (
                <div className="chapter" key={group.stage}>
                  <div className={`chapter-head${open ? " open" : ""}`} onClick={() => setClosed((prev) => ({ ...prev, [group.stage]: open }))}>
                    <span className="caret">▶</span>
                    <span className="gnv-gno mono">第{group.index}关</span>
                    <span className="cname">{group.title}</span>
                    <span className="count mono">{group.rows.length}</span>
                    <button
                      className="btn ghost sm"
                      title={`补这一关缺的定帧（${missing} 个）`}
                      disabled={!missing || Boolean(busy)}
                      onClick={(event) => {
                        event.stopPropagation();
                        void batchImages(group.rows);
                      }}
                    >
                      <IconPlay size={11} />
                    </button>
                    <button
                      className="btn ghost sm"
                      title="去互动编辑器改这一关的玩法 / 抉择"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenNode(group.rows[0].nodeId);
                      }}
                    >
                      <IconBranch size={11} />
                    </button>
                  </div>
                  {open &&
                    group.rows.map((item, index) => {
                      const label = `${group.index}-${index + 1}`;
                      return (
                        <div
                          key={item.nodeId}
                          className={`shot-item${item.nodeId === row?.nodeId ? " active" : ""}`}
                          onClick={() => setSelected(item.nodeId)}
                          title={item.title}
                        >
                          <span className="no mono">{label}</span>
                          <span className="t">{item.title || "未命名镜头"}</span>
                          <span className={`dot${item.video ? " final" : item.image ? " preview" : ""}`} />
                        </div>
                      );
                    })}
                  {open && !group.rows.length && (
                    <div style={{ padding: "4px 10px 8px 40px", fontSize: 11.5, color: "var(--faint)" }}>这一关还没有镜头</div>
                  )}
                </div>
              );
            })}
            {!groups.length && (
              <div className="empty" style={{ height: "auto", padding: "30px 16px" }}>
                <strong>还没有镜头</strong>
                <span>去互动编辑器里加节点，或者从文件建作品</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ---- 中：预览 + 生产 ---- */}
      <div className="col">
        {row && current ? (
          <div className="stage">
            <div className="stage-head">
              <h3>
                {current.label} {row.title || "未命名镜头"}
              </h3>
              <span className="tag">{KIND_LABEL[row.kind] || row.kind}</span>
              {row.isStart && <span className="tag accent">起点</span>}
              <span className="spacer" />
              <span className="mono gnv-state">
                {row.video ? `有片 ${(row.video.durationMs / 1000).toFixed(1)}s` : row.image ? "只有定帧" : "空画面"} · 短剧 {row.shotLabel || "未绑"}
              </span>
            </div>
            <div className="stage-body">
              <div className="frame">
                {row.video?.url ? (
                  <video key={row.video.rel} src={row.video.url} poster={row.image?.url} controls preload="metadata" />
                ) : row.image?.url ? (
                  <img src={row.image.url} alt={row.title} />
                ) : (
                  <div className="placeholder">
                    <IconFilm size={26} />
                    <strong>这一镜还没有画面</strong>
                    <span>先在右边写提示词，再点下面「出定帧」，或者从短剧那边取</span>
                  </div>
                )}
                {(imgBusy || vidBusy) && (
                  <div className="gnv-mask">{imgBusy ? "出定帧…（约 40–60 秒）" : "出片中…"}</div>
                )}
              </div>
            </div>
            <div className="stage-foot">
              <button className="btn primary sm" disabled={Boolean(busy) || row.kind === "ending"} onClick={() => void generate(row, "image")}>
                {imgBusy ? "出定帧…" : "出定帧"}
              </button>
              <button className="btn sm" disabled={Boolean(busy) || row.kind === "ending"} onClick={() => void generate(row, "video")}>
                {vidBusy ? "出片中…" : "出片"}
              </button>
              <span className="label" style={{ margin: 0 }}>
                时长
              </span>
              <input
                className="inp num"
                type="number"
                min={3}
                max={15}
                value={secondsOf(row)}
                title="这一镜多少秒：按内容定，3–15 秒"
                onChange={(event) => setSeconds((prev) => ({ ...prev, [row.nodeId]: Math.max(3, Math.min(15, Number(event.target.value) || 3)) }))}
              />
              <span className="mono" style={{ fontSize: 11, color: "var(--faint)" }}>
                s（按内容定，3–15）
              </span>
              <span className="spacer" />
              <button className="btn ghost sm" disabled={Boolean(busy) || !row.linked} onClick={() => void pull(row)} title="把这一镜绑的短剧镜头的图 / 片取进来">
                {pullBusy ? "取中…" : "从短剧取"}
              </button>
              <button className="btn ghost sm" onClick={() => onOpenNode(row.nodeId)}>
                去编辑器
              </button>
            </div>
            <div className="stage-mats">
              <div className="stage-mats-head">
                <span>参考图</span>
                <span className="mono">{row.refs.length}/8</span>
                <span className="spacer" />
                <button className="btn tiny ghost" onClick={() => setMatOpen(true)} disabled={!withImage.length}>
                  <IconPlus size={11} /> 从素材库加图
                </button>
              </div>
              <div className="stage-mats-row">
                {row.refs.map((ref, index) => (
                  <figure className="sm-card" key={ref.rel} title={ref.rel}>
                    <div className="sm-img">
                      <img src={ref.url} alt={ref.name} />
                      <button className="sm-del" title="从参考图里去掉" onClick={() => void removeRef(row, ref.rel)}>
                        ×
                      </button>
                    </div>
                    <figcaption>
                      <span>{ref.name}</span>
                      <span className="mono">{index + 1}</span>
                    </figcaption>
                  </figure>
                ))}
                <figure className="sm-card missing" style={{ cursor: "pointer" }} onClick={() => setMatOpen(true)}>
                  <div className="sm-img">
                    <IconPlus size={18} />
                  </div>
                  <figcaption>
                    <span>加一张</span>
                  </figcaption>
                </figure>
              </div>
            </div>
          </div>
        ) : (
          <div className="empty">
            <IconFilm size={26} />
            <strong>左边选一个镜头</strong>
            <span>或者先去互动编辑器里加节点</span>
          </div>
        )}
      </div>

      {/* ---- 右：提示词 / 剧情 / 绑定 ---- */}
      <div className="col gnv-insp">
        {row ? (
          <div className="insp-rest">
            <div className="insp-section">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span className="mono" style={{ fontSize: 11.5 }}>
                  {current?.label} · 第 {current?.group.index} 关
                </span>
                <button className="btn tiny ghost" onClick={() => jumpMissing("image")} title="跳到下一处缺定帧的镜头">
                  下一个缺定帧
                </button>
                <button className="btn tiny ghost" onClick={() => jumpMissing("video")} title="跳到下一处缺片的镜头">
                  下一个缺片
                </button>
              </div>
              <div className="row" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                <span className="tag">{KIND_LABEL[row.kind] || row.kind}</span>
                {row.isStart && <span className="tag accent">起点</span>}
                {row.nextTitle && <span className="tag">→ {row.nextTitle}</span>}
                {row.choices > 0 && <span className="tag warn">{row.choices} 条抉择</span>}
              </div>
              {row.gameplay && <p className="hint" style={{ marginTop: 8 }}>玩法：{row.gameplay}</p>}
              {row.note && <p className="hint">画面：{row.note}</p>}
            </div>

            <div className="insp-section grow">
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <span className="label" style={{ margin: 0 }}>
                  提示词（投给出图 / 出片）
                </span>
                <span className="mono" style={{ fontSize: 11, color: "var(--faint)" }}>
                  {promptOf(row).trim().length} 字
                </span>
              </div>
              <div className="prompt-wrap">
                <textarea
                  className="prompt-area"
                  value={promptOf(row)}
                  placeholder="这一镜的画面怎么写就怎么投。参考图按 <Picture 1..N> 对应下面那排图。"
                  onChange={(event) => setDrafts((prev) => ({ ...prev, [row.nodeId]: event.target.value }))}
                  onBlur={() => void savePrompt(row)}
                />
              </div>
            </div>

            <div className="insp-section">
              <span className="label">台词 / 字幕</span>
              <textarea
                className="textarea"
                rows={2}
                defaultValue={row.dialogue}
                key={`${row.nodeId}-dlg`}
                placeholder="这一镜的台词或旁白（不影响出图，只给播放器用）"
                onBlur={(event) => void saveDialogue(row, event.target.value)}
              />
              {row.choiceLabels.length > 0 && (
                <div className="row" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                  {row.choiceLabels.map((label) => (
                    <span className="tag" key={label}>
                      {label}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="insp-section">
              <span className="label">画面来源</span>
              <select
                className="select"
                value=""
                disabled={Boolean(busy)}
                onChange={(event) => {
                  const from = event.target.value;
                  event.target.value = "";
                  void useOther(row, from);
                }}
                title="同一关的支线常常是同一个场景：直接拿另一镜的画面，不用重复出"
              >
                <option value="">从别的镜搬画面…</option>
                {otherSources.map((item) => (
                  <option key={item.row.nodeId} value={item.row.nodeId}>
                    {item.label} {item.row.title} · {item.row.video ? "有片" : "有图"}
                  </option>
                ))}
              </select>
              <p className="hint" style={{ marginTop: 6 }}>
                同一关多场景时，先出主镜，支线直接搬画面。
              </p>
            </div>

            <div className="insp-section">
              <span className="label">短剧镜头（短剧那边做完，这里取）</span>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <span className={`tag${row.linked ? " ok" : " warn"}`}>{row.shotLabel || "还没绑短剧镜头"}</span>
              </div>
              <div className="row" style={{ marginTop: 8, gap: 6 }}>
                <button className="btn tiny" disabled={Boolean(busy) || !row.linked} onClick={() => void pull(row)}>
                  取图 / 取片
                </button>
                <button className="btn tiny ghost" onClick={onOpenEditor}>
                  在编辑器里绑
                </button>
              </div>
            </div>

            <div className="insp-section">
              <span className="label">素材库</span>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <span className="tag">
                  角色 / 场景 / 道具 {data.withImage}/{data.assets} 有图
                </span>
                <button className="btn tiny ghost" onClick={onOpenEditor}>
                  打开素材库
                </button>
              </div>
              <p className="hint" style={{ marginTop: 6 }}>
                素材库出完图，点「配参考图」就按提示词里提到的人 / 景 / 道具自动挂上。
              </p>
            </div>
          </div>
        ) : (
          <div className="empty">选中镜头后在这里写提示词</div>
        )}
      </div>

      {matOpen && row && (
        <div className="overlay" onClick={() => setMatOpen(false)}>
          <div className="modal wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <h3>从素材库挑参考图</h3>
              <div className="spacer" />
              <span style={{ fontSize: 11.5, color: "var(--faint)" }}>挑中的会挂到「{current?.label}」的参考图上</span>
            </div>
            <div className="modal-body">
              <div className="mat-pick-grid">
                {withImage.map((asset) => (
                  <button
                    key={asset.id}
                    className={`mat-pick${pickedRefs.has(asset.coverRel) ? " on" : ""}`}
                    title={asset.prompt || asset.name}
                    disabled={pickedRefs.has(asset.coverRel)}
                    onClick={() => {
                      void addRef(row, asset.coverRel);
                      setMatOpen(false);
                    }}
                  >
                    <span className="mp-img">
                      <img src={asset.coverUrl || ""} alt={asset.name} />
                    </span>
                    <span className="mp-name">{asset.name}</span>
                    <span className="mono">{ASSET_TYPE_LABEL[asset.type] || asset.type}</span>
                  </button>
                ))}
                {!withImage.length && <div className="gx-empty">素材库里还没有图，先去素材库出图</div>}
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setMatOpen(false)}>
                关闭
              </button>
              <div className="spacer" />
              <button
                className="btn"
                onClick={() => {
                  setMatOpen(false);
                  void autofill();
                }}
              >
                <IconSpark size={12} /> 按素材自动配
              </button>
            </div>
          </div>
        </div>
      )}

      {queue && (
        <div className="gnv-queue">
          <IconLayers size={12} /> 出定帧 {queue.done}/{queue.total}
        </div>
      )}
    </div>
  );
}
