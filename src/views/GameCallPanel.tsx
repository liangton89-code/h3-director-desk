import { useCallback, useEffect, useMemo, useState } from "react";
import { interactiveGames } from "../api";
import { toastError } from "../toast";
import type { InteractiveGame, InteractiveSource } from "../types";
import { IconFilm, IconLayers, IconPlay, IconRefresh } from "../icons";
import "../interactive-hub.css";

/**
 * 影游侧的「画面生产」入口——只有调用，没有自己的生产界面。
 *
 * 素材图、分镜图、每一镜的片全部在短剧项目里按原来那套界面做（分镜编辑台 / 资产库），
 * 这里只负责把主人送过去：挑一个短剧项目 → 打开它的分镜编辑台或资产库 →
 * 回到作品里绑镜头、取图取片、加玩法。影游这边不出图也不出片。
 */
export function GameCallPanel({
  game,
  mode,
  onOpenProject,
  onBack
}: {
  game: InteractiveGame;
  mode: "shots" | "assets";
  onOpenProject: (projectId: string, mode: "shots" | "assets") => void;
  onBack: () => void;
}) {
  const [sources, setSources] = useState<InteractiveSource[]>([]);
  const [linked, setLinked] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [src, payload] = await Promise.all([interactiveGames.sources(), interactiveGames.get(game.id)]);
      setSources(src.projects || []);
      const counts: Record<string, number> = {};
      for (const node of payload.story?.nodes || []) {
        const pid = node.link?.projectId;
        if (!pid) continue;
        counts[pid] = (counts[pid] || 0) + 1;
      }
      setLinked(counts);
    } catch (error) {
      toastError(error);
    } finally {
      setLoading(false);
    }
  }, [game.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const bound = useMemo(
    () => sources.filter((item) => linked[item.id]).sort((a, b) => (linked[b.id] || 0) - (linked[a.id] || 0)),
    [sources, linked]
  );
  const others = useMemo(() => sources.filter((item) => !linked[item.id]), [sources, linked]);
  const totalLinked = Object.values(linked).reduce((sum, n) => sum + n, 0);

  const open = (id: string) => onOpenProject(id, mode);

  return (
    <div className="gcp">
      <div className="gcp-head">
        <div>
          <h2 className="gcp-title">
            {mode === "shots" ? "分镜编辑台" : "素材管理"}
            <span className="gcp-tag">· 走短剧那一套</span>
          </h2>
          <p className="gcp-sub">
            作品《{game.title}》不在这里出图出片。素材图、分镜图、每一镜的片都在短剧项目里，按原来一模一样的界面和逻辑做；
            这边只把你送过去，回来后在作品里绑镜头、取图取片、加玩法。
          </p>
        </div>
        <div className="gcp-acts">
          <button className="btn ghost sm" onClick={() => void load()} disabled={loading}>
            <IconRefresh size={13} /> {loading ? "读…" : "刷新"}
          </button>
          <button className="btn sm" onClick={onBack}>
            <IconPlay size={13} /> 回作品编辑器
          </button>
        </div>
      </div>

      <div className="gcp-stat mono">
        {sources.length} 个短剧项目 · 本作品已绑 {bound.length} 个项目 / {totalLinked} 条镜头
      </div>

      {bound.length > 0 && (
        <section className="gcp-sec">
          <div className="gcp-sec-head">这部作品在用的短剧项目</div>
          {bound.map((item) => (
            <div className="gcp-row" key={item.id}>
              <div className="gcp-row-main">
                <div className="gcp-row-title">{item.title}</div>
                <div className="gcp-row-meta mono">
                  {item.aspect} · {item.chapters} 章 · {item.shots} 镜 · 已绑 {linked[item.id]} 条
                </div>
              </div>
              <div className="gcp-row-acts">
                <button className="btn sm" onClick={() => open(item.id)}>
                  {mode === "shots" ? <IconFilm size={13} /> : <IconLayers size={13} />}
                  {mode === "shots" ? "打开分镜编辑台" : "打开素材管理"}
                </button>
                <button
                  className="btn ghost sm"
                  onClick={() => onOpenProject(item.id, mode === "shots" ? "assets" : "shots")}
                  title="同一个短剧项目，换到另一边看"
                >
                  {mode === "shots" ? "去素材" : "去分镜"}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="gcp-sec">
        <div className="gcp-sec-head">{bound.length > 0 ? "换到别的短剧项目" : "挑一个短剧项目开始"}</div>
        {others.length === 0 && <div className="gcp-empty">没有其它短剧项目了。先去「项目管理」建一个，把素材和分镜做完。</div>}
        {others.map((item) => (
          <div className="gcp-row" key={item.id}>
            <div className="gcp-row-main">
              <div className="gcp-row-title">{item.title}</div>
              <div className="gcp-row-meta mono">
                {item.aspect} · {item.chapters} 章 · {item.shots} 镜
              </div>
            </div>
            <div className="gcp-row-acts">
              <button className="btn ghost sm" onClick={() => open(item.id)}>
                去这里
              </button>
            </div>
          </div>
        ))}
      </section>

      <div className="gcp-note">
        只有需要「探索 / 解谜」这类交互页面的关卡才在互动这边另做 H5 独立页面（编辑器里给节点挂页面），
        画面本身仍然是短剧那套产出。
      </div>
    </div>
  );
}
