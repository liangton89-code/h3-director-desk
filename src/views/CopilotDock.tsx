// 右侧 AI 副驾：面板只管对话，实际执行交给当前已接入的外部 agent（由服务端转发）。
// 输入 @ 可以引用左边屏幕里的分镜词 / 素材 / 产出视频；改写文字时先给差异预览，点「应用」才落盘。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, agent as agentApi } from "../api";
import { linkDetail, linkText } from "../agentLink";
import { toast, toastError } from "../toast";
import type { AgentLinkStatus, Project } from "../types";
import { IconSpark, IconX } from "../icons";

type ToolChip = { callId: string; name: string; state: "run" | "ok" | "err"; detail?: string };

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

interface Bubble {
  id: string;
  role: "user" | "ai";
  text: string;
  tools?: ToolChip[];
  proposals?: Proposal[];
  consents?: Consent[];
  failed?: boolean;
}

/** 副驾登记、等主人点头的写操作；点「执行」由工作台本机直接跑掉 */
type Consent = {
  id: string;
  tool: string;
  summary: string;
  state: "pending" | "done" | "cancel" | "err";
  result?: string;
};

/** 输入框里 @ 到的一个对象 */
type Picked = { key: string; kind: "shot" | "asset" | "video"; id: string; view?: "preview" | "final"; label: string; token: string };

type Candidate = Picked & { sub: string };

const STORE_KEY = "h3desk:copilot:v2";
const SESSION_KEY = "h3desk:copilot:session";
const AGENT_KEY = "h3desk:copilot:agent";
const sessionStoreKey = (key: string) => (key ? `${SESSION_KEY}:${key}` : SESSION_KEY);

const KIND_LABEL: Record<Picked["kind"], string> = { shot: "分镜词", asset: "素材", video: "产出视频" };

type ScopeKind = "shot" | "asset" | "story_topic" | "story_outline" | "story_episode" | "story_review";
type DockScope = { kind: ScopeKind; id: string; view?: string };

function suggestionsFor(scope: DockScope | null | undefined): string[] {
  if (!scope) return [];
  switch (scope.kind) {
    case "shot":
      return ["改写当前镜头的分镜词", "检查当前镜头的提示词有没有问题"];
    case "asset":
      return ["补全当前素材的一致性描述", "检查当前素材的描述"];
    case "story_topic":
      return ["完善当前选题", "检查当前选题哪里还能改"];
    case "story_outline":
      return ["完善当前大纲", "检查当前大纲哪里还能改"];
    case "story_episode":
      return ["修改当前这一集剧本", "检查当前这一集剧本"];
    case "story_review":
      return ["审核当前这一集剧本", "按审核意见修正当前这一集"];
    default:
      return [];
  }
}

const toolLabel = (name: string) => name.replace(/^mcp__[^_]+__/, "");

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

function findShotLabel(project: Project | null, shotId: string): string {
  for (const chapter of project?.chapters || []) {
    const shot = (chapter.shots || []).find((row) => row.id === shotId);
    if (shot) return `${chapter.title} / 第${shot.no}镜 ${shot.title}`;
  }
  return "";
}

function scopeLabel(project: Project | null, scope: DockScope): { tag: string; text: string; title: string } {
  if (scope.kind === "shot") {
    return {
      tag: "当前镜头",
      text: findShotLabel(project, scope.id) || scope.id,
      title: "当前选中的镜头会自动作为这轮唯一可改的对象"
    };
  }
  if (scope.kind === "asset") {
    const asset = (project?.assets || []).find((row) => row.id === scope.id);
    return { tag: "当前素材", text: asset?.name || scope.id, title: "当前查看/选中的素材是这轮唯一可改的对象" };
  }
  const story = (project?.story || {}) as Project["story"] & {
    topic?: unknown;
    outline?: unknown;
    episodes?: Record<string, { scenes?: unknown[] }>;
  };
  if (scope.kind === "story_topic") {
    return { tag: "当前卡片", text: story?.topic ? "选题" : "选题（空）", title: "这轮只处理剧本页的选题卡" };
  }
  if (scope.kind === "story_outline") {
    return { tag: "当前卡片", text: story?.outline ? "大纲" : "大纲（空）", title: "这轮只处理剧本页的大纲卡" };
  }
  const no = Number(scope.id) || 1;
  if (scope.kind === "story_episode") {
    return { tag: "当前剧本", text: `第${no}集`, title: "这轮只处理剧本页当前选中的这一集剧本" };
  }
  return { tag: "当前审核", text: `第${no}集审核`, title: "这轮只处理剧本页当前这一集的审核卡" };
}

function loadBubbles(): Bubble[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function CopilotDock({
  open,
  onClose,
  project,
  onApplied,
  scope
}: {
  open: boolean;
  onClose: () => void;
  project: Project | null;
  /** 改动应用成功后让外面重新拉一次项目，左边屏幕立刻是新内容 */
  onApplied?: () => void;
  /** 当前界面选中的对象：没 @ 任何东西时，它就是这轮的修改目标 */
  scope?: DockScope | null;
}) {
  const [bubbles, setBubbles] = useState<Bubble[]>(loadBubbles);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<AgentLinkStatus | null>(null);
  const [agentKey, setAgentKey] = useState<string>(() => localStorage.getItem(AGENT_KEY) || "");
  const [sessionId, setSessionId] = useState<string>(() => {
    const picked = localStorage.getItem(AGENT_KEY) || "";
    return localStorage.getItem(sessionStoreKey(picked)) || "";
  });
  const [picked, setPicked] = useState<Picked[]>([]);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const allClients = link?.clients || [];
  // 同一个 agent 可能有很多个历史 pid（每次重开 MCP 都会变），下拉里按名字合并成一项
  const agentOptions = (() => {
    const pickedAgents = new Map<string, (typeof allClients)[number]>();
    for (const row of allClients) {
      const name = row.label || row.name || row.key;
      // DSH（DeepSeek Harness）已从工作台移除，历史报到记录也不显示
      if (/dsh|deepseek\s*harness/i.test(`${row.key || ""} ${row.name || ""} ${row.label || ""}`)) continue;
      const prev = pickedAgents.get(name);
      const score = (item: typeof row) => (item.online ? 1e15 : 0) + item.lastSeen;
      if (!prev || score(row) > score(prev)) pickedAgents.set(name, row);
    }
    return [...pickedAgents.values()].sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen);
  })();
  const selectedAgent =
    allClients.find((row) => row.key === agentKey) || agentOptions.find((row) => row.online) || agentOptions[0] || null;

  const candidates = useMemo(() => {
    const all = buildCandidates(project);
    if (!mention) return [];
    const q = mention.query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((c) => `${c.label} ${c.sub}`.toLowerCase().includes(q));
  }, [mention, project]);

  const pickAgent = useCallback((key: string) => {
    setAgentKey(key);
    if (key) localStorage.setItem(AGENT_KEY, key);
    else localStorage.removeItem(AGENT_KEY);
    setSessionId(localStorage.getItem(sessionStoreKey(key)) || "");
  }, []);

  useEffect(() => {
    const keep = bubbles.filter((row) => row.role === "user" || row.text || row.tools?.length || row.proposals?.length).slice(-40);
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
    if (!link) return;
    const clients = link.clients || [];
    if (!clients.length) return;
    // 一次性迁移：副驾默认对象改回豆包（豆包带工具，能在左边真改项目；直连模型只会聊天）
    const MIGRATED = "h3desk:copilot:default-doubao";
    if (!localStorage.getItem(MIGRATED)) {
      localStorage.setItem(MIGRATED, "1");
      const doubao = clients.find((row) => row.key === "doubao");
      if (doubao) {
        pickAgent("doubao");
        return;
      }
    }
    const current = clients.find((row) => row.key === agentKey);
    if (current && !current.online) {
      const same = clients.find(
        (row) => row.online && (row.label || row.name) === (current.label || current.name)
      );
      if (same) {
        pickAgent(same.key);
        return;
      }
    }
    if (!current) {
      const next = clients.find((row) => row.online) || clients[0];
      if (next) pickAgent(next.key);
    }
  }, [link, agentKey, pickAgent]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 220);
    return () => window.clearTimeout(t);
  }, [open]);

  // 面板上没对话时，把工作台记着的最近几轮拉回来——豆包换了会话也不至于失忆
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const pid = project?.id || "";
    fetch(`/api/copilot/thread?projectId=${encodeURIComponent(pid)}`)
      .then((res) => res.json())
      .then((data) => {
        if (!alive || !data?.ok) return;
        const turns = Array.isArray(data.turns) ? data.turns : [];
        if (!turns.length) return;
        setBubbles((prev) => {
          if (prev.length) return prev;
          return turns.slice(-8).map((turn: { role: string; text: string; at?: number }, index: number) => ({
            id: `h-${index}-${turn.at || index}`,
            role: turn.role === "user" ? "user" : "ai",
            text: String(turn.text || "")
          })) as Bubble[];
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, project?.id]);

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
    setPicked((prev) =>
      prev.some((p) => p.key === cand.key)
        ? prev
        : [
            ...prev,
            {
              key: cand.key,
              kind: cand.kind,
              id: cand.id,
              view: cand.view,
              label: cand.label,
              token: cand.token
            }
          ]
    );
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
      const scopeBody = scope || null;
      setPicked([]);
      const aiId = `a-${Date.now()}`;
      setBubbles((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text }, { id: aiId, role: "ai", text: "", tools: [] }]);
      setBusy(true);

      // 看门狗：豆包窗口没接住、或回复一直没回落时，别让面板永远停在「思考中」
      window.setTimeout(() => {
        setBubbles((prev) =>
          prev.map((row) =>
            row.id === aiId && !row.text
              ? { ...row, text: "（等了 4 分钟没有回音，可能豆包窗口没接住。已自动解锁，直接再发一次这条就行。）", failed: true }
              : row
          )
        );
        setBusy(false);
      }, 240000);

      const addTool = (callId: string, name: string, state: ToolChip["state"], detail?: string) => {
        patch(aiId, (row) => {
          const tools = [...(row.tools || [])];
          const hit = tools.find((tool) => tool.callId === callId);
          if (hit) {
            hit.name = name || hit.name;
            hit.state = state;
            if (detail !== undefined) hit.detail = detail;
          } else {
            tools.push({ callId, name, state, detail });
          }
          return { ...row, tools };
        });
      };

      try {
        const res = await fetch("/api/copilot/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message: text,
            sessionId,
            projectId: project?.id || "",
            projectTitle: project?.title || "",
            agentKey: selectedAgent?.key || "",
            refs,
            scope: scopeBody
          })
        });
        if (!res.ok || !res.body) {
          let detail = "";
          try {
            const data = await res.json();
            detail = String(data?.error || "");
          } catch {
            detail = "";
          }
          throw new Error(detail || `HTTP ${res.status}`);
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
            let event: Record<string, any>;
            try {
              event = JSON.parse(line);
            } catch {
              continue;
            }
            if (event.type === "session" && event.sessionId) {
              const next = String(event.sessionId);
              setSessionId(next);
              localStorage.setItem(sessionStoreKey(selectedAgent?.key || ""), next);
            } else if (event.type === "tool_call") {
              addTool(String(event.callId || `c-${Date.now()}`), String(event.tool || "工具"), "run");
            } else if (event.type === "tool_result") {
              addTool(
                String(event.callId || ""),
                "",
                event.status === "completed" ? "ok" : "err",
                typeof event.result === "string" ? event.result.slice(0, 2000) : ""
              );
            } else if (event.type === "consent") {
              const one: Consent = {
                id: String(event.actionId || `k-${Date.now()}`),
                tool: String(event.tool || "工具"),
                summary: String(event.summary || "执行这个动作"),
                state: "pending"
              };
              patch(aiId, (row) => ({
                ...row,
                consents: [...(row.consents || []), one]
              }));
            } else if (event.type === "proposal") {
              const proposal = event.proposal as Proposal | undefined;
              if (proposal?.changes?.length) {
                const blockText = String((proposal as unknown as { sourceBlock?: string }).sourceBlock || "");
                patch(aiId, (row) => {
                  // 同一段词别既在正文里又在预览里：把代码块从正文剥掉
                  let text = row.text || "";
                  if (blockText && text.includes(blockText)) text = text.split(blockText).join("");
                  text = text.replace(/```(?:prompt|分镜词|text|txt)[^\r\n]*\r?\n[\s\S]*?```/gi, "");
                  text = text.trim();
                  return {
                    ...row,
                    text: text || "已生成改动预览，确认无误点「应用」写入。",
                    proposals: [...(row.proposals || []), { ...proposal, state: "pending" }]
                  };
                });
              }
            } else if (event.type === "text") {
              const piece = String(event.text || "");
              if (piece) patch(aiId, (row) => ({ ...row, text: row.text ? `${row.text}\n${piece}` : piece }));
            } else if (event.type === "final") {
              const piece = String(event.text || "");
              if (piece) patch(aiId, (row) => ({ ...row, text: row.text || piece }));
            } else if (event.type === "error") {
              patch(aiId, (row) => ({
                ...row,
                text: `${row.text ? `${row.text}\n` : ""}出错：${String(event.message || "")}`,
                failed: true
              }));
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
        onApplied?.();
        setBusy(false);
      }
    },
    [busy, input, onApplied, patch, picked, project?.id, project?.title, scope, selectedAgent, sessionId]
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

  const runConsent = async (bubbleId: string, consent: Consent, decision: "approve" | "cancel") => {
    const setState = (state: Consent["state"], result?: string) =>
      patch(bubbleId, (row) => ({
        ...row,
        consents: (row.consents || []).map((one) => (one.id === consent.id ? { ...one, state, result } : one))
      }));
    try {
      const res = await fetch("/api/copilot/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project?.id || "", actionId: consent.id, decision })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) throw new Error(String(data?.error || `HTTP ${res.status}`));
      if (data.cancelled) {
        setState("cancel");
        return;
      }
      setState("done", String(data.result || ""));
      toast(`已执行：${consent.summary}`);
      onApplied?.();
    } catch (error) {
      setState("err", error instanceof Error ? error.message : String(error));
      toastError(error);
    }
  };

  const clear = () => {
    setBubbles([]);
    localStorage.removeItem(STORE_KEY);
    localStorage.removeItem(SESSION_KEY);
    if (agentKey) localStorage.removeItem(sessionStoreKey(agentKey));
    setSessionId("");
  };

  const pickerOpen = Boolean(mention) && candidates.length > 0;

  return (
    <aside className={`dock${open ? " open" : ""}`} aria-hidden={!open}>
      <div className="dock-link">
        <span className={`agent-state ${link?.state || ""}`} title={linkDetail(link)}>
          <i className="engine-dot" />
          {linkText(link)}
        </span>
        <select
          className="dock-agent-select"
          aria-label="选择要对话的 agent"
          title="选择要与哪个已接入的 agent 对话"
          value={selectedAgent?.key || ""}
          onChange={(event) => pickAgent(event.target.value)}
        >
          {agentOptions.length ? (
            agentOptions.map((row) => (
              <option key={row.key} value={row.key}>
                {row.label}
                {row.online
                  ? row.pid
                    ? ` · pid ${row.pid}`
                    : " · 在线"
                  : /豆包|doubao/i.test(row.name || "")
                    ? " · 桌面端"
                    : "（离线）"}
              </option>
            ))
          ) : (
            <option value="">本机 DSH（自动启动）</option>
          )}
        </select>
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
            <p>在这里说话，交给当前接入的 AI 副驾直接动手：读剧本、拆分镜、改提示词、补资产、导出时间线。</p>
            <p className="dock-hint">
              副驾只处理左边当前正在编辑/选中的那一个对象，不会改其他对象或整个项目；没选中对象时只能查看，写入会被拦截。输入 @ 只作只读参考。当前项目：
              {project ? project.title : "未选择"}。
            </p>
            {suggestionsFor(scope).length > 0 && (
              <div className="dock-suggest">
                {suggestionsFor(scope).map((line) => (
                  <button key={line} className="dock-chip" onClick={() => void send(line)}>
                    {line}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {bubbles.map((row) => (
          <div key={row.id} className={`dock-msg ${row.role}${row.failed ? " err" : ""}`}>
            {row.tools && row.tools.length > 0 && (
              <div className="dock-tools">
                {row.tools.map((tool) => (
                  <span key={tool.callId} className={`dock-tool ${tool.state}`} title={tool.detail || ""}>
                    <i />
                    {toolLabel(tool.name)}
                  </span>
                ))}
              </div>
            )}
            {(row.consents || []).map((consent) => (
              <div key={consent.id} className={`dock-consent ${consent.state}`}>
                <div className="dock-consent-head">
                  <span className="dock-consent-tag">要你点头</span>
                  <span className="dock-consent-tool">{consent.tool}</span>
                </div>
                <div className="dock-consent-summary">{consent.summary}</div>
                {consent.state === "pending" && (
                  <div className="dock-consent-foot">
                    <button className="btn primary sm" onClick={() => void runConsent(row.id, consent, "approve")}>
                      执行
                    </button>
                    <button className="btn ghost sm" onClick={() => void runConsent(row.id, consent, "cancel")}>
                      取消
                    </button>
                  </div>
                )}
                {consent.state === "done" && <div className="dock-consent-note ok">已执行{consent.result ? `：${consent.result.slice(0, 300)}` : ""}</div>}
                {consent.state === "cancel" && <div className="dock-consent-note">已取消，没动数据</div>}
                {consent.state === "err" && <div className="dock-consent-note err">{consent.result || "执行失败"}</div>}
              </div>
            ))}
            {(row.proposals || []).map((proposal) => (
              <div key={proposal.id} className={`dock-proposal ${proposal.state || "pending"}`}>
                <div className="dock-proposal-head">
                  <span className="dock-proposal-tag">改动预览</span>
                  <span className="dock-proposal-label" title={proposal.label}>
                    {proposal.label}
                  </span>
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
            {row.text ? <p>{row.text}</p> : row.role === "ai" && busy ? <p className="dock-thinking">思考中…</p> : null}
          </div>
        ))}
      </div>

      <div className="dock-input">
        {!scope && picked.length === 0 && (
          <div className="dock-hint">左边没有选中可编辑的对象：这轮只能查看，改动会被拦下。</div>
        )}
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

        {(picked.length > 0 || scope) && (
          <div className="dock-refs">
            {scope &&
              (() => {
                const label = scopeLabel(project, scope);
                return (
                  <span className={`dock-ref ${scope.kind === "asset" ? "asset" : "shot"}`} title={label.title}>
                    <b>{label.tag}</b>
                    {label.text}
                  </span>
                );
              })()}
            {picked.map((ref) => (
              <span key={ref.key} className={`dock-ref ${ref.kind}`} title={`${ref.label}（只读参考）`}>
                <b>{KIND_LABEL[ref.kind]}参考</b>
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
          placeholder={
            selectedAgent
              ? `对 ${selectedAgent.label} 说点什么…（输入 @ 引用分镜词 / 素材 / 产出视频）`
              : "直接说要做什么（输入 @ 引用分镜词 / 素材 / 产出视频）"
          }
          onChange={(e) => onInputChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onKeyDown={(e) => {
            if (pickerOpen) {
              const total = candidates.length;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const dir = e.key === "ArrowDown" ? 1 : -1;
                setMention((m) => (m ? { ...m, index: (m.index + dir + total) % total } : m));
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                insertPick(candidates[Math.min(mention?.index || 0, total - 1)]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMention(null);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="btn primary sm" disabled={busy || !input.trim()} onClick={() => void send()}>
          {busy ? "执行中…" : "发送"}
        </button>
      </div>
    </aside>
  );
}
