import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { interactiveGames } from "../api";
import { toast, toastError } from "../toast";
import type { GameAsset, InteractiveGame, InteractiveSource, IShotBoard, IShotBoardRow } from "../types";
import { IconFilm, IconRefresh, IconSpark } from "../icons";
import "../interactive-hub.css";

const KIND_LABEL: Record<string, string> = {
  scene: "剧情",
  qte: "限时 QTE",
  explore: "移动探索",
  drag: "道具解谜",
  ending: "结局"
};

type Filter = "all" | "film" | "noimage" | "novideo" | "ending";

/**
 * 互动影游作品的「分镜台」：按播放顺序（起点 → 默认出口 → 支线）把每一镜列成一行，
 * 和短剧分镜台一个生产逻辑——提示词、参考图、定帧、片、时长、绑了哪条短剧镜头都在这一行里，
 * 出图 / 出片 / 配参考图 / 从短剧取图取片都在这条流水线上做完。
 */
export function GameNodesView({
  game,
  onOpenNode,
  onOpenEditor
}: {
  game: InteractiveGame;
  onOpenNode: (nodeId: string) => void;
  onOpenEditor: () => void;
}) {
  const [data, setData] = useState<IShotBoard | null>(null);
  const [assets, setAssets] = useState<GameAsset[]>([]);
  const [sources, setSources] = useState<InteractiveSource[]>([]);
  const [projectId, setProjectId] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [seconds, setSeconds] = useState<Record<string, number>>({});
  const [refPicker, setRefPicker] = useState("");
  const [queue, setQueue] = useState<{ done: number; total: number } | null>(null);
  /* 右侧副驾一展开，主区就只剩五百多：窄的时候把「去编辑器」收进信息区，别让四列挤成一团 */
  const [narrow, setNarrow] = useState(false);
  const obsRef = useRef<ResizeObserver | null>(null);
  const attachWrap = useCallback((node: HTMLDivElement | null) => {
    obsRef.current?.disconnect();
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 1000));
    observer.observe(node);
    obsRef.current = observer;
  }, []);
  const stopRef = useRef(false);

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
    } catch (error) {
      toastError(error);
    }
  }, [game.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = data?.rows || [];
  const shown = useMemo(() => {
    if (filter === "ending") return rows.filter((row) => row.kind === "ending");
    if (filter === "film") return rows.filter((row) => row.kind !== "ending");
    if (filter === "noimage") return rows.filter((row) => row.kind !== "ending" && !row.image);
    if (filter === "novideo") return rows.filter((row) => row.kind !== "ending" && !row.video);
    return rows;
  }, [rows, filter]);

  const promptOf = (row: IShotBoardRow) => drafts[row.nodeId] ?? row.prompt;
  const secondsOf = (row: IShotBoardRow) => seconds[row.nodeId] ?? (row.dialogueSeconds && row.dialogueSeconds >= 3 ? Math.min(15, Math.round(row.dialogueSeconds)) : 6);

  const patchLocal = (nodeId: string, patch: Partial<IShotBoardRow>) => {
    setData((prev) =>
      prev ? { ...prev, rows: prev.rows.map((row) => (row.nodeId === nodeId ? { ...row, ...patch } : row)) } : prev
    );
  };

  const savePrompt = async (row: IShotBoardRow) => {
    const next = (drafts[row.nodeId] ?? row.prompt).trim();
    if (next === (row.prompt || "").trim()) return;
    try {
      await interactiveGames.patchNode(game.id, row.nodeId, { prompt: next });
      patchLocal(row.nodeId, { prompt: next });
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[row.nodeId];
        return copy;
      });
      toast(`「${row.code}」提示词已存`);
    } catch (error) {
      toastError(error);
    }
  };

  const generate = async (row: IShotBoardRow, mode: "image" | "video") => {
    const prompt = promptOf(row).trim();
    if (!prompt) {
      toastError("先写这一镜的提示词");
      return;
    }
    setBusy(`${row.nodeId}:${mode}`);
    try {
      const res = await interactiveGames.generateNode(game.id, row.nodeId, {
        mode,
        prompt,
        aspect: data?.aspect,
        seconds: mode === "video" ? secondsOf(row) : undefined,
        refs: row.refs.map((ref) => ref.rel)
      });
      const fresh = res.node;
      patchLocal(row.nodeId, {
        prompt,
        image: fresh?.media?.posterRel ? { rel: fresh.media.posterRel, url: "" } : fresh?.media?.kind === "image" ? { rel: fresh.media.rel, url: res.media.url } : row.image,
        video: fresh?.media?.kind === "video" ? { rel: fresh.media.rel, url: res.media.url, durationMs: fresh.media.durationMs || 0 } : row.video,
        dialogueSeconds: Math.round((fresh?.media?.durationMs || 0) / 100) / 10
      });
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[row.nodeId];
        return copy;
      });
      await load();
      toast(`「${row.code}」${mode === "image" ? "定帧" : "片"}出来了`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const batchImages = async () => {
    const list = rows.filter((row) => row.kind !== "ending" && !row.image && promptOf(row).trim());
    if (!list.length) {
      toast("没有缺定帧的（或者缺提示词），不用出");
      return;
    }
    stopRef.current = false;
    setQueue({ done: 0, total: list.length });
    for (let index = 0; index < list.length; index += 1) {
      if (stopRef.current) break;
      const row = list[index];
      setQueue({ done: index, total: list.length });
      try {
        await generate(row, "image");
      } catch {
        /* generate 里已经 toast 过了 */
      }
    }
    setQueue(null);
    await load();
  };

  const addRef = async (row: IShotBoardRow, rel: string) => {
    if (!rel) return;
    if (row.refs.some((ref) => ref.rel === rel)) {
      toast("这张已经在参考图里了");
      return;
    }
    const next = [...row.refs.map((ref) => ref.rel), rel].slice(0, 8);
    try {
      await interactiveGames.patchNode(game.id, row.nodeId, { promptRefs: next });
      await load();
      toast(`「${row.code}」参考图 +1`);
    } catch (error) {
      toastError(error);
    }
  };

  const removeRef = async (row: IShotBoardRow, rel: string) => {
    try {
      await interactiveGames.patchNode(game.id, row.nodeId, { promptRefs: row.refs.filter((ref) => ref.rel !== rel).map((ref) => ref.rel) });
      await load();
    } catch (error) {
      toastError(error);
    }
  };

  const pull = async (row: IShotBoardRow) => {
    if (!row.linked) {
      toastError("这一镜还没绑短剧镜头，先绑或者用「一键串联」");
      return;
    }
    setBusy(`${row.nodeId}:pull`);
    try {
      const res = await interactiveGames.pullMedia(game.id, { nodeId: row.nodeId, what: "both", overwrite: true });
      const got = res.pulled[0]?.got?.join(" / ") || "没取到，短剧那边可能还没出";
      await load();
      toast(`「${row.code}」取了：${got}`);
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

  const withImage = assets.filter((asset) => asset.coverRel);
  const refOptions = (row: IShotBoardRow) =>
    withImage.filter((asset) => !row.refs.some((ref) => ref.rel === asset.coverRel));

  if (!data) return <div className="gx-empty">正在读作品《{game.title}》的分镜台…</div>;

  const totals = data.totals;
  const filmRows = rows.filter((row) => row.kind !== "ending");

  return (
    <div className={`gx-wrap sb-wrap${narrow ? " sb-narrow" : ""}`} ref={attachWrap}>
      <div className="gx-head">
        <div className="gx-head-main">
          <h2 className="gx-title">分镜台 · {game.title}</h2>
          <div className="gx-sub">
            <span className="gx-chip">
              <IconFilm size={12} /> 互动影游 · 按播放顺序
            </span>
            <span>{data.aspect}</span>
            <span>
              {totals.nodes} 镜 / {totals.stages} 关
            </span>
            <span>
              定帧 {totals.image}/{totals.nodes}
            </span>
            <span>
              片 {totals.video}/{totals.nodes}
            </span>
            <span>
              提示词 {totals.prompt}/{totals.nodes}
            </span>
            <span>
              参考图 {totals.refs}/{totals.nodes}
            </span>
            <span>
              绑短剧 {totals.linked}/{totals.nodes}
            </span>
            <span>{totals.endings} 结局</span>
          </div>
        </div>
        <span className="gx-spacer" />
        <button className="btn ghost sm" onClick={() => void load()} disabled={Boolean(busy)}>
          <IconRefresh size={13} /> 刷新
        </button>
        <button className="btn ghost sm" onClick={() => void autofill()} disabled={Boolean(busy)} title="提示词里提到的角色 / 场景 / 道具，自动把素材库那张图挂成参考图">
          <IconSpark size={13} /> {busy === "autofill" ? "配参考图中…" : "按素材配参考图"}
        </button>
        <button className="btn ghost sm" onClick={() => void batchImages()} disabled={Boolean(busy) || Boolean(queue)} title="缺定帧的按顺序一张张出">
          {queue ? `出图中 ${queue.done}/${queue.total}` : "补齐缺的定帧"}
        </button>
        <button className="btn primary sm" onClick={() => void wire()} disabled={Boolean(busy)} title="按顺序把每关绑到短剧镜头，再把图 / 片全取进作品">
          {busy === "wire" ? "串联中…" : "一键串联"}
        </button>
        <button className="btn sm" onClick={onOpenEditor}>
          打开互动编辑器
        </button>
      </div>

      <div className="sb-bar">
        <div className="gx-filters">
          {(
            [
              ["all", `全部 ${rows.length}`],
              ["film", `正片 ${filmRows.length}`],
              ["noimage", `缺定帧 ${filmRows.filter((row) => !row.image).length}`],
              ["novideo", `缺片 ${filmRows.filter((row) => !row.video).length}`],
              ["ending", `结局 ${rows.length - filmRows.length}`]
            ] as const
          ).map(([key, label]) => (
            <button key={key} className={`gx-filter${filter === key ? " on" : ""}`} onClick={() => setFilter(key)}>
              {label}
            </button>
          ))}
        </div>
        <span className="gx-spacer" />
        <span className="sb-hint">素材 {data.withImage}/{data.assets} 有图</span>
        <select className="iv-gen-pick" value={projectId} onChange={(event) => setProjectId(event.target.value)} title="串联到哪一个短剧项目">
          <option value="">选短剧项目…</option>
          {sources.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}（{item.shots} 镜）
            </option>
          ))}
        </select>
      </div>

      <div className="sb-list">
        {shown.map((row) => {
          const prev = shown[shown.indexOf(row) - 1];
          const newStage = !prev || prev.stage !== row.stage;
          const refsOpen = refPicker === row.nodeId;
          const imgBusy = busy === `${row.nodeId}:image`;
          const vidBusy = busy === `${row.nodeId}:video`;
          const pullBusy = busy === `${row.nodeId}:pull`;
          return (
            <div className="sb-group" key={row.nodeId}>
              {newStage && filter !== "noimage" && filter !== "novideo" && (
                <div className="sb-stage">
                  关卡 {row.stage}
                  {row.kind === "ending" && <i className="gx-badge end">结局</i>}
                  {row.isStart && <i className="gx-badge start">起点</i>}
                </div>
              )}
              <div className={`sb-row${row.kind === "ending" ? " is-ending" : ""}`}>
                <div className="sb-no">
                  <b>{row.order}</b>
                  <span>{row.code}</span>
                </div>

                <div className="sb-shot">
                  <div className={`sb-thumb sb-${data.aspect === "9:16" ? "v" : "h"}`}>
                    {row.image ? (
                      <img src={row.image.url} alt={row.title} />
                    ) : (
                      <div className="sb-thumb-empty">未出定帧</div>
                    )}
                    {row.video && <i className="sb-badge film">有片 {row.dialogueSeconds || Math.round((row.video.durationMs || 0) / 1000)}s</i>}
                    {(imgBusy || vidBusy) && <div className="sb-thumb-busy">{imgBusy ? "出定帧…" : "出片中…"}</div>}
                  </div>
                  <div className="sb-acts">
                    <button className="btn xs" onClick={() => void generate(row, "image")} disabled={Boolean(busy) || row.kind === "ending"}>
                      出定帧
                    </button>
                    <button className="btn xs" onClick={() => void generate(row, "video")} disabled={Boolean(busy) || row.kind === "ending"}>
                      出片
                    </button>
                    <span className="sb-sec">
                      <input
                        type="number"
                        min={3}
                        max={15}
                        value={secondsOf(row)}
                        onChange={(event) => setSeconds((prev) => ({ ...prev, [row.nodeId]: Math.max(3, Math.min(15, Number(event.target.value) || 3)) }))}
                        title="这一镜多少秒（3–15）"
                      />
                      s
                    </span>
                    <button className="btn xs ghost" onClick={() => void pull(row)} disabled={Boolean(busy) || !row.linked}>
                      {pullBusy ? "取中…" : "从短剧取"}
                    </button>
                  </div>
                </div>

                <div className="sb-info">
                  <div className="sb-title">
                    <b>{row.title || "（没写标题）"}</b>
                    <i className={`sb-kind k-${row.kind}`}>{KIND_LABEL[row.kind] || row.kind}</i>
                    {row.isStart && <i className="gx-badge start">起点</i>}
                    {row.nextTitle && <span className="sb-next">→ {row.nextTitle}</span>}
                  </div>
                  {row.dialogue && <div className="sb-line">「{row.dialogue}」</div>}
                  {row.gameplay && <div className="sb-game">玩法：{row.gameplay}</div>}
                  {row.choices > 0 && (
                    <div className="sb-choices">
                      {row.choices} 条抉择：{row.choiceLabels.join(" / ")}
                    </div>
                  )}
                  <textarea
                    className="sb-prompt"
                    value={promptOf(row)}
                    placeholder="这一镜的提示词（投给出图 / 出片模型的正文）"
                    onChange={(event) => setDrafts((prev) => ({ ...prev, [row.nodeId]: event.target.value }))}
                    onBlur={() => void savePrompt(row)}
                    rows={3}
                  />
                  <div className="sb-refs">
                    {row.refs.map((ref) => (
                      <span className={`sb-ref${ref.type ? ` t-${ref.type}` : ""}`} key={ref.rel} title={ref.rel}>
                        {ref.name}
                        <button onClick={() => void removeRef(row, ref.rel)}>×</button>
                      </span>
                    ))}
                    <button className="sb-add-ref" onClick={() => setRefPicker(refsOpen ? "" : row.nodeId)} disabled={!withImage.length}>
                      + 参考图
                    </button>
                    {refsOpen && (
                      <div className="sb-pop">
                        {refOptions(row).length ? (
                          refOptions(row).map((asset) => (
                            <button
                              key={asset.id}
                              onClick={() => {
                                void addRef(row, asset.coverRel);
                                setRefPicker("");
                              }}
                              title={asset.prompt}
                            >
                              <img src={asset.coverUrl || ""} alt={asset.name} />
                              <span>{asset.name}</span>
                            </button>
                          ))
                        ) : (
                          <span className="sb-dim">素材库没有可用的图了</span>
                        )}
                      </div>
                    )}
                    {row.linked && <span className="sb-link" title={row.shotLabel}>短剧：{row.shotLabel || "已绑"}</span>}
                    {narrow && (
                      <button className="btn ghost xs sb-inline-open" onClick={() => onOpenNode(row.nodeId)}>
                        去编辑器改玩法 / 台词
                      </button>
                    )}
                  </div>
                </div>

                <div className="sb-tail">
                  {!narrow && (
                    <button className="btn ghost xs" onClick={() => onOpenNode(row.nodeId)}>
                      去编辑器
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {!shown.length && <div className="gx-empty">这一类还没有镜头。</div>}
      </div>
    </div>
  );
}
