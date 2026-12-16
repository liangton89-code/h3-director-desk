import { useCallback, useEffect, useMemo, useState } from "react";
import { gen } from "../api";
import { toast, toastError } from "../toast";
import { IconRefresh, IconSpark } from "../icons";
import type { GenLibraryItem, TelaStatus } from "../types";

/** 出图记录（本机留痕，图片本体在工作台的 data/out 目录里） */
interface Recent {
  url: string;
  prompt: string;
  at: number;
}

const RECENT_KEY = "h3desk:fv:images";
const ASPECTS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];

/** 老记录里存的是引擎地址（要带令牌转发），新记录直接是 /api/gen/file/xxx.png */
const pic = (url: string) => (url.startsWith("/") ? url : url);

function loadRecent(): Recent[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as Recent[]) : [];
    return Array.isArray(list) ? list.filter((item) => item && item.url).slice(0, 60) : [];
  } catch {
    return [];
  }
}

export function ImageView() {
  const [status, setStatus] = useState<TelaStatus | null>(null);
  const [library, setLibrary] = useState<GenLibraryItem[]>([]);
  const [recent, setRecent] = useState<Recent[]>(loadRecent);
  const [prompt, setPrompt] = useState("");
  const [aspect, setAspect] = useState("16:9");
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState<Recent | null>(null);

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

  const remember = useCallback((entry: Recent) => {
    setRecent((prev) => {
      const next = [entry, ...prev.filter((item) => item.url !== entry.url)].slice(0, 60);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const submit = async () => {
    const text = prompt.trim();
    if (!text) {
      toastError(new Error("先写一句要画什么"));
      return;
    }
    setBusy(true);
    try {
      // 原生出图是同步的：请求挂在这里等图落盘，回来就有地址，不用轮询任务
      const data = await gen.image({ prompt: text, aspect });
      remember({ url: data.image.url, prompt: text, at: Date.now() });
      toast(`出图完成，用时 ${data.image.seconds}s`);
      void refreshLibrary();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const images = useMemo(() => library.filter((item) => item && item.url), [library]);
  const gpu = status?.gpu || "";
  const state = busy ? "生成中" : status?.ok ? "已连接" : "待连接";

  return (
    <div className="produce-layout">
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
            <label className="label">要画什么</label>
            <textarea
              className="textarea"
              rows={5}
              value={prompt}
              placeholder="雨夜霓虹街头，一位撑伞的旗袍女子回头，电影感浅景深"
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>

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

          <div className="field">
            <label className="label">模型</label>
            {/* 本机只有 tela 这一套模型，选择框留在原位置，避免布局变动 */}
            <select className="select" defaultValue="minimax-h3-image">
              <option value="minimax-h3-image">本机 MiniMax H3 Image</option>
            </select>
          </div>

          <button className="btn primary" disabled={busy || !status?.ok} onClick={() => void submit()}>
            <IconSpark size={15} /> {busy ? "生成中…" : "出图"}
          </button>

          {busy && <p className="hint">正在本机出图，通常 30 秒左右，图好了会直接出现。</p>}
        </div>
      </aside>

      <section className="col">
        <div className="pane-head">
          <h3>产出</h3>
          <span className="tag mono">{recent.length}</span>
          <div className="spacer" />
          <button
            className="btn ghost sm"
            onClick={() => {
              void refreshLibrary();
              toast("已刷新出图历史");
            }}
          >
            <IconRefresh size={14} /> 刷新
          </button>
        </div>
        <div className="pane-body">
          {recent.length === 0 && images.length === 0 ? (
            <div className="empty">还没有图。左边写一句，点「出图」。</div>
          ) : (
            <>
              {recent.length > 0 && (
                <>
                  <h4 className="fv-sec">这一次工作台出的</h4>
                  <div className="fv-grid">
                    {recent.map((item) => (
                      <button key={item.url} className="fv-cell" title={item.prompt} onClick={() => setZoom(item)}>
                        <img src={pic(item.url)} alt={item.prompt} loading="lazy" />
                      </button>
                    ))}
                  </div>
                </>
              )}
              {images.length > 0 && (
                <>
                  <h4 className="fv-sec">工作台出图历史</h4>
                  <div className="fv-grid">
                    {images.map((item, index) => {
                      const url = String(item.url || "");
                      return (
                        <button
                          key={String(item.file || url || index)}
                          className="fv-cell"
                          title={String(item.file || "")}
                          onClick={() => setZoom({ url, prompt: String(item.file || ""), at: Date.now() })}
                        >
                          <img src={pic(url)} alt={String(item.file || "")} loading="lazy" />
                        </button>
                      );
                    })}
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
              <h3>看大图</h3>
              <div className="spacer" />
              <a className="btn ghost sm" href={pic(zoom.url)} target="_blank" rel="noreferrer">
                原图
              </a>
            </div>
            <div className="modal-body">
              <img src={pic(zoom.url)} alt={zoom.prompt} style={{ width: "100%", borderRadius: 10 }} />
              {zoom.prompt && <p className="hint">{zoom.prompt}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
