import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { gen } from "../api";
import { toast, toastError } from "../toast";
import { IconFolder, IconRefresh, IconSpark } from "../icons";
import type { GenLibraryItem, TelaStatus } from "../types";

type Mode = "image" | "video" | "faceswap";

/** 垫进来的素材：换脸模式下第一张可以是视频（要换的那条片子） */
interface RefItem {
  name: string;
  dataUrl: string;
  kind: "image" | "video";
}

/** 出图 / 出片记录（本机留痕，文件本体在工作台的 data/out 目录里） */
interface Recent {
  url: string;
  prompt: string;
  at: number;
  kind?: "image" | "video";
  /** 视频片长（秒） */
  duration?: number;
}

const RECENT_KEY = "h3desk:fv:images";
const ASPECTS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
const DEFAULT_MOTION = "由这张图起幅，镜头缓慢推进，画面内元素细微自然地运动，保持首帧的人物、服化、光线与构图不变。";

/** 老记录里存的是引擎地址（要带令牌转发），新记录直接是 /api/gen/file/xxx.png */
const pic = (url: string) => (url.startsWith("/") ? url : url);
const isVideoUrl = (url: string) => /\.(mp4|webm|mov)(\?|$)/i.test(url);

function loadRecent(): Recent[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as Recent[]) : [];
    return Array.isArray(list) ? list.filter((item) => item && item.url).slice(0, 60) : [];
  } catch {
    return [];
  }
}

/** 按图片本身的宽高挑最接近的画幅，竖版图不会被压成横片 */
function nearestAspect(width: number, height: number) {
  if (!width || !height) return null;
  const want = width / height;
  let best = ASPECTS[0];
  let gap = Infinity;
  for (const item of ASPECTS) {
    const [w, h] = item.split(":").map(Number);
    const diff = Math.abs(w / h - want);
    if (diff < gap) {
      gap = diff;
      best = item;
    }
  }
  return best;
}

/** 读本地图片：缩到长边 1600 再发给引擎，请求体不至于爆掉，首帧也够清晰 */
function readImage(file: File): Promise<{ name: string; dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`${file.name} 读不出来`));
    reader.onload = () => {
      const src = String(reader.result || "");
      if (!src.startsWith("data:image/")) {
        reject(new Error(`${file.name} 不是图片`));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error(`${file.name} 解不开`));
      img.onload = () => {
        const max = 1600;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        if (scale >= 1 && src.length < 2.4e6) {
          resolve({ name: file.name, dataUrl: src, width, height });
          return;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve({ name: file.name, dataUrl: src, width, height });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve({ name: file.name, dataUrl: canvas.toDataURL("image/jpeg", 0.92), width, height });
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

/** 读本地视频：换脸要的是整条片子，不缩放不转码，只把上限拦住 */
function readVideo(file: File): Promise<RefItem> {
  return new Promise((resolve, reject) => {
    if (file.size > 240 * 1024 * 1024) {
      reject(new Error(`${file.name} 超过 240 MB，先剪短一点再换`));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`${file.name} 读不出来`));
    reader.onload = () => {
      const src = String(reader.result || "");
      if (!src.startsWith("data:video/")) reject(new Error(`${file.name} 不是能读的视频`));
      else resolve({ name: file.name, dataUrl: src, kind: "video" });
    };
    reader.readAsDataURL(file);
  });
}

/** 把产出里的图（/api/gen/file/x.png）拉回来当首帧 */
async function refFromUrl(url: string): Promise<{ name: string; dataUrl: string; width: number; height: number }> {
  const res = await fetch(pic(url));
  if (!res.ok) throw new Error("这张图拉不回来（可能已经被清理）");
  const blob = await res.blob();
  const name = (url.split("/").pop() || "frame.png").split("?")[0];
  return readImage(new File([blob], name, { type: blob.type || "image/png" }));
}

export function ImageView() {
  const [status, setStatus] = useState<TelaStatus | null>(null);
  const [library, setLibrary] = useState<GenLibraryItem[]>([]);
  const [recent, setRecent] = useState<Recent[]>(loadRecent);
  const [mode, setMode] = useState<Mode>("image");
  const [prompt, setPrompt] = useState("");
  const [aspect, setAspect] = useState("16:9");
  const [videoSeconds, setVideoSeconds] = useState(5);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [zoom, setZoom] = useState<Recent | null>(null);
  /** 垫进来的参考图：图生图里对应 <Picture 1/2…>；图生视频里第一张就是首帧；换脸里第 1 张是源、第 2 张是脸模 */
  const [refs, setRefs] = useState<RefItem[]>([]);
  const [fsDenoise, setFsDenoise] = useState(0.95);
  const startedAt = useRef(0);

  const refreshStatus = useCallback(async () => {
    try {
      const data = await gen.status();
      setStatus(data.tela || null);
    } catch (error) {
      toastError(error);
    }
  }, []);

  const refreshLibrary = useCallback(async () => {
    try {
      const data = await gen.library();
      setLibrary(Array.isArray(data.items) ? data.items : []);
    } catch {
      /* 历史为空或目录还没建，不打扰 */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    void refreshLibrary();
  }, [refreshStatus, refreshLibrary]);

  useEffect(() => {
    if (!busy) return;
    startedAt.current = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - startedAt.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const remember = useCallback((entry: Recent) => {
    setRecent((prev) => {
      const next = [entry, ...prev.filter((item) => item.url !== entry.url)].slice(0, 60);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const submit = async () => {
    const text = prompt.trim();
    if (mode === "faceswap") {
      if (refs.length < 2) {
        toastError(new Error("换脸要两张：第一张是源（图或视频），第二张是脸模"));
        return;
      }
      if (refs[1].kind !== "image") {
        toastError(new Error("第二张（脸模）必须是图片"));
        return;
      }
      setBusy(true);
      try {
        const data = await gen.faceswap({
          source: { name: refs[0].name, dataUrl: refs[0].dataUrl },
          face: { name: refs[1].name, dataUrl: refs[1].dataUrl },
          denoise: fsDenoise
        });
        const label = `换脸 · ${refs[0].name} → ${refs[1].name}`;
        remember({ url: data.url, prompt: label, at: Date.now(), kind: data.kind, duration: data.duration });
        toast(
          data.kind === "video"
            ? `换脸出片：${data.duration || 0}s，用时 ${data.seconds}s`
            : `换脸成图：${data.width}×${data.height}，用时 ${data.seconds}s`
        );
        void refreshLibrary();
      } catch (error) {
        toastError(error);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (mode === "video" && !refs.length) {
      toastError(new Error("先垫一张首帧图：图生视频得有一张起点画面"));
      return;
    }
    if (mode === "image" && !text) {
      toastError(new Error(refs.length ? "写一句要改成什么样" : "先写一句要画什么"));
      return;
    }
    setBusy(true);
    try {
      if (mode === "video") {
        const data = await gen.video({
          prompt: text || DEFAULT_MOTION,
          aspect,
          seconds: videoSeconds,
          refs: refs.map((item) => ({ name: item.name, dataUrl: item.dataUrl }))
        });
        const video = data.video;
        remember({
          url: video.url,
          prompt: text || DEFAULT_MOTION,
          at: Date.now(),
          kind: "video",
          duration: video.duration
        });
        toast(`视频出来了：${video.duration || videoSeconds}s，渲染用时 ${video.seconds}s`);
      } else {
        const data = await gen.image({
          prompt: text,
          aspect,
          refs: refs.map((item) => ({ name: item.name, dataUrl: item.dataUrl }))
        });
        remember({ url: data.image.url, prompt: text, at: Date.now(), kind: "image" });
        toast(`${refs.length ? "图生图" : "出图"}完成，用时 ${data.image.seconds}s`);
      }
      void refreshLibrary();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  /** 垫图：图生图最多 4 张；图生视频 1 首帧 + 最多 3 张参考；换脸固定 2 张（源 + 脸模） */
  const pickRefs = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    const cap = mode === "faceswap" ? 2 : 4;
    const room = cap - refs.length;
    if (room <= 0) {
      toastError(new Error(mode === "faceswap" ? "换脸只要两张：源 + 脸模" : "最多垫 4 张图"));
      return;
    }
    let count = refs.length;
    for (const file of list.slice(0, room)) {
      const isVideo = file.type.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(file.name);
      if (mode === "faceswap") {
        if (count === 0 && isVideo) {
          try {
            const item = await readVideo(file);
            setRefs((prev) => [...prev, item]);
            count += 1;
          } catch (error) {
            toastError(error);
          }
          continue;
        }
        if (isVideo) {
          toastError(new Error("脸模只能是一张图片"));
          continue;
        }
      } else if (isVideo) {
        toastError(new Error(`${file.name} 是视频，这里只收图片`));
        continue;
      }
      if (!file.type.startsWith("image/")) {
        toastError(new Error(`${file.name} 不是图片`));
        continue;
      }
      try {
        const item = await readImage(file);
        const picked = nearestAspect(item.width, item.height);
        setRefs((prev) => (prev.length >= cap ? prev : [...prev, { name: item.name, dataUrl: item.dataUrl, kind: "image" }]));
        count += 1;
        // 图生视频第一张决定了画幅：竖图不会出来一张横片
        if (mode === "video" && picked && count === 1) setAspect(picked);
      } catch (error) {
        toastError(error);
      }
    }
  };

  /** 在资源管理器里打开 data/out；带 file 就选中那个文件 */
  const revealFile = async (url?: string) => {
    const file = url ? decodeURIComponent((url.split("/").pop() || "").split("?")[0]) : "";
    try {
      await gen.reveal(file ? { file } : {});
      toast(file ? "已在文件夹里选中这条" : "已打开出图目录");
    } catch (error) {
      toastError(error);
    }
  };

  /** 从产出里挑一张当首帧，并切到图生视频 */
  const useAsFirstFrame = async (url: string) => {
    try {
      const item = await refFromUrl(url);
      setRefs([{ name: item.name, dataUrl: item.dataUrl, kind: "image" }]);
      const picked = nearestAspect(item.width, item.height);
      if (picked) setAspect(picked);
      setMode("video");
      setZoom(null);
      setPrompt("");
      toast("已设为首帧，写一句这段怎么动，就能出片");
    } catch (error) {
      toastError(error);
    }
  };

  const images = useMemo(
    () => library.filter((item) => item && item.url && item.kind !== "video" && !isVideoUrl(String(item.url))),
    [library]
  );
  const videos = useMemo(
    () => library.filter((item) => item && item.url && (item.kind === "video" || isVideoUrl(String(item.url)))),
    [library]
  );
  const gpu = status?.gpu || "";
  const state = busy ? (mode === "video" ? "出片中" : mode === "faceswap" ? "换脸中" : "生成中") : status?.ok ? "已连接" : "待连接";
  const canSubmit =
    mode === "video" ? refs.length > 0 : mode === "faceswap" ? refs.length >= 2 && refs[1].kind === "image" : Boolean(prompt.trim());
  const firstIsFrame = mode === "video" && refs.length > 0;

  const renderCell = (item: { url: string; kind?: "image" | "video"; label: string; prompt: string; duration?: number; at: number }) => {
    const video = item.kind === "video" || isVideoUrl(item.url);
    return (
      <div className="fv-tile" key={item.url}>
        <button
          className="fv-cell"
          title={item.prompt || item.label}
          onClick={() => setZoom({ url: item.url, prompt: item.prompt || item.label, at: item.at, kind: video ? "video" : "image", duration: item.duration })}
        >
          {video ? (
            <video src={pic(item.url)} muted loop playsInline preload="metadata" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />
          ) : (
            <img src={pic(item.url)} alt={item.label} loading="lazy" />
          )}
          {video && <span className="fv-badge">{item.duration ? `${item.duration}s` : "视频"}</span>}
        </button>
        {!video && (
          <div className="fv-tile-act">
            <button className="btn ghost sm" title="拿这张当首帧，图生视频" onClick={() => void useAsFirstFrame(item.url)}>
              做成视频
            </button>
            <button className="btn ghost sm" title="在文件夹里显示这个文件" onClick={() => void revealFile(item.url)}>
              <IconFolder size={12} />
            </button>
          </div>
        )}
        {video && (
          <div className="fv-tile-act">
            <button className="btn ghost sm" title="在文件夹里显示这个文件" onClick={() => void revealFile(item.url)}>
              <IconFolder size={12} />
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="produce-layout" style={{ gridTemplateColumns: "320px minmax(0, 1fr)" }}>
      <aside className="col side-head" style={{ width: 320 }}>
        <div className="pane-head">
          <h3>图像视图</h3>
          <div className="spacer" />
          <button className="btn ghost sm" title="重新读引擎状态" onClick={() => void refreshStatus()}>
            <IconRefresh size={14} />
          </button>
        </div>
        <div className="pane-body">
          <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            <span className={`tag ${status?.ok ? "ok" : "err"}`}>{state}</span>
            {gpu && <span className="tag" title={gpu}>{gpu.replace("NVIDIA GeForce ", "")}</span>}
            {status?.vramFreeGb ? <span className="tag mono">{status.vramFreeGb.toFixed(0)}G</span> : null}
          </div>
          {status && !status.ok && <p className="hint err">{status.error || "本机 tela 没响应"}</p>}

          <div className="field">
            <label className="label">做什么</label>
            <div className="row" style={{ gap: 4 }}>
              <button
                className={`btn sm${mode === "image" ? " primary" : " ghost"}`}
                disabled={busy}
                onClick={() => {
                  setMode("image");
                  setRefs([]);
                }}
              >
                出图 / 改图
              </button>
              <button
                className={`btn sm${mode === "video" ? " primary" : " ghost"}`}
                disabled={busy}
                onClick={() => {
                  setMode("video");
                  setRefs([]);
                }}
              >
                图生视频
              </button>
              <button
                className={`btn sm${mode === "faceswap" ? " primary" : " ghost"}`}
                disabled={busy}
                onClick={() => {
                  setMode("faceswap");
                  setRefs([]);
                  setPrompt("");
                }}
              >
                换脸
              </button>
            </div>
          </div>

          <div className="field">
            <label className="label">{mode === "video" ? "这段怎么动" : "要画什么"}</label>
            <textarea
              className="textarea"
              rows={mode === "video" ? 4 : 5}
              value={prompt}
              disabled={mode === "faceswap"}
              placeholder={
                mode === "faceswap"
                  ? "换脸不用写提示词：选好源素材和脸模，点下面的「开始换脸」"
                  : mode === "video"
                    ? "镜头缓慢推进，女子抬眼看向镜头，风把旗袍下摆吹动（不用再描述图里已有的东西）"
                    : "雨夜霓虹街头，一位撑伞的旗袍女子回头，电影感浅景深"
              }
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>

          <div className="field">
            <label className="label">
              {mode === "video"
                ? "首帧图（必填 · 后面可再垫参考）"
                : mode === "faceswap"
                  ? "① 源素材（图或视频）　② 脸模（图片）"
                  : "参考图（可选 · 垫了就是图生图）"}
            </label>
            <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
              {refs.map((item, index) => (
                <div key={`${item.name}-${index}`} style={{ position: "relative" }}>
                  {item.kind === "video" ? (
                    <video
                      src={item.dataUrl}
                      title={item.name}
                      muted
                      style={{ width: 62, height: 62, objectFit: "cover", borderRadius: 8, border: "1px solid rgba(255,255,255,.16)" }}
                    />
                  ) : (
                  <img
                    src={item.dataUrl}
                    alt={item.name}
                    title={
                      mode === "video" && index === 0
                        ? `首帧 ${item.name}`
                        : mode === "faceswap"
                          ? `${index === 0 ? "源" : "脸模"} ${item.name}`
                          : `<Picture ${index + 1}> ${item.name}`
                    }
                    style={{
                      width: 62,
                      height: 62,
                      objectFit: "cover",
                      borderRadius: 8,
                      border: mode === "video" && index === 0 ? "2px solid var(--accent, #d9a15c)" : "1px solid rgba(255,255,255,.16)"
                    }}
                  />
                  )}
                  {mode === "video" && index === 0 && (
                    <span className="tag ok" style={{ position: "absolute", left: -2, bottom: -8, fontSize: 10 }}>
                      首帧
                    </span>
                  )}
                  {mode === "faceswap" && (
                    <span className="tag ok" style={{ position: "absolute", left: -2, bottom: -8, fontSize: 10 }}>
                      {index === 0 ? "源" : "脸模"}
                    </span>
                  )}
                  <button
                    className="btn ghost sm"
                    title="去掉这张"
                    style={{ position: "absolute", top: -8, right: -8, padding: "0 5px", lineHeight: 1.1 }}
                    onClick={() => setRefs((prev) => prev.filter((_, i) => i !== index))}
                  >
                    ×
                  </button>
                </div>
              ))}
              {refs.length < (mode === "faceswap" ? 2 : 4) && (
                <label className="btn ghost sm" style={{ cursor: "pointer" }}>
                  {mode === "faceswap"
                    ? refs.length === 0
                      ? "+ 源素材"
                      : "+ 脸模"
                    : mode === "video" && !refs.length
                      ? "+ 垫首帧"
                      : "+ 垫图"}
                  <input
                    type="file"
                    accept={mode === "faceswap" && refs.length === 0 ? "image/*,video/*" : "image/*"}
                    multiple={mode !== "faceswap"}
                    style={{ display: "none" }}
                    onChange={(event) => {
                      void pickRefs(event.target.files);
                      event.target.value = "";
                    }}
                  />
                </label>
              )}
            </div>
            <p className="hint">
              {mode === "video"
                ? "第一张就是片子的起点，画幅会跟着它走；右边任意一张图也能直接「做成视频」。"
                : mode === "faceswap"
                  ? "第一张放要换脸的画面（整条视频也行，音轨原样保留），第二张放脸模；只重绘脸部椭圆，眼镜、发丝、背景都不动。"
                  : "按顺序当 <Picture 1/2…>：换衣服、换背景、锁人物脸都用这个，最多 4 张。"}
            </p>
          </div>

          {mode === "faceswap" && (
            <div className="field">
              <label className="label">换脸强度 · {fsDenoise.toFixed(2)}</label>
              <input
                type="range"
                min={0.6}
                max={1}
                step={0.05}
                value={fsDenoise}
                style={{ width: "100%" }}
                onChange={(event) => setFsDenoise(Number(event.target.value))}
              />
              <p className="hint">0.95 是实测口径：低于 0.8 只微调五官，换不过去。</p>
            </div>
          )}

          {mode !== "faceswap" && (
            <div className="field">
              <label className="label">画幅</label>
              <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                {ASPECTS.map((item) => (
                  <button
                    key={item}
                    className={`btn sm${aspect === item ? " primary" : " ghost"}`}
                    onClick={() => setAspect(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          )}

          {mode === "video" && (
            <div className="field">
              <label className="label">片长 · {videoSeconds}s</label>
              <input
                type="range"
                min={3}
                max={15}
                step={1}
                value={videoSeconds}
                style={{ width: "100%" }}
                onChange={(event) => setVideoSeconds(Number(event.target.value))}
              />
              <p className="hint">按内容给：一句动作 3–6 秒，走位/运镜长的给 10–15 秒。</p>
            </div>
          )}

          <div className="field">
            <label className="label">模型</label>
            {/* 本机只有 tela 这一套权重，选择框留在原位置，避免布局变动 */}
            <select
              className="select"
              defaultValue={mode === "video" ? "minimax-h3-video" : mode === "faceswap" ? "minimax-h3-facefix" : "minimax-h3-image"}
              key={mode}
            >
              {mode === "video" ? (
                <option value="minimax-h3-video">本机 MiniMax H3 Video（图生视频）</option>
              ) : mode === "faceswap" ? (
                <option value="minimax-h3-facefix">本机 MiniMax H3 + FaceFix（换脸）</option>
              ) : (
                <option value="minimax-h3-image">本机 MiniMax H3 Image</option>
              )}
            </select>
          </div>

          <button className="btn primary" disabled={busy || !status?.ok || !canSubmit} onClick={() => void submit()}>
            <IconSpark size={15} />{" "}
            {busy
              ? mode === "video"
                ? `出片中… ${elapsed}s`
                : mode === "faceswap"
                  ? `换脸中… ${elapsed}s`
                  : "生成中…"
              : mode === "video"
                ? `图生视频（${videoSeconds}s）`
                : mode === "faceswap"
                  ? refs.length >= 2
                    ? `开始换脸（${refs[0].kind === "video" ? "视频" : "图片"}）`
                    : "开始换脸"
                  : refs.length
                    ? `图生图（${refs.length} 张参考）`
                    : "出图"}
          </button>

          {busy && (
            <p className="hint">
              {mode === "video"
                ? `正在本机渲染 ${videoSeconds}s 的片子，通常 1–5 分钟（显卡忙的时候更久），已等 ${elapsed}s，出片会直接出现。`
                : mode === "faceswap"
                  ? refs[0]?.kind === "video"
                    ? `正在分段换脸并拼回整片（每段 ≤96 帧，一条 15 秒镜头约 5 分钟），已等 ${elapsed}s。`
                    : `正在重绘脸部那一块（先加载权重再采样，通常 2–3 分钟），已等 ${elapsed}s。`
                  : refs.length
                    ? "正在按参考图重画，通常 10–30 秒，图好了会直接出现。"
                    : "正在本机出图，通常 5–30 秒，图好了会直接出现。"}
            </p>
          )}
          {!busy && firstIsFrame && <p className="hint">首帧已就位，共 {refs.length} 张图会按顺序交给引擎。</p>}
        </div>
      </aside>

      <section className="col">
        <div className="pane-head">
          <h3>产出</h3>
          <span className="tag mono">{recent.length + library.length}</span>
          <div className="spacer" />
          <button className="btn ghost sm" title="在资源管理器里打开出图/出片目录（data/out）" onClick={() => void revealFile()}>
            <IconFolder size={14} /> 打开文件夹
          </button>
          <button
            className="btn ghost sm"
            onClick={() => {
              void refreshLibrary();
              toast("已刷新产出历史");
            }}
          >
            <IconRefresh size={14} /> 刷新
          </button>
        </div>
        <div className="pane-body">
          {recent.length === 0 && library.length === 0 ? (
            <div className="empty">还没有图。左边写一句，点「出图」；想让它动起来，就垫一张图点「图生视频」。</div>
          ) : (
            <>
              {recent.length > 0 && (
                <>
                  <h4 className="fv-sec">这一次工作台出的</h4>
                  <div className="fv-grid">
                    {recent.map((item) =>
                      renderCell({
                        url: item.url,
                        kind: item.kind,
                        label: item.prompt,
                        prompt: item.prompt,
                        duration: item.duration,
                        at: item.at
                      })
                    )}
                  </div>
                </>
              )}
              {videos.length > 0 && (
                <>
                  <h4 className="fv-sec">工作台出片历史</h4>
                  <div className="fv-grid">
                    {videos.map((item) =>
                      renderCell({
                        url: String(item.url || ""),
                        kind: "video",
                        label: String(item.file || ""),
                        prompt: String(item.file || ""),
                        at: item.mtime ? Date.parse(item.mtime) : Date.now()
                      })
                    )}
                  </div>
                </>
              )}
              {images.length > 0 && (
                <>
                  <h4 className="fv-sec">工作台出图历史</h4>
                  <div className="fv-grid">
                    {images.map((item) =>
                      renderCell({
                        url: String(item.url || ""),
                        kind: "image",
                        label: String(item.file || ""),
                        prompt: String(item.file || ""),
                        at: item.mtime ? Date.parse(item.mtime) : Date.now()
                      })
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </section>

      {zoom && (
        <div className="overlay" onClick={() => setZoom(null)}>
          <div className="modal" style={{ width: "min(1100px, 92vw)" }} onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <h3>{zoom.kind === "video" || isVideoUrl(zoom.url) ? "看片" : "看大图"}</h3>
              <div className="spacer" />
              <button className="btn ghost sm" title="在文件夹里显示这个文件" onClick={() => void revealFile(zoom.url)}>
                <IconFolder size={14} /> 在文件夹中显示
              </button>
              <a className="btn ghost sm" href={pic(zoom.url)} target="_blank" rel="noreferrer">
                {zoom.kind === "video" || isVideoUrl(zoom.url) ? "原片" : "原图"}
              </a>
            </div>
            <div className="modal-body">
              {zoom.kind === "video" || isVideoUrl(zoom.url) ? (
                <video src={pic(zoom.url)} controls autoPlay loop playsInline style={{ width: "100%", borderRadius: 10 }} />
              ) : (
                <>
                  <img src={pic(zoom.url)} alt={zoom.prompt} style={{ width: "100%", borderRadius: 10 }} />
                  <div className="row" style={{ gap: 6, margin: "10px 0 0" }}>
                    <button className="btn primary sm" onClick={() => void useAsFirstFrame(zoom.url)}>
                      <IconSpark size={14} /> 拿这张做视频
                    </button>
                  </div>
                </>
              )}
              {zoom.prompt && <p className="hint">{zoom.prompt}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
