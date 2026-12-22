import { useCallback, useEffect, useState } from "react";
import { interactiveGames } from "../api";
import { toastError } from "../toast";
import type { InteractiveGame, InteractiveGamePayload, InteractiveMediaGroup } from "../types";
import { InteractiveMediaShelf } from "./InteractiveMediaShelf";
import { GameAssetShelf } from "./GameAssetShelf";
import { IconFilm, IconFolder, IconSpark } from "../icons";
import "../interactive-hub.css";

const baseName = (rel: string) => rel.split("\\").join("/").split("/").pop() || rel;

/**
 * 互动影游作品的「资产库」：作品素材在作品自己的 media 目录里，短剧项目的资产货架看不到，
 * 所以作品上下文下这一页按短剧资产库的口径管素材——角色 / 场景 / 道具，一条一份提示词、一条条出图，
 * 下面再列这件作品的片源和每个节点挂了哪一条。
 */
export function GameAssetsView({
  game,
  onOpenEditor
}: {
  game: InteractiveGame;
  onOpenEditor: (nodeId?: string) => void;
}) {
  const [data, setData] = useState<InteractiveGamePayload | null>(null);
  const [groups, setGroups] = useState<InteractiveMediaGroup[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [detail, media] = await Promise.all([interactiveGames.get(game.id), interactiveGames.media()]);
      setData(detail);
      setGroups(media.games || []);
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

  const group = groups.find((item) => item.id === game.id) || null;
  const nodes = data?.story.nodes || [];
  const mounted = nodes.filter((node) => node.media?.rel);
  const loose = nodes.filter((node) => !node.media?.rel);

  return (
    <div className="gx-wrap">
      <div className="gx-head">
        <div className="gx-head-main">
          <h2 className="gx-title">{game.title}</h2>
          <div className="gx-sub">
            <span className="gx-chip">互动影游 · 作品素材</span>
            <span>{game.aspect}</span>
            <span>{nodes.length} 节点</span>
            <span>
              {group ? `${group.count} 个片源` : "0 个片源"}
              {group && group.bytes ? ` · ${(group.bytes / 1024 / 1024).toFixed(1)} MB` : ""}
            </span>
            <span>改于 {new Date(game.updatedAt).toLocaleString("zh-CN", { hour12: false })}</span>
          </div>
        </div>
        <span className="gx-spacer" />
        <button className="btn ghost sm" onClick={() => void refresh()} disabled={busy}>
          {busy ? "读中…" : "刷新"}
        </button>
        <button className="btn primary sm" onClick={() => onOpenEditor()}>
          <IconSpark size={13} /> 去编辑器
        </button>
      </div>

      <div className="gx-card">
        <div className="gx-card-head">
          <b>素材库 · 角色 / 场景 / 道具</b>
          <span className="gx-dim">一条素材一份提示词；出图落进作品素材，节点参考图、绑镜头都能直接用</span>
        </div>
        <GameAssetShelf gid={game.id} aspect={game.aspect} onFilesChanged={() => void refresh()} />
      </div>

      <InteractiveMediaShelf lockTo={game.id} />

      <div className="gx-card">
        <div className="gx-card-head">
          <b>节点片源挂载</b>
          <span className="gx-dim">
            {mounted.length} / {nodes.length} 个节点挂了片源
          </span>
        </div>
        {!mounted.length && (
          <div className="gx-hint">
            <IconFolder size={14} />
            <div>
              <b>这件作品还没有片源。</b>
              {loose.length ? ` ${loose.length} 个节点现在是空画面（只有画面描述）。` : ""}
              去编辑器点「导入分镜」，把某个短剧项目的镜头片源复制进来；节点就逐条挂上了。
              <div className="gx-hint-actions">
                <button className="btn ghost sm" onClick={() => onOpenEditor()}>
                  去编辑器导入分镜
                </button>
              </div>
            </div>
          </div>
        )}
        {!!mounted.length && (
          <div className="gx-list">
            {mounted.map((node) => (
              <button key={node.id} className="gx-list-row" onClick={() => onOpenEditor(node.id)} title="去编辑器改这个节点">
                <span className="gx-c-code">{node.code}</span>
                <span className="gx-list-title">{node.title || "（没写标题）"}</span>
                <span className="gx-media">
                  <IconFilm size={12} /> {baseName(node.media.rel)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
