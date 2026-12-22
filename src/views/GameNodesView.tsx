import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { interactiveGames } from "../api";
import { toastError } from "../toast";
import type { InteractiveGame, InteractiveGamePayload, InteractiveNodeKind } from "../types";
import { IconBranch, IconFilm, IconRefresh } from "../icons";
import "../interactive-hub.css";

const KIND_LABEL: Record<InteractiveNodeKind, string> = {
  scene: "剧情",
  qte: "限时 QTE",
  explore: "移动探索",
  drag: "道具解谜",
  ending: "结局"
};

const ENDING_LABEL: Record<string, string> = {
  good: "好结局",
  bad: "坏结局",
  true: "真结局",
  hidden: "隐藏结局",
  neutral: "普通结局"
};

const baseName = (rel: string) => rel.split("\\").join("/").split("/").pop() || rel;

/**
 * 互动影游作品的「分镜编辑台」：作品没有短剧的章 / 镜，它是一张节点树，
 * 所以这里按节点逐条列成表，点一行跳到互动影游编辑器里改那一条。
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
  const [data, setData] = useState<InteractiveGamePayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [only, setOnly] = useState<"all" | "branch" | "ending">("all");
  /** 右侧副驾展开时主区只剩五百多，窄了就少显示两列，别让表格挤成一团 */
  const [narrow, setNarrow] = useState(false);
  const obsRef = useRef<ResizeObserver | null>(null);
  /* 表格要等 story 读回来才渲染，所以用 callback ref 挂观测，别指望首次 effect */
  const attachWrap = useCallback((node: HTMLDivElement | null) => {
    obsRef.current?.disconnect();
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 720));
    observer.observe(node);
    obsRef.current = observer;
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await interactiveGames.get(game.id);
      setData(res);
    } catch (error) {
      toastError(error);
    }
  }, [game.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = async () => {
    setBusy(true);
    await load();
    setBusy(false);
  };

  const story = data?.story;
  const rows = useMemo(() => {
    if (!story) return [];
    return story.nodes.filter((node) => {
      if (only === "ending") return node.kind === "ending";
      if (only === "branch") return node.choices.length > 0;
      return true;
    });
  }, [story, only]);

  const mediaNodes = story ? story.nodes.filter((node) => node.media?.rel).length : 0;

  if (!story) {
    return <div className="gx-empty">正在读作品《{game.title}》…</div>;
  }

  return (
    <div className={`gx-wrap${narrow ? " narrow" : ""}`} ref={attachWrap}>
      <div className="gx-head">
        <div className="gx-head-main">
          <h2 className="gx-title">{story.title || game.title}</h2>
          <div className="gx-sub">
            <span className="gx-chip">
              <IconBranch size={12} /> 互动影游 · 节点树
            </span>
            <span>{story.aspect}</span>
            <span>{story.nodes.length} 节点</span>
            <span>{story.nodes.filter((n) => n.choices.length > 0).length} 个抉择点</span>
            <span>{story.nodes.filter((n) => n.kind === "ending").length} 个结局</span>
            <span>
              片源 {mediaNodes} / {story.nodes.length}
            </span>
          </div>
        </div>
        <span className="gx-spacer" />
        <button className="btn ghost sm" onClick={() => void refresh()} disabled={busy}>
          <IconRefresh size={13} /> {busy ? "读中…" : "刷新"}
        </button>
        <button className="btn primary sm" onClick={onOpenEditor}>
          <IconBranch size={13} /> 打开编辑器
        </button>
      </div>

      <div className="gx-note">
        互动影游的分镜就是这张节点表：一个节点一条画面 + 一段台词，分支挂在节点的选项上。这里的改动会直接落到编辑器，
        点任意一行跳过去改那一条。
      </div>

      <div className="gx-filters">
        {(
          [
            ["all", `全部 ${story.nodes.length}`],
            ["branch", `有抉择 ${story.nodes.filter((n) => n.choices.length > 0).length}`],
            ["ending", `结局 ${story.nodes.filter((n) => n.kind === "ending").length}`]
          ] as const
        ).map(([key, label]) => (
          <button key={key} className={`gx-filter${only === key ? " on" : ""}`} onClick={() => setOnly(key)}>
            {label}
          </button>
        ))}
      </div>

      <div className="gx-table">
        <div className="gx-row gx-th">
          <span className="gx-c-no">#</span>
          <span className="gx-c-code">场</span>
          <span className="gx-c-title">节点 / 台词</span>
          <span className="gx-c-kind">类型</span>
          <span className="gx-c-choice">选项</span>
          <span className="gx-c-media">片源</span>
        </div>
        {rows.map((node, index) => {
          const isStart = node.id === story.startNodeId;
          const line = (node.dialogue || node.note || "").replace(/\s+/g, " ").trim();
          return (
            <div
              key={node.id}
              className={`gx-row${isStart ? " start" : ""}${node.kind === "ending" ? " ending" : ""}`}
              onClick={() => onOpenNode(node.id)}
              title="点一下到编辑器里改这个节点"
            >
              <span className="gx-c-no">{index + 1}</span>
              <span className="gx-c-code">{node.code}</span>
              <span className="gx-c-title">
                <b>{node.title || "（没写标题）"}</b>
                {isStart && <i className="gx-badge start">起点</i>}
                {node.kind === "ending" && <i className="gx-badge end">{ENDING_LABEL[node.ending?.kind || "neutral"]}</i>}
                {line && line !== node.title && <span className="gx-line">{line.slice(0, 140)}</span>}
                {narrow && (
                  <span className="gx-line gx-line-media">
                    {node.media?.rel ? (
                      <>
                        <IconFilm size={11} /> {baseName(node.media.rel)}
                      </>
                    ) : (
                      "未挂片源"
                    )}
                  </span>
                )}
              </span>
              <span className="gx-c-kind">{KIND_LABEL[node.kind]}</span>
              <span className="gx-c-choice">
                {node.choices.length ? (
                  <span className="gx-choices" title={node.choices.map((c) => c.label).join(" / ")}>
                    {node.choices.length} 条
                  </span>
                ) : (
                  <span className="gx-dim">—</span>
                )}
              </span>
              <span className="gx-c-media">
                {node.media?.rel ? (
                  <span className="gx-media" title={node.media.rel}>
                    <IconFilm size={12} /> {baseName(node.media.rel)}
                  </span>
                ) : (
                  <span className="gx-dim">未挂片源</span>
                )}
              </span>
            </div>
          );
        })}
        {!rows.length && <div className="gx-empty">这一类还没有节点。</div>}
      </div>
    </div>
  );
}

