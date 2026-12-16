import { useCallback, useEffect, useRef, useState } from "react";
import { agent as agentApi, tela as telaApi } from "../api";
import { linkDetail, linkText } from "../agentLink";
import { toast, toastError } from "../toast";
import type { AgentLinkStatus, TelaScanResult, TelaUpdateInfo, TelaUpdateState } from "../types";

/** 接入说明只取一次，弹窗和引导共用 */
let docPromise: Promise<string> | null = null;
function loadDoc() {
  if (!docPromise) docPromise = agentApi.doc();
  return docPromise;
}

/** 复制接入说明；提示会消耗 agent 积分 */
function ConnectDoc({ link, compact = false }: { link: AgentLinkStatus | null; compact?: boolean }) {
  const [doc, setDoc] = useState("");
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let alive = true;
    void loadDoc()
      .then((text) => {
        if (alive) setDoc(text);
      })
      .catch((error) => toastError(error))
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(doc);
      toast("接入说明已复制，粘贴给 AI 副驾即可");
    } catch {
      toast("复制失败，手动选中下面的文字复制");
    }
  }, [doc]);

  return (
    <div className="connect-doc">
      <div className="agent-state-row">
        <span className={`agent-state ${link?.state || ""}`} title={linkDetail(link)}>
          <i className="engine-dot" />
          {linkText(link)}
        </span>
      </div>
      <p className="hint">复制下面的接入说明，粘贴给任意支持 MCP 的 AI 副驾（Claude Code / Codex 等）。</p>
      <p className="hint warn">注意：使用 AI 副驾会消耗对应 agent 的积分 / 额度。</p>
      <pre className={`agent-doc${compact ? " compact" : ""}`}>{busy ? "读取中…" : doc}</pre>
      <div className="connect-doc-foot">
        <button className="btn primary sm" onClick={() => void copy()} disabled={busy || !doc}>
          复制接入说明
        </button>
      </div>
    </div>
  );
}

/** 模型服务：tela 更新（按本机构建下载替换）+ 按当前配置补齐模型 */
function ModelService() {
  const [info, setInfo] = useState<TelaUpdateInfo | null>(null);
  const [state, setState] = useState<TelaUpdateState | null>(null);
  const [starting, setStarting] = useState(false);
  const [scan, setScan] = useState<TelaScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const wasRunning = useRef(false);

  const loadInfo = useCallback(async () => {
    try {
      const data = await telaApi.updateInfo();
      setInfo(data);
      setState(data.state);
    } catch (error) {
      toastError(error);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
    let alive = true;
    const timer = window.setInterval(async () => {
      try {
        const res = await telaApi.updateStatus();
        if (!alive) return;
        setState(res.state);
        // 跑完/失败时把本地版本与模型清单刷新一遍
        if (wasRunning.current && !res.state.running) void loadInfo();
        wasRunning.current = res.state.running;
      } catch {
        /* 后端重启时忽略 */
      }
    }, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [loadInfo]);

  const start = async () => {
    setStarting(true);
    try {
      const res = await telaApi.updateStart();
      setState(res.state);
      wasRunning.current = res.state.running;
      toast("已开始下载 / 更新 tela 与模型");
    } catch (error) {
      toastError(error);
    } finally {
      setStarting(false);
    }
  };

  const doScan = async () => {
    setScanning(true);
    try {
      const result = await telaApi.scan();
      setScan(result);
      await loadInfo();
      toast("已扫描本机并匹配模型");
    } catch (error) {
      toastError(error);
    } finally {
      setScanning(false);
    }
  };

  const running = Boolean(state?.running);
  const local = info?.local;
  const latest = info?.latest;
  const models = info?.models || [];
  const noTela = Boolean(info && !local?.exists);
  const missing = info?.missingModels || 0;

  return (
    <div className="model-service">
      <div className="model-line">
        <span>本机 tela：</span>
        <b>{local?.exists ? `v${local.version}` : "未安装"}</b>
        {local?.cuda && <span className="muted">· CUDA {local.cuda}</span>}
        {local?.gpu && <span className="muted">· {local.gpu}</span>}
      </div>
      <div className="model-line">
        <span>最新版本：</span>
        {latest ? (
          <b>
            {latest.tag}
            {local?.version && latest.version !== local.version ? "（有更新）" : ""}
          </b>
        ) : (
          <span className="muted">{info?.latestError ? `读取失败：${info.latestError}` : "读取中…"}</span>
        )}
        {latest && <span className="muted">· 将按本机配置下载 {latest.asset}</span>}
      </div>
      <div className="model-line">
        <span>模型：</span>
        <b>{info ? (info.missingModels ? `缺 ${info.missingModels} 个` : "已齐") : "检查中…"}</b>
      </div>
      <div className="model-actions">
        {noTela && <span className="hint err">本机还没有 tela，需要先下载安装</span>}
        {!noTela && missing > 0 && <span className="hint err">本机缺少 {missing} 个模型文件</span>}
        {!noTela && missing === 0 && info && <span className="hint">本机 tela 与模型已就绪</span>}
      </div>
      <div className="model-actions">
        <button className="btn primary sm" onClick={() => void start()} disabled={running || starting || !info}>
          {running
            ? "更新中…"
            : noTela
              ? "下载并安装 tela"
              : missing > 0
                ? `下载缺失模型（${missing}）`
                : "更新 tela 并补齐模型"}
        </button>
        <button className="btn sm" onClick={() => void doScan()} disabled={scanning || running}>
          {scanning ? "扫描中…" : "扫描本机并自动匹配模型"}
        </button>
        {running && state?.message && <span className="muted">{state.message}</span>}
      </div>
      {scan && (
        <div className="model-scan">
          <div className="model-line">
            <span>本机显卡：</span>
            <b>{scan.hardware.gpu || "未识别"}</b>
            {scan.hardware.vramGb > 0 && <span className="muted">· {scan.hardware.vramGb} GB</span>}
            {scan.hardware.cuda && <span className="muted">· CUDA {scan.hardware.cuda}</span>}
          </div>
          <div className="model-line">
            <span>自动匹配：</span>
            <b>{scan.after.checkpoint}</b>
            <span className="muted">· {scan.after.lora} · 显存预算 {scan.after.vramBudget}</span>
          </div>
          <ul className="model-notes">
            {scan.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}
      {running && (
        <span className="progress" title={`${state?.percent ?? 0}%`}>
          <i style={{ width: `${state?.percent ?? 0}%`, animation: "none" }} />
        </span>
      )}
      {state?.error && <p className="hint err">失败：{state.error}</p>}
      {models.length > 0 && (
        <div className="model-list">
          {models.map((m) => (
            <span key={m.rel} className={`model-chip${m.present ? " ok" : " miss"}`} title={`${m.repo} · ${m.path}`}>
              {m.present ? "✓" : "缺"} {m.rel.split("/").pop()}
            </span>
          ))}
        </div>
      )}
      {state && state.log.length > 0 && <pre className="model-log">{state.log.slice(-12).join("\n")}</pre>}
    </div>
  );
}

const SECTIONS = [
  { key: "support", label: "支持鼓励一下" },
  { key: "agent", label: "AI 副驾" },
  { key: "model", label: "模型服务" }
] as const;

type SectionKey = (typeof SECTIONS)[number]["key"];

export function SettingsDialog({ link, onClose }: { link: AgentLinkStatus | null; onClose: () => void }) {
  const [section, setSection] = useState<SectionKey>("support");

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ width: 920, maxWidth: "94vw" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>设置</h3>
          <span className="spacer" />
          <button className="btn ghost sm" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="settings-tabs">
          {SECTIONS.map((s) => (
            <button key={s.key} className={`settings-tab${section === s.key ? " active" : ""}`} onClick={() => setSection(s.key)}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="modal-body settings-body">
          {section === "support" && (
            <section className="settings-section">
              <div className="qr-grid">
                <figure className="qr-card">
                  <img src="/support/pay.jpg" alt="支持鼓励一下 收款码" />
                  <figcaption>扫码鼓励一下 · 老猫(*涛)</figcaption>
                </figure>
                <figure className="qr-card">
                  <img src="/support/glasses.jpg" alt="配眼镜找老猫" />
                  <figcaption>配眼镜找老猫 · 瞳智眼镜</figcaption>
                </figure>
              </div>
            </section>
          )}

          {section === "agent" && (
            <section className="settings-section">
              <ConnectDoc link={link} />
            </section>
          )}

          {section === "model" && (
            <section className="settings-section">
              <ModelService />
            </section>
          )}

        </div>
      </div>
    </div>
  );
}

/** 安装后的引导第一步：不连通 AI 副驾就不能使用后面的功能 */
export function OnboardingGate({ link, onOpenSettings, onClose }: { link: AgentLinkStatus; onOpenSettings: () => void; onClose: () => void }) {
  return (
    <div className="gate-overlay">
      <div className="gate-card">
        <div className="gate-head">
          <h2>第一步：连接 AI 副驾</h2>
          <button className="btn ghost sm" onClick={onClose}>
            关闭
          </button>
        </div>
        <p className="hint">不连接 AI 副驾就不能继续使用工作台。把下面的接入说明复制粘贴给 AI 副驾（Claude Code / Codex 等支持 MCP 的 agent）。</p>
        <ConnectDoc link={link} compact />
        <div className="gate-actions">
          <button className="btn sm" onClick={onOpenSettings}>
            设置（支持 / 模型服务）
          </button>
        </div>
      </div>
    </div>
  );
}
