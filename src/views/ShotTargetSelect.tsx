import type { InteractiveGame, ProjectSummary } from "../types";

/**
 * 分镜编辑台顶上的「产出目标」。
 *
 * 短剧项目（第 1 章 / 第 2 章）和互动影游作品（第 1 关 / 第 2 关）都在这里选，
 * 选哪个，下面的分镜编辑台就产哪个的素材、定帧和片——同一套三栏构造，不换界面。
 */
export function ShotTargetSelect({
  projects,
  games,
  projectId,
  gameId,
  onPickProject,
  onPickGame
}: {
  projects: ProjectSummary[];
  games: InteractiveGame[];
  projectId: string;
  gameId: string;
  onPickProject: (id: string) => void;
  onPickGame: (id: string) => void;
}) {
  const value = gameId ? `g:${gameId}` : projectId ? `p:${projectId}` : "";
  return (
    <select
      className="select"
      value={value}
      title="分镜编辑台产哪个项目的素材 / 片：短剧项目和互动影游作品都在这里选"
      onChange={(event) => {
        const next = event.target.value;
        if (next.startsWith("g:")) onPickGame(next.slice(2));
        else if (next.startsWith("p:")) onPickProject(next.slice(2));
      }}
    >
      <option value="">选项目…</option>
      <optgroup label="短剧项目（章 → 镜）">
        {projects.map((item) => (
          <option key={item.id} value={`p:${item.id}`}>
            {item.title}（{item.chapters} 章 · {item.shots} 镜）
          </option>
        ))}
      </optgroup>
      <optgroup label="互动影游（关 → 镜）">
        {games.map((item) => (
          <option key={item.id} value={`g:${item.id}`}>
            {item.title}（{item.stats?.nodes ?? 0} 节点）
          </option>
        ))}
      </optgroup>
    </select>
  );
}
