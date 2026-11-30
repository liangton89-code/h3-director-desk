// 剪辑时间线：读工作台自己的剪辑项目（/api/edits，data/edits/*.json），
// 轨道、裁切、删除、备注、导出都走工作台自己的 operations + 本机 ffmpeg，不再转发外部引擎。
// 视觉沿用同一套 tlv-* 样式：舞台 + 播放条 + 工具栏 + 标尺 + 轨道区（画面 64 / 声音 40）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { edits } from "../api";
import { toast, toastError } from "../toast";
import { IconClock, IconFilm, IconPlay, IconRefresh, IconSpark, IconTrash } from "../icons";
import type { OwnClip, OwnEditDoc, OwnEditItem } from "../types";

const LAST_KEY = "h3desk:fv:timeline";
const ROW_VIDEO = 64;
const ROW_AUDIO = 40;
const ROW_GAP = 6;
const RULER_H = 24;
const HEAD_W = 104;

const trackLabel = (kind: string, id: string) => {
  if (kind === "video") return "画面";
  if (id === "a1") return "原声";
  if (id === "a2") return "配乐";
  if (id?.startsWith("a")) return "声音";
  if (kind === "text") return "字幕";
  return kind || id;
};

/** 片段引用的素材（clip.source 是文件名，不是对象） */
const sourceOf = (doc: OwnEditDoc | null, clip: OwnClip | null) =>
  clip?.source ? doc?.sources?.[clip.source] : undefined;

/** 素材地址：图片走 /api/gen/file，视频走 /api/media，服务端已经给好了 */
const clipUrl = (doc: OwnEditDoc | null, clip: OwnClip | null) => sourceOf(doc, clip)?.url || "";

/** 片段块上的底图：图片素材直接用图；视频素材没有缩略图，退化成色块 + 文件名 */
const clipThumb = (doc: OwnEditDoc | null, clip: OwnClip) => {
  const src = sourceOf(doc, clip);
  return src?.image ? src.url : "";
};

const clock = (frame: number, fps: number) => {
  const total = Math.max(0, frame) / fps;
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const f = Math.round((total - Math.floor(total)) * fps);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
};

/** 刻度：小刻度 5 秒、主刻度 15 秒；太挤就整倍翻倍 */
const tickStep = (pxPerSec: number) => {
  let factor = 1;
  while (15 * pxPerSec * factor < 52) factor *= 2;
  return { minor: 5 * factor, major: 15 * factor };
};

export default function TimelineView() {
  const [items, setItems] = useState<OwnEditItem[]>([]);
  const [doc, setDoc] = useState<OwnEditDoc | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [frame, setFrame] = useState(0);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [name, setName] = useState("");
  const [exportUrl, setExportUrl] = useState("");
  const [pxPerSec, setPxPerSec] = useState(60);
  const [playing, setPlaying] = useState(false);
  const [viewport, setViewport] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const edit = doc?.edit || null;
  const fps = edit?.fps || 24;
  const tracks = useMemo(() => edit?.tracks || [], [edit]);
  const total = useMemo(
    () => tracks.reduce((max, track) => Math.max(max, ...track.clips.map((clip) => clip.start + clip.frames), 0), 0),
    [tracks]
  );
  const seconds = (total / fps).toFixed(2);
  const width = Math.max(viewport, Math.round((total / fps) * pxPerSec) + 48);

  const refreshList = useCallback(async () => {
    try {
      const data = await edits.list();
      setItems(data.items || []);
    } catch (error) {
      toastError(error);
    }
  }, []);

  const open = useCallback(async (id: string) => {
    setBusy("读时间线");
    try {
      const data = await edits.get(id);
      setDoc({ edit: data.edit, sources: data.sources || {} });
      setSel([]);
      setFrame(0);
      setExportUrl("");
      localStorage.setItem(LAST_KEY, id);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  }, []);

  useEffect(() => {
    void refreshList();
    const last = localStorage.getItem(LAST_KEY);
    if (last) void open(last);
  }, [open, refreshList]);

  const apply = useCallback(
    async (operations: Record<string, unknown>[], label: string) => {
      if (!edit) return;
      setBusy(label);
      try {
        const data = await edits.operations(edit.id, edit.revision, operations);
        if (data.ok !== false && data.edit) {
          setDoc({ edit: data.edit, sources: doc?.sources || {} });
          setSel([]);
          toast(`${label}完成`);
          // 新插入的素材要重新拿一次 sources 才有预览地址
          void edits
            .get(edit.id)
            .then((fresh) => setDoc({ edit: fresh.edit, sources: fresh.sources || {} }))
            .catch(() => undefined);
        } else {
          const message = typeof data.error === "string" ? data.error : data.error?.message || "未知原因";
          toastError(new Error(`${label}没生效：${message}`));
          // 版本号对不上（409）说明别处改过了：拿服务端最新的一份重新铺
          if (data.edit) setDoc({ edit: data.edit, sources: doc?.sources || {} });
          else void open(edit.id);
        }
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [doc?.sources, edit, open]
  );

  const create = async () => {
    const title = name.trim() || `新时间线 ${new Date().toLocaleString("zh-CN")}`;
    setBusy("新建");
    try {
      const data = await edits.create({ name: title });
      setName("");
      setDoc({ edit: data.edit, sources: {} });
      setSel([]);
      setFrame(0);
      localStorage.setItem(LAST_KEY, data.edit.id);
      await refreshList();
      toast("建好了，导入片子开始剪");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const pickFile = async (file: File | null) => {
    if (!file) return;
    if (!edit) {
      toastError(new Error("先新建或打开一条时间线"));
      return;
    }
    setBusy("导入中");
    try {
      // 上传即落盘到 data/media，没有转码进度要等
      const data = await edits.upload(file);
      setBusy("");
      await apply([{ op: "insert", source: data.media.file, at: total }], "插入片子");
    } catch (error) {
      setBusy("");
      toastError(error);
    }
  };

  const selectedClips = useMemo(() => tracks.flatMap((t) => t.clips).filter((clip) => sel.includes(clip.id)), [sel, tracks]);

  const underPlayhead = useMemo(() => {
    const video = tracks.find((t) => t.kind === "video");
    if (!video) return null;
    return video.clips.find((clip) => clip.start <= frame && frame < clip.start + clip.frames) || null;
  }, [frame, tracks]);

  const preview = selectedClips[0] || underPlayhead;
  const previewUrl = clipUrl(doc, preview || null);
  const previewIsImage = Boolean(preview && sourceOf(doc, preview)?.image);

  // 播放：跟着预览片子走，片尾自动停在下一段开头
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !preview) return;
    const local = (frame - preview.start) / fps;
    if (!playing && Math.abs(el.currentTime - local) > 0.12) {
      el.currentTime = Math.max(0, Math.min(local, (el.duration || 1) - 0.01));
    }
  }, [frame, fps, playing, preview]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (playing) {
      el.play().catch(() => setPlaying(false));
    } else {
      el.pause();
    }
  }, [playing, previewUrl]);

  useEffect(() => {
    if (!playing || !preview) return;
    let raf = 0;
    const step = () => {
      const el = videoRef.current;
      if (!el) return;
      const next = preview.start + Math.round(el.currentTime * fps);
      setFrame(next);
      if (next >= preview.start + preview.frames) {
        const video = tracks.find((t) => t.kind === "video");
        const after = video?.clips.find((clip) => clip.start >= preview.start + preview.frames);
        if (!after) {
          setPlaying(false);
        } else {
          setFrame(after.start);
          if (el) el.currentTime = 0;
        }
      }
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, [fps, playing, preview, tracks]);

  const doExport = async () => {
    if (!edit) return;
    setBusy("导出中");
    try {
      // 本机 ffmpeg 同步导出，几秒就好，不用等任务
      const data = await edits.exportMp4(edit.id);
      if (data.video?.url) {
        setExportUrl(data.video.url);
        toast("导出完成");
      }
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const toggle = (clip: OwnClip) => {
    setSel((prev) => (prev.includes(clip.id) ? prev.filter((id) => id !== clip.id) : [...prev, clip.id]));
    setFrame(clip.start);
  };

  const at = (value: number) => `${(value / fps) * pxPerSec}px`;
  const ticks = useMemo(() => {
    if (!total) return [] as { at: number; major: boolean; label: string }[];
    const { minor, major } = tickStep(pxPerSec);
    const end = total / fps;
    const step = minor;
    const out: { at: number; major: boolean; label: string }[] = [];
    for (let t = 0; t <= end + step; t += step) {
      const isMajor = Math.abs(t % major) < 0.001;
      const m = Math.floor(t / 60);
      const s = Math.round(t % 60);
      out.push({ at: t * pxPerSec, major: isMajor, label: isMajor ? `${m}:${String(s).padStart(2, "0")}` : "" });
      if (out.length > 400) break;
    }
    return out;
  }, [pxPerSec, total, fps]);

  const videoRows = tracks.filter((t) => t.kind !== "audio");
  const audioRows = tracks.filter((t) => t.kind === "audio");
  const rows = [...videoRows, ...audioRows];

  return (
    <div className="tlv-shell">
      <aside className="tlv-side">
        <div className="tlv-side-head">
          <h3>剪辑时间线</h3>
          <div className="spacer" />
          <button className="btn ghost sm" title="重新读项目列表" onClick={() => void refreshList()}>
            <IconRefresh size={14} />
          </button>
        </div>
        <div className="tlv-side-body">
          <label className="label">新建一条时间线</label>
          <div className="tlv-new">
            <input
              className="input"
              value={name}
              placeholder="片名"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void create();
              }}
            />
            <button className="btn sm primary" disabled={!!busy} onClick={() => void create()}>
              新建
            </button>
          </div>

          <label className="label">已有时间线</label>
          <div className="tlv-list">
            {items.length === 0 && <div className="empty">还没有剪辑项目</div>}
            {items.map((item) => (
              <button
                key={item.id}
                className={`tlv-item${edit?.id === item.id ? " on" : ""}`}
                onClick={() => void open(item.id)}
              >
                <IconClock size={14} />
                <span className="tlv-iname">{item.name || item.id.slice(0, 8)}</span>
                <span className="tlv-meta">{((item.frames || 0) / (item.fps || 24)).toFixed(1)}s</span>
              </button>
            ))}
          </div>

          {edit && (
            <>
              <label className="label">导入片子</label>
              <label className="btn ghost sm tlv-file">
                <IconFilm size={14} /> 选一个文件
                <input
                  type="file"
                  accept="video/*,audio/*,image/*"
                  style={{ display: "none" }}
                  onChange={(event) => {
                    void pickFile(event.target.files?.[0] || null);
                    event.target.value = "";
                  }}
                />
              </label>

              <label className="label">导出成片</label>
              <button className="btn primary sm" disabled={!!busy || total === 0} onClick={() => void doExport()}>
                <IconSpark size={14} /> 导出 MP4
              </button>
              {exportUrl && (
                <a className="hint" href={exportUrl} target="_blank" rel="noreferrer">
                  打开成片
                </a>
              )}
            </>
          )}

          {busy && <p className="hint">{busy}…</p>}
        </div>
      </aside>

      <section className="tlv-main">
        {!edit ? (
          <div className="empty">左边新建一条时间线，或挑一个已有的。</div>
        ) : (
          <>
            <div className="tlv-stage">
              {preview && previewUrl ? (
                previewIsImage ? (
                  <img key={previewUrl} src={previewUrl} className="tlv-pic" alt={preview.note || preview.source} />
                ) : (
                  <video
                    ref={videoRef}
                    key={previewUrl}
                    src={previewUrl}
                    className="tlv-pic"
                    preload="metadata"
                    onClick={() => setPlaying((value) => !value)}
                  />
                )
              ) : (
                <div className="tlv-pic empty-pic">
                  <span>选中一段，或把播放头挪到片子上</span>
                </div>
              )}
            </div>

            <div className="tlv-transport">
              <button className="tlv-play" title={playing ? "暂停" : "播放"} onClick={() => setPlaying((v) => !v)}>
                {playing ? <span className="tlv-pause" /> : <IconPlay size={14} />}
              </button>
              <span className="tlv-time">{clock(frame, fps)}</span>
              <span className="tlv-time dim">{clock(total, fps)}</span>
              <div className="spacer" />
              <span className="tlv-name">{edit.name || "未命名"}</span>
              <span className="tag mono">{seconds}s</span>
            </div>

            <div className="tlv-toolbar">
              <button
                className="btn sm ghost"
                disabled={!!busy}
                title="在播放头切开"
                onClick={() => underPlayhead && void apply([{ op: "split", clip_ids: [underPlayhead.id], frame }], "分割")}
              >
                分割
              </button>
              <button
                className="btn sm ghost"
                disabled={sel.length === 0 || !!busy}
                onClick={() => void apply([{ op: "move", clip_ids: sel, frames: fps }], "后移一秒")}
              >
                后移 1s
              </button>
              <button
                className="btn sm ghost"
                disabled={sel.length === 0 || !!busy}
                onClick={() => void apply([{ op: "move", clip_ids: sel, frames: -fps }], "前移一秒")}
              >
                前移 1s
              </button>
              <button
                className="btn sm ghost"
                disabled={sel.length === 0 || !!busy}
                onClick={() => void apply([{ op: "duplicate", clip_ids: sel }], "复制")}
              >
                复制
              </button>
              <button className="btn sm ghost" disabled={!!busy || total === 0} onClick={() => void apply([{ op: "remove_gaps" }], "去空隙")}>
                去空隙
              </button>
              <input
                className="input tlv-note"
                value={note}
                placeholder="这段画的是什么"
                onChange={(event) => setNote(event.target.value)}
              />
              <button
                className="btn sm ghost"
                disabled={sel.length === 0 || !!busy}
                onClick={() => {
                  const text = note.trim();
                  if (!text) {
                    toastError(new Error("先写一句备注"));
                    return;
                  }
                  void apply([{ op: "note", clip_ids: sel, text }], "写备注");
                  setNote("");
                }}
              >
                写备注
              </button>
              <button
                className="btn sm danger"
                disabled={sel.length === 0 || !!busy}
                onClick={() => void apply([{ op: "remove", clip_ids: sel }], "删除")}
              >
                <IconTrash size={13} /> 删除
              </button>
              {sel.length > 0 && <span className="tag ok">选中 {sel.length}</span>}
              <div className="spacer" />
              <span className="tlv-zoom">
                <span className="dim">缩放</span>
                <input
                  type="range"
                  min={6}
                  max={160}
                  step={1}
                  value={pxPerSec}
                  onChange={(event) => setPxPerSec(Number(event.target.value))}
                />
              </span>
            </div>

            <div className="tlv-tl">
              <div className="tlv-heads" style={{ height: RULER_H + rows.reduce((sum, row) => sum + (row.kind === "video" ? ROW_VIDEO : ROW_AUDIO) + ROW_GAP, 0) }}>
                <div className="tlv-head-ruler" />
                {rows.map((row) => (
                  <div key={row.id} className={`tlv-head-row ${row.kind === "video" ? "video" : "audio"}`}>
                    <span className="tlv-head-icon" />
                    <span className="tlv-head-name">{trackLabel(row.kind, row.id)}</span>
                  </div>
                ))}
              </div>

              <div
                className="tlv-scroll"
                ref={(node) => {
                  scrollRef.current = node;
                  if (node && !viewport) setViewport(node.clientWidth);
                }}
              >
                <div className="tlv-content" style={{ width }}>
                  <div className="tlv-ruler" style={{ height: RULER_H }}>
                    {ticks.map((tick, index) => (
                      <span
                        key={index}
                        className={`tlv-tick${tick.major ? " major" : ""}`}
                        style={{ left: tick.at }}
                      >
                        {tick.label && <em>{tick.label}</em>}
                      </span>
                    ))}
                  </div>

                  {rows.map((row) => {
                    const height = row.kind === "video" ? ROW_VIDEO : ROW_AUDIO;
                    const isAudio = row.kind === "audio";
                    return (
                      <div
                        key={row.id}
                        className={`tlv-row ${isAudio ? "audio" : "video"}`}
                        style={{ height, marginTop: ROW_GAP }}
                        onClick={(event) => {
                          if (event.target === event.currentTarget) {
                            const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
                            const local = event.clientX - box.left + (scrollRef.current?.scrollLeft || 0) - 8;
                            setFrame(Math.max(0, Math.min(total, Math.round((local / pxPerSec) * fps))));
                          }
                        }}
                      >
                        {row.clips.map((clip, index) => {
                          const thumb = clipThumb(doc, clip);
                          const className = ["tlv-clip", sel.includes(clip.id) ? "on" : "", isAudio ? "audio" : "", clip.note ? "noted" : ""]
                            .filter(Boolean)
                            .join(" ");
                          // 没有底图（视频素材）时，用文件名当色块上的标签，不报错
                          const label = clip.note || (!thumb ? clip.source : "");
                          return (
                            <button
                              key={clip.id}
                              className={className}
                              style={{
                                left: at(clip.start),
                                width: `max(2px, ${at(clip.frames)})`,
                                backgroundImage: thumb ? `url("${thumb}")` : undefined
                              }}
                              title={`${clip.note || clip.source || clip.id}｜${(clip.frames / fps).toFixed(2)}s`}
                              onClick={(event) => {
                                event.stopPropagation();
                                toggle(clip);
                              }}
                              onDoubleClick={() => setFrame(clip.start)}
                            >
                              <span className="tlv-num">{index + 1}</span>
                              {label && <span className="tlv-clip-note">{label}</span>}
                              <span className="tlv-trim start" />
                              <span className="tlv-trim end" />
                            </button>
                          );
                        })}
                        {row.clips.length === 0 && (
                          <span className="tlv-row-empty">{isAudio ? "空音轨" : "把片子拖进来"}</span>
                        )}
                      </div>
                    );
                  })}

                  <span className="tlv-playhead" style={{ left: at(frame) }}>
                    <i />
                  </span>
                </div>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
