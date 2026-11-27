import { useState } from "react";
import { api } from "../api";
import { toast, toastError } from "../toast";
import type { Aspect, ProjectSummary } from "../types";
import { IconPlus, IconTrash } from "../icons";

const ASPECTS: Aspect[] = ["9:16", "16:9", "1:1", "4:3"];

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
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [intro, setIntro] = useState("");
  const [aspect, setAspect] = useState<Aspect>("9:16");
  const [busy, setBusy] = useState(false);

  const create = async () => {
    if (!title.trim()) {
      toastError(new Error("先给项目起个名字"));
      return;
    }
    setBusy(true);
    try {
      const data = await api.createProject({ title: title.trim(), intro: intro.trim(), aspect });
      await onRefresh();
      setCreating(false);
      setTitle("");
      setIntro("");
      toast("项目已建好");
      onOpen(data.project.id);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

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
        <div className="spacer" />
        <button className="btn primary" onClick={() => setCreating(true)}>
          <IconPlus size={15} /> 新建项目
        </button>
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

        <div className="pcard pcard-new" onClick={() => setCreating(true)}>
          <IconPlus size={20} />
          <span>新建项目</span>
        </div>
      </div>

      {creating && (
        <div className="overlay" onClick={() => !busy && setCreating(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>新建项目</h3>
            </div>
            <div className="modal-body">
              <div className="field">
                <label>项目标题</label>
                <input
                  className="input"
                  autoFocus
                  value={title}
                  placeholder="例如：山海纪 · 第 1 集"
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void create()}
                />
              </div>
              <div className="field">
                <label>项目简介</label>
                <textarea
                  className="textarea"
                  rows={4}
                  value={intro}
                  placeholder="一句话说清这是什么片子、给谁看。"
                  onChange={(e) => setIntro(e.target.value)}
                />
              </div>
              <div className="field">
                <label>默认画幅（镜头里可以单独改）</label>
                <div className="row">
                  {ASPECTS.map((a) => (
                    <button
                      key={a}
                      className={`btn sm${aspect === a ? " primary" : ""}`}
                      onClick={() => setAspect(a)}
                    >
                      {a}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setCreating(false)} disabled={busy}>
                取消
              </button>
              <button className="btn primary" onClick={() => void create()} disabled={busy}>
                {busy ? "创建中…" : "创建"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
