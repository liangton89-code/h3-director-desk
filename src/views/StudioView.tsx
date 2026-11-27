import { useCallback, useEffect, useRef, useState } from "react";
import { api, mediaUrl } from "../api";
import { toast, toastError } from "../toast";
import type { Job, Project, WorkflowInfo } from "../types";
import { IconUpload, IconDownload, IconPlay, IconFactory, IconFilm, IconRefresh } from "../icons";

interface Props {
  project: Project;
  setProject: (project: Project) => void;
  patchProject: (body: Partial<Project>) => Promise<void>;
  jobs: Job[];
}

export function StudioView({ project, setProject, patchProject, jobs }: Props) {
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const [hot, setHot] = useState(false);
  const [busy, setBusy] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const reloadWorkflows = useCallback(async () => {
    try {
      const data = await api.listWorkflows();
      setWorkflows(data.workflows);
    } catch (error) {
      toastError(error);
    }
  }, []);

  useEffect(() => {
    void reloadWorkflows();
  }, [reloadWorkflows]);

  const importFile = useCallback(
    async (file: File) => {
      const form = new FormData();
      form.append("file", file);
      try {
        const data = await api.importWorkflow(form);
        toast(`已导入：${data.workflow.name}`);
        await reloadWorkflows();
      } catch (error) {
        toastError(error);
      }
    },
    [reloadWorkflows]
  );

  const assign = useCallback(
    async (slot: "preview" | "production", key: string) => {
      await patchProject({ workflows: { ...project.workflows, [slot]: key } });
      toast(slot === "preview" ? "已设为预览工作流" : "已设为生产工作流");
    },
    [patchProject, project.workflows]
  );

  const produceChapter = useCallback(
    async (chapterId: string, onlyMissing: boolean) => {
      setBusy(`p:${chapterId}`);
      try {
        const data = await api.produceChapter(project.id, chapterId, { onlyMissing });
        toast(
          data.jobs.length
            ? `已入队 ${data.jobs.length} 个生产任务`
            : "这一章没有需要生产的镜头"
        );
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id]
  );

  const concatChapter = useCallback(
    async (chapterId: string) => {
      setBusy(`c:${chapterId}`);
      try {
        await api.concatChapter(project.id, chapterId);
        const fresh = await api.getProject(project.id);
        setProject(fresh.project);
        toast("整集已合成");
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id, setProject]
  );

  const myJobs = jobs.filter((j) => j.projectId === project.id);
  const pending = myJobs.filter((j) => j.status === "running" || j.status === "queued").length;
  const totalShots = project.chapters.reduce((n, c) => n + c.shots.length, 0);
  const doneShots = project.chapters.reduce((n, c) => n + c.shots.filter((s) => s.final).length, 0);

  return (
    <div
      className="produce-layout"
      onDragOver={(e) => {
        e.preventDefault();
        setHot(true);
      }}
      onDragLeave={() => setHot(false)}
      onDrop={(e) => {
        e.preventDefault();
        setHot(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void importFile(file);
      }}
    >
      <div className="col" style={{ overflow: "auto", minHeight: 0 }}>
        <div className="pane-head">
          <h3>
            <IconFactory size={14} /> 工作流
          </h3>
          <span className="spacer" />
          <button className="btn ghost sm" onClick={() => void reloadWorkflows()}>
            <IconRefresh size={13} /> 刷新
          </button>
          <button className="btn sm" onClick={() => fileRef.current?.click()}>
            <IconUpload size={13} /> 导入工作流
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importFile(file);
              e.target.value = "";
            }}
          />
        </div>

        <div style={{ padding: "10px 12px 0" }}>
          <div className="label">
            要 ComfyUI 里「导出 (API)」拿到的 json；界面版带 nodes 数组会被拒。预览槽放 4 步快档，生产槽放成品档。
          </div>
          <div
            className={`dropzone${hot ? " hot" : ""}`}
            style={{ marginTop: 10 }}
            onClick={() => fileRef.current?.click()}
          >
            把工作流 json 拖到这里，或点击选择文件
          </div>
        </div>

        <div style={{ paddingBottom: 12 }}>
          {workflows.map((wf) => {
            const isPreview = project.workflows.preview === wf.key;
            const isProduction = project.workflows.production === wf.key;
            return (
              <div className="wf-item" key={wf.key}>
                <div className="nm">
                  {wf.name}
                  {wf.builtin && <span className="tag">内置</span>}
                  <span className="spacer" />
                  <span className="label mono">{wf.nodeCount ?? "—"} 节点</span>
                </div>
                <div className="map">
                  <span className="mono">{wf.key}</span>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <button className={`btn sm${isPreview ? "" : " ghost"}`} onClick={() => void assign("preview", wf.key)}>
                    {isPreview ? "● 预览槽" : "设为预览"}
                  </button>
                  <button className={`btn sm${isProduction ? "" : " ghost"}`} onClick={() => void assign("production", wf.key)}>
                    {isProduction ? "● 生产槽" : "设为生产"}
                  </button>
                </div>
              </div>
            );
          })}
          {!workflows.length && <div className="empty">还没有工作流</div>}
        </div>

        <div className="divider" />

        <div className="pane-head">
          <h3>
            <IconFilm size={14} /> 章节生产
          </h3>
          <span className="spacer" />
          <span className="label mono">
            成品 {doneShots}/{totalShots}
          </span>
        </div>

        <table className="queue-table">
          <thead>
            <tr>
              <th>章</th>
              <th>镜数</th>
              <th>成品</th>
              <th style={{ textAlign: "right" }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {project.chapters.map((chapter, index) => {
              const done = chapter.shots.filter((s) => s.final).length;
              return (
                <tr key={chapter.id}>
                  <td>
                    <div style={{ color: "var(--text)" }}>
                      {index + 1}. {chapter.title}
                    </div>
                    {chapter.concat?.rel && (
                      <a className="label" href={mediaUrl(project.id, chapter.concat.rel)} target="_blank" rel="noreferrer">
                        <IconDownload size={11} /> 整集视频
                      </a>
                    )}
                  </td>
                  <td className="mono">{chapter.shots.length}</td>
                  <td className="mono">{done}</td>
                  <td>
                    <div className="row" style={{ justifyContent: "flex-end" }}>
                      <button
                        className="btn ghost sm"
                        disabled={busy === `p:${chapter.id}`}
                        onClick={() => void produceChapter(chapter.id, true)}
                        title="只为还没有成品的镜头排任务"
                      >
                        <IconPlay size={12} /> 只补缺
                      </button>
                      <button
                        className="btn ghost sm"
                        disabled={busy === `p:${chapter.id}`}
                        onClick={() => void produceChapter(chapter.id, false)}
                        title="本章全部镜头重跑"
                      >
                        全部重跑
                      </button>
                      <button
                        className="btn ghost sm"
                        disabled={busy === `c:${chapter.id}` || !done}
                        onClick={() => void concatChapter(chapter.id)}
                        title="把本章成品按顺序拼成一条"
                      >
                        合成整集
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!project.chapters.length && (
              <tr>
                <td colSpan={4} className="label" style={{ padding: 20, textAlign: "center" }}>
                  先去分镜台建章和镜头
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="col" style={{ borderLeft: "1px solid var(--line-soft)", display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div className="pane-head">
          <h3>生产队列</h3>
          <span className="spacer" />
          <span className="label mono">{pending} 待办</span>
        </div>

        <div className="pane-body">
          <table className="queue-table">
            <tbody>
              {myJobs.map((job) => (
                <tr key={job.id}>
                  <td>
                    <div style={{ color: "var(--text)" }}>{job.label || job.shotLabel || job.workflowKey}</div>
                    <div className="label mono">{job.kind} · {job.workflowKey}</div>
                    {job.error && <div className="label" style={{ color: "var(--err)" }}>{job.error}</div>}
                    {job.url && (
                      <a className="label" href={job.url} target="_blank" rel="noreferrer">
                        查看产物
                      </a>
                    )}
                  </td>
                  <td style={{ width: 90, textAlign: "right" }}>
                    {job.status === "running" ? (
                      <span className="progress">
                        <i />
                      </span>
                    ) : (
                      <span className={`tag ${job.status === "done" ? "ok" : job.status === "error" ? "err" : "accent"}`}>
                        {job.status === "done" ? "完成" : job.status === "error" ? "失败" : "排队"}
                      </span>
                    )}
                    <div className="label mono">{job.elapsed ? `${job.elapsed}s` : ""}</div>
                  </td>
                </tr>
              ))}
              {!myJobs.length && (
                <tr>
                  <td colSpan={2} className="label" style={{ padding: 20, textAlign: "center" }}>
                    还没有任务
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
