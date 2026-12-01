// 环境自检面板：启动后自动查一遍，缺模型/缺节点/缺工具就在这里列出来（带下载位置与修法）。
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { PrecheckResult } from "../types";

const LEVEL_TEXT: Record<string, string> = { ok: "通过", warn: "提醒", error: "缺" };

export function PrecheckDialog({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<PrecheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [showOk, setShowOk] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    setBusy(true);
    try {
      setData(await api.precheck(refresh));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const items = data?.checks || [];
  const shown = showOk ? items : items.filter((c) => c.level !== "ok");

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal precheck" style={{ width: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>环境自检{data ? ` · ${data.summary}` : ""}</h3>
          <span className="mono">{data ? data.checkedAt.replace("T", " ").slice(0, 19) : ""}</span>
        </div>
        <div className="modal-body">
          {!data ? (
            <div className="hint">正在检查（模型、节点、ffmpeg、翻译配置、数据目录）…</div>
          ) : (
            <>
              <div className="pc-list">
                {shown.map((item) => (
                  <div key={item.id} className={`pc-row ${item.level}`}>
                    <span className={`pc-dot ${item.level}`} title={LEVEL_TEXT[item.level]} />
                    <div className="pc-main">
                      <div className="pc-label">
                        {item.label}
                        <span className="pc-detail">{item.detail}</span>
                      </div>
                      {item.fix ? <pre className="pc-fix">{item.fix}</pre> : null}
                    </div>
                  </div>
                ))}
                {shown.length === 0 ? <div className="hint">没有要处理的问题。</div> : null}
              </div>
              <div className="pc-foot-hint">
                缺模型时：把文件放到上面写的位置，在 ComfyUI 里点一下刷新（或重启 ComfyUI），再点「重新检查」。
                缺节点时：用 ComfyUI Manager 装对应插件包，装完重启 ComfyUI。
              </div>
            </>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn ghost sm" onClick={() => setShowOk((v) => !v)} disabled={!data}>
            {showOk ? "只看问题" : "连通过的也看"}
          </button>
          <button className="btn ghost sm" onClick={() => void load(true)} disabled={busy}>
            {busy ? "检查中…" : "重新检查"}
          </button>
          <button className="btn primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
