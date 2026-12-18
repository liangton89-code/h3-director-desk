import { api } from "../api";
import { toast, toastError } from "../toast";
import type { ProjectSummary } from "../types";
import { IconTrash } from "../icons";

export function ProjectsView({
  projects,
  currentId,
  onRefresh,
  onOpen
}: {
  projects: ProjectSummary[];
  currentId: string;
  onRefresh: () => Promise<ProjectSummary[]>;
  onOpen: (id: string) => void;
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
      </div>
    </div>
  );
}
