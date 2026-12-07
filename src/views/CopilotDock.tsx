// 全局右侧 AI 副驾：无论在哪一栏，都能让 AI 直接操作引擎（出图、改时间线、导出）。
// 也能用 @ 引用当前项目里的分镜词 / 素材 / 产出视频，改文字时先给差异预览，点「应用」才落盘。
// 后端 /api/copilot/chat 用 NDJSON 流把「工具调用 → 结果 → 说话」逐条推回来。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, agent as agentApi } from "../api";
import { linkDetail, linkText } from "../agentLink";
import { toast, toastError } from "../toast";
import type { AgentLinkStatus, Project } from "../types";
import { IconSpark, IconX } from "../icons";

const STORE_KEY = "h3desk:copilot";

type ToolChip = { name: string; state: "run" | "ok" | "err"; output?: string };

type ProposalChange = { field: string; fieldLabel: string; before: string; after: string };

/** 副驾改文字前的改动预览：点「应用」才写回后端 */
type Proposal = {
  id: string;
  kind: "shot" | "asset";
  projectId: string;
  targetId: string;
  label: string;
  changes: ProposalChange[];
  state?: "pending" | "applied" | "ignored" | "err";
};

type Bubble = {
  id: string;
  role: "user" | "ai";
  text: string;
  tools?: ToolChip[];
  proposals?: Proposal[];
  failed?: boolean;
};

/** 输入框里 @ 到的一个对象 */
type Picked = { key: string; kind: "shot" | "asset" | "video"; id: string; view?: "preview" | "final"; label: string; token: string };

type Candidate = Picked & { sub: string };

const TOOL_LABEL: Record<string, string> = {
  timeline_list: "读时间线列表",
  timeline_read: "读时间线",
  timeline_create: "建时间线",
  timeline_edit: "改时间线",
  timeline_export: "导出成片",
  image_generate: "出图",
  workflow_list: "列工作流",
  workflow_run: "跑工作流",
  engine_status: "看引擎",
  shot_prompt_edit: "改分镜词",
  asset_text_edit: "改素材文字"
};

const KIND_LABEL: Record<Picked["kind"], string> = { shot: "分镜词", asset: "素材", video: "产出视频" };

const loadBubbles = (): Bubble[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((row) => row && typeof row.text === "string")
      .slice(-40)
      .map((row, index) => ({
        id: String(row.id || `old-${index}`),
        role: row.role === "user" ? "user" : "ai",
        text: row.text,
        tools: undefined,
        proposals: undefined,
        failed: false
      }));
  } catch {
    return [];
  }
};

const SUGGEST = ["把最后一段画面裁到 3 秒", "出一条雨夜灯笼的横图", "把这条时间线导出成 MP4"];

const secsText = (frames?: number) => `${(Number(frames || 0) / 24).toFixed(1)}s`;

/** 当前项目里可以被 @ 的对象：分镜词、素材、产出视频 */
function buildCandidates(project: Project | null): Candidate[] {
  if (!project) return [];
  const out: Candidate[] = [];
  for (const chapter of project.chapters || []) {
    for (const shot of chapter.shots || []) {
      out.push({
        key: `shot:${shot.id}`,
        kind: "shot",
        id: shot.id,
        label: `${chapter.title} / 第${shot.no}镜 ${shot.title}`,
        token: `第${shot.no}镜 ${shot.title}`,
        sub: (shot.prompt || "").replace(/\s+/g, " ").slice(0, 50) || "（还没写分镜词）"
      });
      for (const view of ["preview", "final"] as const) {
        const ref = shot[view];
        if (!ref?.rel) continue;
        out.push({
          key: `video:${shot.id}:${view}`,
          kind: "video",
          id: shot.id,
          view,
          label: `第${shot.no}镜 ${shot.title} · ${view === "final" ? "成品" : "预览"}`,
          token: `第${shot.no}镜${view === "final" ? "成品" : "预览"}视频`,
          sub: `${secsText(ref.length)}${ref.width && ref.height ? ` ${ref.width}×${ref.height}` : ""}（只读）`
        });
      }
    }
  }
  for (const asset of project.assets || []) {
    out.push({
      key: `asset:${asset.id}`,
      kind: "asset",
      id: asset.id,
      label: asset.name,
      token: `素材 ${asset.name}`,
      sub: `${asset.type}：${(asset.desc || "").replace(/\s+/g, " ").slice(0, 46) || "暂无描述"}`
    });
  }
  const order = { shot: 0, asset: 1, video: 2 } as const;
  return out.sort((a, b) => order[a.kind] - order[b.kind]);
}

export default function CopilotDock({
  open,
  onClose,
  project,
  onApplied
}: {
  open: boolean;
  onClose: () => void;
  project: Project | null;
  /** 改动应用成功后让外面重新拉一次项目，左边屏幕立刻是新内容 */
  onApplied?: () => void;
}) {
  const [bubbles, setBubbles] = useState<Bubble[]>(loadBubbles);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  // 接入状态：副驾面板顶部常驻显示，不用打开「接入」弹窗也能看到 agent 连没连上
  const [link, setLink] = useState<AgentLinkStatus | null>(null);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const candidates = useMemo(() => {
    const all = buildCandidates(project);
    if (!mention) return [];
    const q = mention.query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((c) => `${c.label} ${c.sub}`.toLowerCase().includes(q));
  }, [mention, project]);

  useEffect(() => {
    const keep = bubbles
      .filter((row) => row.role === "user" || row.text)
      .slice(-40)
      .map((row) => ({ id: row.id, role: row.role, text: row.text }));
    localStorage.setItem(STORE_KEY, JSON.stringify(keep));
  }, [bubbles]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const read = () =>
      agentApi
        .status()
        .then((res) => {
          if (alive) setLink(res.status);
        })
        .catch(() => {});
    void read();
    const timer = window.setInterval(read, 10000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 220);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    const box = listRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [bubbles, busy]);

  // 打开的栏目换了项目：还挂着的引用可能已经不属于这个项目，清掉
  useEffect(() => {
    setPicked([]);
    setMention(null);
  }, [project?.id]);

  const patch = useCallback((id: string, change: (row: Bubble) => Bubble) => {
    setBubbles((prev) => prev.map((row) => (row.id === id ? change(row) : row)));
  }, []);

  const onInputChange = (value: string, caret: number) => {
    setInput(value);
    const m = /@([^\s@]*)$/.exec(value.slice(0, caret));
    if (m) setMention({ query: m[1], start: caret - m[0].length, index: 0 });
    else setMention(null);
  };

  const insertPick = (cand: Candidate) => {
    const caret = inputRef.current?.selectionStart ?? input.length;
    const start = mention?.start ?? caret;
    const token = `@${cand.token} `;
    const next = input.slice(0, start) + token + input.slice(caret);
    setInput(next);
    setMention(null);
    setPicked((prev) => (prev.some((p) => p.key === cand.key) ? prev : [...prev, {
      key: cand.key,
      kind: cand.kind,
      id: cand.id,
      view: cand.view,
      label: cand.label,
      token: cand.token
    }]));
    requestAnimationFrame(() => {
      const el = inputRef.current;
      el?.focus();
      const pos = start + token.length;
      el?.setSelectionRange(pos, pos);
    });
  };

  const send = useCallback(
    async (raw?: string) => {
      const text = String(raw ?? input).trim();
      if (!text || busy) return;
      setInput("");
      setMention(null);
      const refs = picked.map((p) => ({ kind: p.kind, id: p.id, view: p.view }));
      setPicked([]);
      const history = [...bubbles, { id: `u-${Date.now()}`, role: "user" as const, text }];
      const aiId = `a-${Date.now()}`;
      setBubbles([...history, { id: aiId, role: "ai", text: "", tools: [] }]);
      setBusy(true);

      const payload = history
        .filter((row) => row.role === "user" || row.text)
        .slice(-20)
        .map((row) => ({ role: row.role === "user" ? "user" : "assistant", content: row.text }));

      const addTool = (name: string, state: ToolChip["state"], output?: string) => {
        patch(aiId, (row) => {
          const tools = [...(row.tools || [])];
          if (state === "run") tools.push({ name, state, output });
          else {
            const last = [...tools].reverse().find((tool) => tool.name === name && tool.state === "run");
            if (last) {
              last.state = state;
              last.output = output;
            } else tools.push({ name, state, output });
          }
          return { ...row, tools };
        });
      };

      try {
        const res = await fetch("/api/copilot/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messages: payload, projectId: project?.id || "", refs })
        });
        if (!res.ok || !res.body) {
          const detail = await res.text();
          throw new Error(detail.slice(0, 200) || `HTTP ${res.status}`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut = buffer.indexOf("\n");
          while (cut >= 0) {
            const line = buffer.slice(0, cut).trim();
            buffer = buffer.slice(cut + 1);
            cut = buffer.indexOf("\n");
            if (!line) continue;
            let event: Record<string, unknown>;
            try {
              event = JSON.parse(line);
            } catch {
              continue;
            }
            if (event.type === "tool") {
              addTool(String(event.name || ""), "run");
            } else if (event.type === "tool_done") {
              addTool(String(event.name || ""), event.ok ? "ok" : "err", String(event.output || ""));
            } else if (event.type === "proposal") {
              const proposal = event.proposal as Proposal | undefined;
              if (proposal?.changes?.length) {
                patch(aiId, (row) => ({ ...row, proposals: [...(row.proposals || []), { ...proposal, state: "pending" }] }));
              }
            } else if (event.type === "text") {
              patch(aiId, (row) => ({ ...row, text: `${row.text}${row.text ? "\n" : ""}${String(event.text || "")}` }));
            } else if (event.type === "error") {
              patch(aiId, (row) => ({ ...row, text: `${row.text ? `${row.text}\n` : ""}出错：${String(event.message || "")}`, failed: true }));
            }
          }
        }
      } catch (error) {
        patch(aiId, (row) => ({
          ...row,
          text: `${row.text ? `${row.text}\n` : ""}出错：${error instanceof Error ? error.message : String(error)}`,
          failed: true
        }));
      } finally {
        setBusy(false);
      }
    },
    [bubbles, busy, input, patch, picked, project?.id]
  );

  const setProposalState = (bubbleId: string, proposalId: string, state: Proposal["state"]) =>
    patch(bubbleId, (row) => ({
      ...row,
      proposals: (row.proposals || []).map((p) => (p.id === proposalId ? { ...p, state } : p))
    }));

  const applyProposal = async (bubbleId: string, proposal: Proposal) => {
    try {
      const body: Record<string, string> = {};
      for (const change of proposal.changes) body[change.field] = change.after;
      if (proposal.kind === "shot") await api.patchShot(proposal.projectId, proposal.targetId, body);
      else await api.patchAsset(proposal.projectId, proposal.targetId, body);
      setProposalState(bubbleId, proposal.id, "applied");
      toast(`已应用：「${proposal.label}」`);
      onApplied?.();
    } catch (error) {
      setProposalState(bubbleId, proposal.id, "err");
      toastError(error);
    }
  };

  const clear = () => {
    setBubbles([]);
    localStorage.removeItem(STORE_KEY);
  };

  const pickerOpen = Boolean(mention) && candidates.length > 0;

  return (
    <aside className={`dock${open ? " open" : ""}`} aria-hidden={!open}>
      <div className="dock-link">
        <span className={`agent-state ${link?.state || ""}`} title={linkDetail(link)}>
          <i className="engine-dot" />
          {linkText(link)}
        </span>
      </div>

      <div className="dock-head">
        <IconSpark size={15} />
        <h3>AI 副驾</h3>
        <div className="dock-spacer" />
        <button className="dock-icon" title="清空对话" onClick={clear}>
          清空
        </button>
        <button className="dock-icon" title="收起" onClick={onClose}>
          <IconX size={14} />
        </button>
      </div>

      <div className="dock-list" ref={listRef}>
        {bubbles.length === 0 && (
          <div className="dock-empty">
            <p>在这里说话，我直接动手：出图、裁片、改分镜词、改素材描述、导出成片。</p>
            <p className="dock-hint">输入 @ 可以引用左边屏幕里的分镜词、素材、产出的视频；改文字会先给你看差异，点「应用」才真正改。</p>
            <div className="dock-suggest">
              {SUGGEST.map((line) => (
                <button key={line} className="dock-chip" onClick={() => void send(line)}>
                  {line}
                </button>
              ))}
            </div>
          </div>
        )}
        {bubbles.map((row) => (
          <div key={row.id} className={`dock-msg ${row.role}${row.failed ? " err" : ""}`}>
            {row.tools && row.tools.length > 0 && (
              <div className="dock-tools">
                {row.tools.map((tool, index) => (
                  <span
                    key={`${tool.name}-${index}`}
                    className={`dock-tool ${tool.state}`}
                    title={tool.output || ""}
                  >
                    <i />
                    {TOOL_LABEL[tool.name] || tool.name}
                  </span>
                ))}
              </div>
            )}
            {(row.proposals || []).map((proposal) => (
              <div key={proposal.id} className={`dock-proposal ${proposal.state || "pending"}`}>
                <div className="dock-proposal-head">
                  <span className="dock-proposal-tag">改动预览</span>
                  <span className="dock-proposal-label" title={proposal.label}>{proposal.label}</span>
                </div>
                {proposal.changes.map((change) => (
                  <div key={change.field} className="dock-proposal-change">
                    <div className="dock-proposal-field">{change.fieldLabel}</div>
                    <pre className="dock-proposal-text">{change.after}</pre>
                    <details className="dock-proposal-before">
                      <summary>看改前</summary>
                      <pre>{change.before || "（空）"}</pre>
                    </details>
                  </div>
                ))}
                {proposal.state === "pending" && (
                  <div className="dock-proposal-foot">
                    <button className="btn primary sm" onClick={() => void applyProposal(row.id, proposal)}>
                      应用
                    </button>
                    <button className="btn ghost sm" onClick={() => setProposalState(row.id, proposal.id, "ignored")}>
                      忽略
                    </button>
                  </div>
                )}
                {proposal.state === "applied" && <div className="dock-proposal-note ok">已写入</div>}
                {proposal.state === "ignored" && <div className="dock-proposal-note">已忽略，没改动</div>}
                {proposal.state === "err" && <div className="dock-proposal-note err">写入失败，看下面的错误</div>}
              </div>
            ))}
            {row.text ? <p>{row.text}</p> : row.role === "ai" && busy ? <p className="dock-thinking">在想…</p> : null}
          </div>
        ))}
      </div>

      <div className="dock-input">
        {pickerOpen && (
          <div className="dock-picker" role="listbox">
            {candidates.map((cand, index) => (
              <button
                key={cand.key}
                className={`dock-picker-row${index === (mention?.index || 0) ? " active" : ""}`}
                ref={(el) => {
                  if (el && index === (mention?.index || 0)) el.scrollIntoView({ block: "nearest" });
                }}
                onMouseEnter={() => mention && setMention({ ...mention, index })}
                onClick={() => insertPick(cand)}
              >
                <span className={`dock-picker-kind ${cand.kind}`}>{KIND_LABEL[cand.kind]}</span>
                <span className="dock-picker-label">{cand.label}</span>
                <span className="dock-picker-sub">{cand.sub}</span>
              </button>
            ))}
          </div>
        )}

        {picked.length > 0 && (
          <div className="dock-refs">
            {picked.map((ref) => (
              <span key={ref.key} className={`dock-ref ${ref.kind}`} title={ref.label}>
                <b>{KIND_LABEL[ref.kind]}</b>
                {ref.token}
                <button
                  className="dock-ref-x"
                  title="取消引用"
                  onClick={() => setPicked((prev) => prev.filter((p) => p.key !== ref.key))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={inputRef}
          rows={2}
          value={input}
          placeholder="让 AI 干活。输入 @ 引用分镜词 / 素材 / 产出视频"
          onChange={(event) => onInputChange(event.target.value, event.target.selectionStart ?? event.target.value.length)}
          onKeyDown={(event) => {
            if (pickerOpen) {
              const total = candidates.length;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const dir = event.key === "ArrowDown" ? 1 : -1;
                setMention((m) => (m ? { ...m, index: (m.index + dir + total) % total } : m));
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                insertPick(candidates[Math.min(mention?.index || 0, total - 1)]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setMention(null);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <button className="btn primary sm" disabled={busy || !input.trim()} onClick={() => void send()}>
          {busy ? "干活中" : "发送"}
        </button>
      </div>
    </aside>
  );
}
