import { useCallback, useEffect, useState } from "react";
import { api, mediaUrl } from "../api";
import { toast, toastError } from "../toast";
import type { Chapter, Job, MediaRef, MergeSource, Project, Shot } from "../types";
import { IconDownload, IconPlay, IconFilm, IconRefresh, IconSpark } from "../icons";

interface Props {
  project: Project;
  setProject: (project: Project) => void;
  jobs: Job[];
}

/** 生产台勾选的一格产物 */
type Pick = { key: string; shotId: string; source: MergeSource; label: string };

const SOURCE_LABEL: Record<MergeSource, string> = { preview: "预览", final: "成品", upscale: "二采" };

function refOf(shot: Shot, source: MergeSource): MediaRef | null {
  return (shot[source] as MediaRef | null | undefined) || null;
}

/** 全集连播的一条：一条镜头里挑出来的那版产物 */
type ShowClip = { key: string; label: string; rel: string; source: MergeSource };

/** 全集连播取哪一版：best = 每镜成品 → 二采 → 预览取最好的一条 */
type ShowMode = "best" | "preview" | "final" | "upscale";

const SHOW_MODE_LABEL: Record<ShowMode, string> = {
  best: "自动（成品优先）",
  preview: "只看预览",
  final: "只看成品",
  upscale: "只看二采"
};

/** 本章按镜号取产物；mode=best 时每镜取最好的一条，其余只取指定版本，不合成 */
function clipsOf(chapter: Chapter, mode: ShowMode): ShowClip[] {
  const order: MergeSource[] = mode === "best" ? ["final", "upscale", "preview"] : [mode];
  const clips: ShowClip[] = [];
  for (const shot of chapter.shots) {
    const source = order.find((s) => Boolean(refOf(shot, s)?.rel));
    const ref = source ? refOf(shot, source) : null;
    if (!source || !ref?.rel) continue;
    clips.push({
      key: `${shot.id}:${source}`,
      label: `${shot.no}. ${shot.title || "未命名"}`,
      rel: ref.rel,
      source
    });
  }
  return clips;
}

/** 格子上那行小字：时长 · 分辨率 */
function refHint(ref: MediaRef): string {
  const sec = ref.length ? Math.round((ref.length / 24) * 10) / 10 : 0;
  const size = ref.width && ref.height ? `${ref.width}×${ref.height}` : "";
  return [sec ? `${sec}s` : "", size].filter(Boolean).join(" · ") || "已出片";
}

export function StudioView({ project, setProject, jobs }: Props) {
  const [busy, setBusy] = useState("");
  /** 出片引擎：只有 tela 一条链路 */
  const engine = "tela";

  // 产物可能是在分镜台、3D 导演台里跑出来的，进这一栏和窗口回焦时都对一次账
  const reload = useCallback(async () => {
    try {
      const data = await api.getProject(project.id);
      setProject(data.project);
    } catch {
      /* 刷新失败不弹错，用户还能手动点刷新 */
    }
  }, [project.id, setProject]);

  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);

  const produceChapter = useCallback(
    async (chapterId: string, onlyMissing: boolean) => {
      setBusy(`p:${chapterId}`);
      try {
        const data = await api.produceChapter(project.id, chapterId, { onlyMissing, engine });
        toast(
          data.jobs.length
            ? `已入队 ${data.jobs.length} 个生产任务`
            : "这一章没有需要生产的镜头"
        );
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id]
  );

  const concatChapter = useCallback(
    async (chapterId: string) => {
      setBusy(`c:${chapterId}`);
      try {
        const data = await api.concatChapter(project.id, chapterId);
        const fresh = await api.getProject(project.id);
        setProject(fresh.project);
        const parts = [
          data.sources?.final ? `成品 ${data.sources.final}` : "",
          data.sources?.upscale ? `二采 ${data.sources.upscale}` : "",
          data.sources?.preview ? `预览 ${data.sources.preview}` : ""
        ].filter(Boolean);
        toast(parts.length ? `整集已合成：${parts.join(" · ")}` : "整集已合成");
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id, setProject]
  );

  const upscaleChapter = useCallback(
    async (chapterId: string) => {
      setBusy(`u:${chapterId}`);
      try {
        const data = await api.upscaleChapter(project.id, chapterId, { onlyMissing: true });
        toast(
          data.jobs.length
            ? `已排上 ${data.jobs.length} 个超分任务` + (data.noVideo ? `（${data.noVideo} 个还没片）` : "")
            : "这一章没有需要超分的镜头"
        );
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id]
  );

  const [picks, setPicks] = useState<Pick[]>([]);
  const [merging, setMerging] = useState(false);

  // 项目刷新后，把已经不存在的产物从勾选里摘掉
  useEffect(() => {
    setPicks((prev) =>
      prev.filter((pick) => {
        for (const chapter of project.chapters) {
          const shot = chapter.shots.find((s) => s.id === pick.shotId);
          if (shot) return Boolean(refOf(shot, pick.source)?.rel);
        }
        return false;
      })
    );
  }, [project]);

  const togglePick = useCallback((shot: Shot, source: MergeSource, label: string) => {
    const key = `${shot.id}:${source}`;
    setPicks((prev) =>
      prev.some((p) => p.key === key)
        ? prev.filter((p) => p.key !== key)
        : [...prev, { key, shotId: shot.id, source, label }]
    );
  }, []);

  const upscaleOne = useCallback(
    async (shot: Shot) => {
      // 二采放大：成品优先，没成品用预览，固定走超分槽
      const source = shot.final?.rel ? "final" : shot.preview?.rel ? "preview" : "";
      if (!source) {
        toast("这条还没有片，先出片再放大");
        return;
      }
      try {
        await api.upscaleShot(project.id, shot.id, { source });
        toast(`已排上二采放大（用${source === "final" ? "成品" : "预览"}）`);
      } catch (error) {
        toastError(error);
      }
    },
    [project.id]
  );

  const doMerge = useCallback(async () => {
    if (picks.length < 2 || merging) return;
    setMerging(true);
    try {
      const data = await api.mergeShots(
        project.id,
        picks.map((p) => ({ shotId: p.shotId, source: p.source }))
      );
      const fresh = await api.getProject(project.id);
      setProject(fresh.project);
      setPicks([]);
      toast(`已合并 ${data.merge.shots} 条 → ${data.merge.file}`);
    } catch (error) {
      toastError(error);
    } finally {
      setMerging(false);
    }
  }, [merging, picks, project.id, setProject]);

  /** 全集连播：弹层里按镜号一条接一条播，不用先合成整集；可以切「只看预览」等版本 */
  const [showing, setShowing] = useState<{ title: string; chapter: Chapter } | null>(null);
  const [showMode, setShowMode] = useState<ShowMode>("best");
  const [showAt, setShowAt] = useState(0);
  const showClips = showing ? clipsOf(showing.chapter, showMode) : [];
  const showClip = showClips[showAt] || null;

  const playChapter = useCallback((chapter: Chapter) => {
    if (!clipsOf(chapter, "best").length) {
      toast("这一章还没有任何片，先去生产");
      return;
    }
    setShowing({ title: chapter.title, chapter });
    setShowMode("best");
    setShowAt(0);
  }, []);

  const deleteMerge = useCallback(
    async (mergeId: string) => {
      try {
        await api.deleteMerge(project.id, mergeId);
        const fresh = await api.getProject(project.id);
        setProject(fresh.project);
        toast("合并片已删除");
      } catch (error) {
        toastError(error);
      }
    },
    [project.id, setProject]
  );

  const merges = project.merges || [];
  const shotBusy = (shotId: string) =>
    jobs.some(
      (j) =>
        j.shotId === shotId &&
        j.kind === "upscale" &&
        (j.status === "running" || j.status === "queued")
    );

  const myJobs = jobs.filter((j) => j.projectId === project.id);
  const pending = myJobs.filter((j) => j.status === "running" || j.status === "queued").length;

  const cancelOne = async (job: Job) => {
    try {
      await api.cancelJob(job.id);
      toast(`已取消：${job.label || job.shotLabel || job.workflowKey}`);
    } catch (error) {
      toastError(error);
    }
  };
  const totalShots = project.chapters.reduce((n, c) => n + c.shots.length, 0);
  const doneShots = project.chapters.reduce((n, c) => n + c.shots.filter((s) => s.final).length, 0);

  return (
    <div className="produce-layout">
      <div className="col" style={{ overflow: "auto", minHeight: 0 }}>
        <div className="pane-head">
          <h3>
            <IconFilm size={14} /> 节点产出
          </h3>
          <span className="spacer" />
          <span className="label mono">
            成品 {doneShots}/{totalShots} · 二采{" "}
            {project.chapters.reduce((n, c) => n + c.shots.filter((s) => s.upscale?.rel).length, 0)}
          </span>
          <button className="btn ghost sm" onClick={() => void reload()} title="重新读一次项目产物（别的栏目刚跑完也能立刻看到）">
            <IconRefresh size={13} /> 刷新
          </button>
        </div>

        <div className="label" style={{ padding: "0 12px 10px" }}>
          点格子把产物按顺序勾进合并；画布尺寸跟第一条走。
        </div>

        {picks.length > 0 && (
          <div className="pick-bar">
            <div className="pick-line">
              {picks.map((pick, at) => (
                <button
                  key={pick.key}
                  className="pick-chip"
                  title="点一下从合并里拿掉"
                  onClick={() =>
                    setPicks((prev) => prev.filter((p) => p.key !== pick.key))
                  }
                >
                  <b>{at + 1}</b>
                  {pick.label}
                </button>
              ))}
            </div>
            <div className="row" style={{ marginTop: 6 }}>
              <span className="label">共 {picks.length} 条，按编号顺序拼</span>
              <span className="spacer" />
              <button className="btn ghost sm" onClick={() => setPicks([])}>
                清空
              </button>
              <button
                className="btn sm"
                disabled={merging || picks.length < 2}
                onClick={() => void doMerge()}
                title={picks.length < 2 ? "至少勾两条" : "合成一条项目级片"}
              >
                {merging ? "合并中…" : `合并这 ${picks.length} 条`}
              </button>
            </div>
          </div>
        )}

        {project.chapters.map((chapter, chapterIndex) => {
          const done = chapter.shots.filter((s) => s.final).length;
          const ready = chapter.shots.filter((s) => s.final?.rel || s.upscale?.rel || s.preview?.rel).length;
          const canUp = chapter.shots.filter((s) => !s.upscale?.rel && (s.preview?.rel || s.final?.rel)).length;
          return (
            <div className="prod-chapter" key={chapter.id}>
              <div className="prod-chapter-head">
                <div className="nm">
                  {chapterIndex + 1}. {chapter.title}
                </div>
                <span className="label mono">
                  {chapter.shots.length} 镜 · 成品 {done}
                </span>
                {chapter.concat?.rel && (
                  <a className="label" href={mediaUrl(project.id, chapter.concat.rel)} target="_blank" rel="noreferrer">
                    <IconDownload size={11} /> 整集视频
                  </a>
                )}
                <span className="spacer" />
                <button
                  className="btn ghost sm"
                  disabled={busy === `p:${chapter.id}`}
                  onClick={() => void produceChapter(chapter.id, true)}
                  title="只为还没有成品的镜头排任务"
                >
                  <IconPlay size={12} /> 只补缺
                </button>
                <button
                  className="btn ghost sm"
                  disabled={busy === `p:${chapter.id}`}
                  onClick={() => void produceChapter(chapter.id, false)}
                  title="本章全部镜头重跑"
                >
                  全部重跑
                </button>
                <button
                  className="btn ghost sm"
                  disabled={!ready}
                  onClick={() => playChapter(chapter)}
                  title={
                    ready
                      ? "本章每镜按 成品 → 二采 → 预览 取一条，按镜号连播整集（不用先合成）"
                      : "这一章还没有任何片，先去生产"
                  }
                >
                  <IconPlay size={12} /> 全集播放
                </button>
                <button
                  className="btn ghost sm"
                  disabled={busy === `c:${chapter.id}` || !ready}
                  onClick={() => void concatChapter(chapter.id)}
                  title={
                    ready
                      ? "本章每镜按 成品 → 二采 → 预览 取最好的一条，按镜号顺序拼成一条"
                      : "这一章还没有任何片，先去生产"
                  }
                >
                  合成整集
                </button>
                <button
                  className="btn ghost sm"
                  disabled={busy === `u:${chapter.id}` || !canUp}
                  onClick={() => void upscaleChapter(chapter.id)}
                  title={`把本章还没放大的 ${canUp} 个镜头排二采`}
                >
                  <IconSpark size={12} /> 全部二采
                </button>
              </div>
              <table className="queue-table prod-shots">
                <thead>
                  <tr>
                    <th>镜号</th>
                    <th>预览</th>
                    <th>成品</th>
                    <th>二采放大</th>
                    <th style={{ textAlign: "right" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {chapter.shots.map((shot) => {
                    const busyUp = shotBusy(shot.id);
                    const canUp = Boolean(shot.preview?.rel || shot.final?.rel);
                    return (
                      <tr key={shot.id}>
                        <td>
                          <div style={{ color: "var(--text)" }}>
                            {shot.no}. {shot.title || "未命名"}
                          </div>
                          <div className="label mono">
                            {shot.length ? `${Math.round((shot.length / 24) * 10) / 10}s` : ""}
                          </div>
                        </td>
                        {(["preview", "final", "upscale"] as MergeSource[]).map((source) => {
                          const ref = refOf(shot, source);
                          const key = `${shot.id}:${source}`;
                          const at = picks.findIndex((p) => p.key === key);
                          if (!ref?.rel) {
                            return (
                              <td className="prod-cell" key={source}>
                                <span className="label">
                                  {source === "upscale" && busyUp ? "放大中…" : "—"}
                                </span>
                              </td>
                            );
                          }
                          return (
                            <td className={`prod-cell${at >= 0 ? " picked" : ""}`} key={source}>
                              <div className="prod-row">
                                <button
                                  className="prod-btn"
                                  title={`勾选进合并（${SOURCE_LABEL[source]}）`}
                                  onClick={() =>
                                    togglePick(shot, source, `${chapterIndex + 1}-${shot.no} ${SOURCE_LABEL[source]}`)
                                  }
                                >
                                  <span className="pick-no">{at >= 0 ? at + 1 : "+"}</span>
                                  <span className="mono" style={{ fontSize: 10.5 }}>
                                    {refHint(ref)}
                                  </span>
                                </button>
                                <a
                                  className="prod-play"
                                  href={mediaUrl(project.id, ref.rel)}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={`播放（${SOURCE_LABEL[source]}）`}
                                >
                                  <IconPlay size={10} />
                                </a>
                                <a
                                  className="prod-play"
                                  href={mediaUrl(project.id, ref.rel)}
                                  download={ref.file}
                                  title={`下载（${SOURCE_LABEL[source]}）`}
                                >
                                  <IconDownload size={10} />
                                </a>
                              </div>
                            </td>
                          );
                        })}
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <button
                            className="btn ghost sm"
                            disabled={!canUp || busyUp}
                            onClick={() => void upscaleOne(shot)}
                            title="对这条已有的片子做 2× 放大（成品优先，没成品用预览）"
                          >
                            <IconSpark size={12} /> {shot.upscale?.rel ? "重做二采" : "二采放大"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!chapter.shots.length && (
                    <tr>
                      <td colSpan={5} className="label" style={{ padding: 16, textAlign: "center" }}>
                        这一章还没有镜头
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          );
        })}
        {!project.chapters.length && <div className="empty">先去分镜台建章和镜头</div>}

        <div className="divider" />

        <div className="pane-head">
          <h3>
            <IconDownload size={14} /> 合并片
          </h3>
          <span className="spacer" />
          <span className="label mono">{merges.length} 条</span>
        </div>

        <table className="queue-table">
          <tbody>
            {merges.map((merge) => (
              <tr key={merge.id}>
                <td>
                  <div style={{ color: "var(--text)" }}>{merge.file}</div>
                  <div className="label mono">
                    {merge.shots} 镜 · {merge.seconds}s · {merge.width}×{merge.height} ·{" "}
                    {new Date(merge.at).toLocaleString()}
                  </div>
                </td>
                <td style={{ width: 200, textAlign: "right", whiteSpace: "nowrap" }}>
                  <a className="btn ghost sm" href={mediaUrl(project.id, merge.rel)} target="_blank" rel="noreferrer">
                    播放
                  </a>
                  <a className="btn ghost sm" href={mediaUrl(project.id, merge.rel)} download={merge.file}>
                    下载
                  </a>
                  <button className="btn ghost sm" onClick={() => void deleteMerge(merge.id)}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
            {!merges.length && (
              <tr>
                <td className="label" style={{ padding: 16, textAlign: "center" }}>
                  还没合并过。上面勾两条以上的产物试试。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="col" style={{ borderLeft: "1px solid var(--line-soft)", display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div className="pane-head">
          <h3>生产队列</h3>
          <span className="spacer" />
          <span className="label mono">{pending} 待办</span>
        </div>

        <div className="pane-body">
          <table className="queue-table">
            <tbody>
              {myJobs.map((job) => (
                <tr key={job.id}>
                  <td>
                    <div style={{ color: "var(--text)" }}>{job.label || job.shotLabel || job.workflowKey}</div>
                    <div className="label mono">{job.kind} · {job.engine === "tela" ? "tela" : job.workflowKey}</div>
                    {job.error && <div className="label" style={{ color: "var(--err)" }}>{job.error}</div>}
                    {job.url && (
                      <a className="label" href={job.url} target="_blank" rel="noreferrer">
                        查看产物
                      </a>
                    )}
                  </td>
                  <td style={{ width: 110, textAlign: "right" }}>
                    {job.status === "running" ? (
                      <span className="progress">
                        <i />
                      </span>
                    ) : (
                      <span
                        className={`tag ${
                          job.status === "done"
                            ? "ok"
                            : job.status === "error"
                              ? "err"
                              : job.status === "canceled"
                                ? ""
                                : "accent"
                        }`}
                      >
                        {job.status === "done"
                          ? "完成"
                          : job.status === "error"
                            ? "失败"
                            : job.status === "canceled"
                              ? "已取消"
                              : "排队"}
                      </span>
                    )}
                    <div className="label mono">
                      {job.renderMs ? `生成 ${(job.renderMs / 1000).toFixed(1)}s` : job.elapsed ? `${job.elapsed}s` : ""}
                    </div>
                    {job.status === "queued" && (
                      <button
                        className="btn ghost sm"
                        title="从队列里撤掉这条，不会开跑"
                        style={{ marginTop: 4 }}
                        onClick={() => void cancelOne(job)}
                      >
                        取消
                      </button>
                    )}
                    {job.status === "running" && (
                      <button
                        className="btn ghost sm"
                        title="杀掉 tela 渲染进程；下一次出片会自动重启"
                        style={{ marginTop: 4 }}
                        onClick={() => void cancelOne(job)}
                      >
                        {job.engine === "tela" ? "取消" : "中断"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!myJobs.length && (
                <tr>
                  <td colSpan={2} className="label" style={{ padding: 20, textAlign: "center" }}>
                    还没有任务
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showing && showClip && (
        <div className="overlay" onClick={() => setShowing(null)}>
          <div
            className="modal"
            style={{ width: "min(1080px, 96vw)" }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <h3>
                <IconFilm size={14} /> 全集播放 · {showing.title}
              </h3>
              <span className="label mono">
                {showAt + 1}/{showClips.length}
              </span>
              <span className="spacer" />
              <button className="btn ghost sm" onClick={() => setShowing(null)}>
                关闭
              </button>
            </div>
            <div className="modal-body">
              <div className="row">
                <span className="label">播放版本</span>
                {(Object.keys(SHOW_MODE_LABEL) as ShowMode[]).map((mode) => {
                  const count = clipsOf(showing.chapter, mode).length;
                  return (
                    <button
                      key={mode}
                      className={mode === showMode ? "btn sm" : "btn ghost sm"}
                      disabled={!count}
                      title={`${SHOW_MODE_LABEL[mode]}：${count} 镜有片`}
                      onClick={() => {
                        setShowMode(mode);
                        setShowAt(0);
                      }}
                    >
                      {SHOW_MODE_LABEL[mode]} {count}
                    </button>
                  );
                })}
                <span className="spacer" />
                <span className="label mono">
                  {showClips.length}/{showing.chapter.shots.length} 镜
                </span>
              </div>
              <video
                key={showClip.rel}
                src={mediaUrl(project.id, showClip.rel)}
                controls
                autoPlay
                playsInline
                style={{ width: "100%", maxHeight: "66vh", background: "#000", borderRadius: 8 }}
                onEnded={() => {
                  if (showAt + 1 < showClips.length) setShowAt(showAt + 1);
                }}
              />
              <div className="row">
                <button
                  className="btn ghost sm"
                  disabled={showAt === 0}
                  onClick={() => setShowAt(Math.max(0, showAt - 1))}
                >
                  上一镜
                </button>
                <button
                  className="btn ghost sm"
                  disabled={showAt + 1 >= showClips.length}
                  onClick={() => setShowAt(Math.min(showClips.length - 1, showAt + 1))}
                >
                  下一镜
                </button>
                <span className="label">
                  {showClip.label} · {SOURCE_LABEL[showClip.source]}
                </span>
                <span className="spacer" />
                <span className="label">播完自动接下一镜</span>
              </div>
              <div className="pick-line">
                {showClips.map((clip, at) => (
                  <button
                    key={clip.key}
                    className="pick-chip"
                    title={`播 ${clip.label}`}
                    onClick={() => setShowAt(at)}
                  >
                    <b>{at + 1}</b>
                    {clip.label} {SOURCE_LABEL[clip.source]}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
