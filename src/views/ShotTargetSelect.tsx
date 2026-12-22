import type { ProjectSummary } from "../types";

/**
 * 分镜编辑台顶上的「产出目标」。
 *
 * 只列短剧项目（第 1 章 / 第 2 章 → 镜）：分镜编辑台产的是短剧项目的素材、定帧和片。
 * 互动影游作品不在这里产画面，它只是「调用」短剧这一套（在作品里点分镜编辑台就是跳过去）。
 */
export function ShotTargetSelect({
  projects,
  projectId,
  onPickProject
}: {
  projects: ProjectSummary[];
  projectId: string;
  onPickProject: (id: string) => void;
}) {
  return (
    <select
      className="select"
      value={projectId}
      title="分镜编辑台产哪个短剧项目的素材 / 片"
      onChange={(event) => {
        const next = event.target.value;
        if (next) onPickProject(next);
      }}
    >
      <option value="">选短剧项目…</option>
      {projects.map((item) => (
        <option key={item.id} value={item.id}>
          {item.title}（{item.chapters} 章 · {item.shots} 镜）
        </option>
      ))}
    </select>
  );
}
