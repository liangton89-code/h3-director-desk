import { useCallback, useEffect, useRef, useState } from "react";
import { agent as agentApi, appUpdate, tela as telaApi } from "../api";
import { agoText, linkDetail, linkText } from "../agentLink";
import { toast, toastError } from "../toast";
import type { AgentLinkClient, AgentLinkStatus, AppUpdateInfo, AppUpdateState, TelaRuntimeConfig, TelaScanResult, TelaUpdateInfo, TelaUpdateState } from "../types";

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

/** AI 副驾列表：谁在连、各带多少工具，不要的直接删（删掉的可以再放回来） */
function CopilotList({ link, onChange }: { link: AgentLinkStatus | null; onChange?: (next: AgentLinkStatus) => void }) {
  const [status, setStatus] = useState<AgentLinkStatus | null>(link);
  const [busy, setBusy] = useState("");
  const [restoring, setRestoring] = useState(false);

  const keep = useCallback(
    (next: AgentLinkStatus) => {
      setStatus(next);
      onChange?.(next);
    },
    [onChange]
  );

  const load = useCallback(async () => {
    try {
      const res = await agentApi.status();
      setStatus(res.status);
    } catch {
      /* 后端重启时忽略，下一次轮询会补上 */
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  const rows = status?.clients || [];
  const hiddenCount = Math.max(status?.hidden?.names.length || 0, status?.hidden?.keys.length || 0);
  // 内置通道不在这里删：直连模型、豆包（豆包既可能是虚拟条目，也可能是桌面端窗口报到的那条）
  const builtin = (row: AgentLinkClient) =>
    Boolean(row.virtual) || row.key === "api" || row.key === "doubao" || /^(豆包|doubao)$/i.test(String(row.name || ""));
  const subText = (row: AgentLinkClient) => {
    if (builtin(row)) {
      const via = /豆包|doubao/i.test(String(row.name || "")) ? "桌面端窗口通道" : "工作台自带的直连模型";
      return `${via}${row.tools ? ` · ${row.tools} 个工具` : ""}`;
    }
    return `pid ${row.pid}${row.tools ? ` · ${row.tools} 个工具` : " · 还没报工具"}`;
  };

  const remove = async (row: AgentLinkClient) => {
    const title = row.label || row.name || "这个副驾";
    const ok = window.confirm(
      `删掉「${title}」？\n\n它不会再出现在副驾列表里（同名客户端下次接入也不会自己回来），工作台本身不受影响。删错了可以点右上「取消屏蔽」放回来。`
    );
    if (!ok) return;
    setBusy(row.key);
    try {
      const res = await agentApi.hide({ key: row.key, name: row.name, label: row.label });
      keep(res.status);
      toast(`已删除副驾：${title}`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const restoreAll = async () => {
    if (!status?.hidden) return;
    setRestoring(true);
    try {
      const keys = [...status.hidden.keys];
      const names = [...status.hidden.names];
      let next: AgentLinkStatus | null = null;
      for (const name of names) next = (await agentApi.unhide({ name })).status;
      for (const key of keys) next = (await agentApi.unhide({ key })).status;
      if (!names.length && !keys.length) next = (await agentApi.status()).status;
      if (next) keep(next);
      toast("已取消屏蔽，那个副驾下次接入会重新出现");
    } catch (error) {
      toastError(error);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="copilot-panel">
      <div className="copilot-head">
        <span className={`agent-state ${status?.state || ""}`} title={linkDetail(status)}>
          <i className="engine-dot" />
          {status ? `共 ${rows.length} 个副驾 · ${status.online} 个在线` : "读取中…"}
        </span>
        <span className="spacer" />
        {hiddenCount > 0 && (
          <button className="btn ghost sm" onClick={() => void restoreAll()} disabled={restoring}>
            {restoring ? "处理中…" : `取消屏蔽（${hiddenCount}）`}
          </button>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="hint">还没有副驾接入。把下面的接入说明给一个支持 MCP 的 agent，它启动后就会出现在这里。</p>
      ) : (
        <ul className="copilot-list">
          {rows.map((row) => (
            <li className="copilot-row" key={row.key}>
              <i className={`copilot-dot${row.online ? " on" : ""}`} />
              <div className="copilot-main">
                <div className="copilot-name">
                  {row.label || row.name || "未报名 agent"}
                  {builtin(row) && <em className="copilot-tag">内置</em>}
                  {row.online ? null : <span className="copilot-tag off">断开</span>}
                </div>
                <div className="copilot-sub">
                  {subText(row)}
                  {row.online ? " · 在线" : ` · ${agoText(row.ageSec)}断开`}
                </div>
              </div>
              {builtin(row) ? null : (
                <button className="btn ghost sm copilot-del" onClick={() => void remove(row)} disabled={busy === row.key}>
                  {busy === row.key ? "删除中…" : "删除"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="hint">
        删除只是把这条从列表里屏蔽，不动那个 agent 自己的配置，也不影响工作台；删掉的名字以后报到也不会自己回来，想用了点右上「取消屏蔽」。内置通道（直连模型 / 豆包）不在这里删。
      </p>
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
  const [rt, setRt] = useState<TelaRuntimeConfig | null>(null);
  const [rtSaving, setRtSaving] = useState(false);
  const wasRunning = useRef(false);

  const loadInfo = useCallback(async () => {
    try {
      const data = await telaApi.updateInfo();
      setInfo(data);
      setState(data.state);
    } catch (error) {
      toastError(error);
    }
    // 运行配置（加速开关）单独取：老引擎没有这个接口时不该拖垮整块面板
    try {
      const runtime = await telaApi.runtime();
      setRt(runtime.config);
    } catch {
      /* 忽略 */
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

  const applyRuntime = async () => {
    if (!rt) return;
    const ok = window.confirm(
      "这几项是 tela 引擎的启动参数：保存后会停掉当前引擎（正在渲染的任务会失败），下次出片按新参数重起。继续？"
    );
    if (!ok) return;
    setRtSaving(true);
    try {
      const res = await telaApi.setRuntime(rt);
      setRt(res.config);
      toast(`已应用：${res.applied.join("、")}，下次出片生效`);
    } catch (error) {
      toastError(error);
    } finally {
      setRtSaving(false);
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
      {rt && (
        <div className="model-runtime">
          <div className="model-line">
            <span>加速：</span>
            <select
              className="input"
              style={{ width: "auto" }}
              value={rt.stepCache}
              onChange={(e) => setRt({ ...rt, stepCache: e.target.value })}
            >
              <option value="liteca">step cache：liteca（≥10 步确定性采样器，1.7–1.9×）</option>
              <option value="off">step cache：关</option>
              <option value="reuse">step cache：reuse</option>
              <option value="tea">step cache：tea</option>
              <option value="taylor">step cache：taylor</option>
              <option value="reuse+tea">step cache：reuse+tea</option>
              <option value="reuse+taylor">step cache：reuse+taylor</option>
            </select>
            <select
              className="input"
              style={{ width: "auto" }}
              value={rt.spectral}
              onChange={(e) => setRt({ ...rt, spectral: e.target.value })}
            >
              <option value="off">spectral：关</option>
              <option value="on">spectral：on（粗到细 DCT，偏 T2V）</option>
              <option value="speed">spectral：speed（参照潜变量也缩，Ref2VA / Remake）</option>
            </select>
            <select
              className="input"
              style={{ width: "auto" }}
              value={rt.videoCodec}
              onChange={(e) => setRt({ ...rt, videoCodec: e.target.value })}
            >
              <option value="auto">编码：自动（libx264）</option>
              <option value="h264_nvenc">编码：h264_nvenc（preset {rt.videoPreset}）</option>
              <option value="libx264">编码：libx264</option>
            </select>
            <select
              className="input"
              style={{ width: "auto" }}
              value={rt.idleUnloadSec}
              onChange={(e) => setRt({ ...rt, idleUnloadSec: e.target.value })}
              title="tela 0.5.26 起：daemon 空闲这么久就卸掉权重还显存。关掉就只能手动掐进程"
            >
              <option value="0">空闲卸载：关</option>
              <option value="120">空闲 2 分钟卸权重</option>
              <option value="180">空闲 3 分钟卸权重</option>
              <option value="300">空闲 5 分钟卸权重</option>
              <option value="600">空闲 10 分钟卸权重</option>
            </select>
            <button className="btn sm" onClick={() => void applyRuntime()} disabled={rtSaving || running}>
              {rtSaving ? "应用中…" : "应用（重启引擎）"}
            </button>
          </div>
          <div className="label">
            liteca 只在 ≥10 步 + 确定性采样器（euler / dpmpp_2m / res_multistep / piflow）生效，6 步 Pika、lcm、SDE
            系列会被 tela 自动跳过；空闲卸载要 0.5.26 以上（当前 {rt.version || "未知"}）；改任意一项都会停掉当前引擎。
          </div>
        </div>
      )}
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

/** 工作台更新：跟 GitHub 最新发布 / 远端仓库对比本机，再按「安装版 / 源码版」走对应通道 */
function WorkbenchUpdate() {
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [state, setState] = useState<AppUpdateState | null>(null);
  const [downloaded, setDownloaded] = useState<{ file: string; size: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  /** 读不到更新接口：说明后端还是旧版本（新加的路由要重启工作台才在） */
  const [stale, setStale] = useState(false);
  const wasRunning = useRef(false);

  const load = useCallback(async (refresh = false) => {
    setChecking(true);
    try {
      const data = await appUpdate.info(refresh);
      setInfo(data);
      setState(data.state);
      // 面板重新打开时任务可能还在后台跑，轮询要看这个判断
      wasRunning.current = Boolean(data.state?.running);
      setStale(false);
    } catch {
      setStale(true);
    } finally {
      setChecking(false);
    }
    try {
      const res = await appUpdate.status();
      setDownloaded(res.downloaded);
    } catch {
      /* 老后端没有这条接口时忽略 */
    }
  }, []);

  useEffect(() => {
    void load();
    let alive = true;
    const timer = window.setInterval(async () => {
      // 没在跑任务就不轮询，省得白读磁盘
      if (!wasRunning.current) return;
      try {
        const res = await appUpdate.status();
        if (!alive) return;
        setState(res.state);
        setDownloaded(res.downloaded);
        // 跑完一次就刷新版本与对比结果
        if (wasRunning.current && !res.state.running) void load(true);
        wasRunning.current = res.state.running;
      } catch {
        /* 后端重启时忽略 */
      }
    }, 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [load]);

  const running = Boolean(state?.running);
  const current = info?.current;
  const latest = info?.latest;
  const remote = info ? info.remote : null;
  const source = current?.mode === "source";
  const hasNewRelease = Boolean(info?.updateAvailable);
  const behind = remote?.behind || 0;
  const dirtyCount = current?.dirty.length || 0;

  const runDownload = async () => {
    setStarting("download");
    try {
      const res = await appUpdate.download(true);
      setState(res.state);
      wasRunning.current = res.state.running;
      toast("开始下载安装包");
    } catch (error) {
      toastError(error);
    } finally {
      setStarting("");
    }
  };

  const runGit = async () => {
    const ok = window.confirm(
      `从 origin/${current?.branch || "main"} 快进拉取 ${behind} 个提交，然后补依赖、重建前端？\n\n工作台服务不会自动重启，更新完请手动关掉窗口重新打开。`
    );
    if (!ok) return;
    setStarting("git");
    try {
      const res = await appUpdate.gitUpdate();
      setState(res.state);
      wasRunning.current = res.state.running;
      toast("开始拉取更新");
    } catch (error) {
      toastError(error);
    } finally {
      setStarting("");
    }
  };

  const openInstaller = async () => {
    try {
      const res = await appUpdate.install();
      toast("安装向导已打开，装完重启工作台即可");
      if (res.file) setDownloaded({ file: res.file, size: downloaded?.size || 0 });
    } catch (error) {
      toastError(error);
    }
  };

  const installFile = state?.file || downloaded?.file || "";
  const installSize = downloaded?.size || 0;

  return (
    <div className="model-service app-update">
      {stale && (
        <p className="hint err">读不到更新接口：后端还是旧版本，重启一次工作台（关掉窗口重新打开）后这里就能用。</p>
      )}
      <div className="model-line">
        <span>本机版本：</span>
        <b>v{current?.version || "-"}</b>
        {current && (
          <span className="muted">
            · {source ? "源码版" : "安装版"}
            {source && current.head ? ` · ${current.branch}@${current.head}` : ""}
            {source && dirtyCount > 0 ? ` · ${dirtyCount} 处未提交改动` : ""}
          </span>
        )}
      </div>
      <div className="model-line">
        <span>GitHub 最新：</span>
        {latest ? (
          <b>
            {latest.tag}
            {latest.publishedAt ? <span className="muted"> · {latest.publishedAt.slice(0, 10)}</span> : null}
            {hasNewRelease && current && latest.version !== current.version ? <em className="update-new">有更新</em> : null}
          </b>
        ) : (
          <span className="muted">{info?.releaseError ? `读取失败：${info.releaseError}` : checking ? "读取中…" : "未读取"}</span>
        )}
      </div>
      {source && (
        <div className="model-line">
          <span>源码对比：</span>
          {remote === null ? (
            <span className="muted">读取中…</span>
          ) : remote.upstreamExists === false || remote.error ? (
            <span className="muted">对比失败：{remote.error || "远端没有这个分支"}</span>
          ) : behind > 0 ? (
            <b className="update-behind">
              落后 {remote.upstream} {behind} 个提交
              <span className="muted"> · 改动 {remote.files.length} 个文件{remote.ahead ? ` · 本地领先 ${remote.ahead} 个` : ""}</span>
            </b>
          ) : (
            <b>与 {remote.upstream} 一致（已是最新）</b>
          )}
        </div>
      )}
      {source && remote && behind > 0 && remote.commits.length > 0 && (
        <ul className="update-commit-list">
          {remote.commits.slice(0, 6).map((c) => (
            <li key={c.hash}>
              <code>{c.hash}</code> {c.subject}
            </li>
          ))}
          {remote.commits.length > 6 && <li className="muted">…另有 {remote.commits.length - 6} 个提交</li>}
        </ul>
      )}

      <div className="model-actions">
        <button className="btn sm" onClick={() => void load(true)} disabled={checking || running}>
          {checking ? "对比中…" : "重新检查"}
        </button>
        <button className="btn primary sm" onClick={() => void runDownload()} disabled={running || Boolean(starting) || !latest}>
          {running && state?.kind === "download" ? "下载中…" : latest?.assetName ? `下载安装包（${(latest.assetSize / 1048576).toFixed(0)} MB）` : "下载安装包"}
        </button>
        {source && (
          <button
            className="btn sm"
            onClick={() => void runGit()}
            disabled={running || Boolean(starting) || dirtyCount > 0 || behind === 0}
            title={dirtyCount > 0 ? "本机有未提交改动，先提交或 stash" : behind === 0 ? "已经是最新" : ""}
          >
            {running && state?.kind === "git" ? "更新中…" : `拉取并重建（${behind}）`}
          </button>
        )}
        {installFile && !running && (
          <button className="btn sm" onClick={() => void openInstaller()}>
            打开安装包
          </button>
        )}
      </div>

      {dirtyCount > 0 && source && (
        <p className="hint warn">
          本机有 {dirtyCount} 处未提交改动（{current?.dirty.slice(0, 3).join("、")}
          {dirtyCount > 3 ? " 等" : ""}），源码一键更新会拒绝执行，免得冲掉你在写的东西；先 commit 或 stash 再来。
        </p>
      )}
      {installFile && (
        <p className="hint">
          安装包：<code className="update-path">{installFile}</code>
          {installSize ? ` · ${(installSize / 1048576).toFixed(1)} MB` : ""}
        </p>
      )}

      {running && (
        <>
          <span className="progress" title={`${state?.percent ?? 0}%`}>
            <i style={{ width: `${state?.percent ?? 0}%`, animation: "none" }} />
          </span>
          {state?.message && <span className="muted">{state.message}</span>}
        </>
      )}
      {state?.error && <p className="hint err">失败：{state.error}</p>}
      {!running && state?.note && <p className="hint ok">{state.note}</p>}

      {latest?.notes && (
        <div className="update-notes">
          <button className="btn ghost sm" onClick={() => setShowNotes((v) => !v)}>
            {showNotes ? "收起发布说明" : "看发布说明"}
          </button>
          {showNotes && <pre className="model-log">{latest.notes}</pre>}
        </div>
      )}
      {state && state.log.length > 0 && <pre className="model-log">{state.log.slice(-10).join("\n")}</pre>}
    </div>
  );
}

const SECTIONS = [
  { key: "update", label: "工作台更新" },
  { key: "support", label: "支持鼓励一下" },
  { key: "agent", label: "AI 副驾" },
  { key: "model", label: "模型服务" }
] as const;

type SectionKey = (typeof SECTIONS)[number]["key"];

export function SettingsDialog({
  link,
  onLinkChange,
  onClose
}: {
  link: AgentLinkStatus | null;
  /** 设置里删/恢复副驾后把最新状态回给外面，顶栏和副驾面板立刻同步 */
  onLinkChange?: (next: AgentLinkStatus) => void;
  onClose: () => void;
}) {
  const [section, setSection] = useState<SectionKey>("update");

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
          {section === "update" && (
            <section className="settings-section">
              <WorkbenchUpdate />
            </section>
          )}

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
              <CopilotList link={link} onChange={onLinkChange} />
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
