import { api } from "../api";
import { toast, toastError } from "../toast";
import type { InteractiveGame, ProjectSummary } from "../types";
import { IconBranch, IconTrash } from "../icons";
import { InteractiveMediaShelf } from "./InteractiveMediaShelf";

export function ProjectsView({
  projects,
  currentId,
  games,
  onRefresh,
  onOpen,
  onOpenGame,
  onNewGame
}: {
  projects: ProjectSummary[];
  currentId: string;
  games?: InteractiveGame[];
  onRefresh: () => Promise<ProjectSummary[]>;
  onOpen: (id: string) => void;
  onOpenGame?: (id: string) => void;
  onNewGame?: () => void;
}) {
  const remove = async (p: ProjectSummary) => {
    if (!window.confirm(`删除项目「${p.title}」？它的素材和视频会一起删掉，不可恢复。`)) return;
    try {
      await api.deleteProject(p.id);
      await onRefresh();
      toast("已删除");
    } catch (error) {
      toastError(error);
    }
  };

  return (
    <div className="projects">
      <div className="projects-head">
        <div>
          <h1>项目</h1>
          <p>一个项目 = 一个片子。章、镜头、角色、场景都挂在项目下面。</p>
        </div>
      </div>

      <div className="grid-cards">
        {projects.map((p) => (
          <div key={p.id} className="pcard" onClick={() => onOpen(p.id)}>
            <span className={`tag ratio ${p.id === currentId ? "accent" : ""}`}>{p.aspect}</span>
            <h3>{p.title}</h3>
            <div className="intro">{p.intro || "（没有简介）"}</div>
            <div className="foot">
              <span className="mono">{p.chapters} 章</span>
              <span className="mono">{p.shots} 镜</span>
              <span className="mono">{p.assets} 资产</span>
              <span className="spacer" />
              {p.done > 0 && <span className="tag ok mono">成品 {p.done}</span>}
              <button
                className="btn danger sm"
                title="删除项目"
                onClick={(event) => {
                  event.stopPropagation();
                  void remove(p);
                }}
              >
                <IconTrash size={13} />
              </button>
            </div>
          </div>
        ))}

        {games?.map((game) => (
          <div key={game.id} className="pcard game" onClick={() => onOpenGame?.(game.id)}>
            <span className="tag ratio">{game.aspect}</span>
            <span className="tag game-tag">
              <IconBranch size={11} /> 互动影游
            </span>
            <h3>{game.title}</h3>
            <div className="intro">{game.intro || "还没写简介"}</div>
            <div className="foot">
              <span className="mono">{game.stats?.nodes ?? 0} 节点</span>
              <span className="mono">{game.stats?.choices ?? 0} 选项</span>
              <span className="mono">{game.stats?.endings ?? 0} 结局</span>
              <span className="spacer" />
              <span className="mono dim">改于 {String(game.updatedAt).slice(5, 16).replace("T", " ")}</span>
            </div>
          </div>
        ))}
      </div>

      {!!games?.length && (
        <div className="projects-games-note">
          上面的「互动影游」是独立作品（分支剧情 / 多结局），不占短剧项目的章和镜；点卡片直接进编辑器。
          {onNewGame && (
            <button className="btn ghost sm" onClick={onNewGame}>
              去作品库新建 / 从文件建
            </button>
          )}
        </div>
      )}

      <InteractiveMediaShelf compact onOpenGame={onOpenGame} />
    </div>
  );
}
