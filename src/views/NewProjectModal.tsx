import { useState } from "react";
import { api } from "../api";
import { toast, toastError } from "../toast";

const MODES: { key: "idea" | "script"; title: string; desc: string }[] = [
  { key: "idea", title: "从想法创作", desc: "把故事想法聊出来，边聊边定题材、画风与规格。" },
  { key: "script", title: "从剧本创作", desc: "直接导入剧本原文，自动切集、分析选题草稿。" }
];

export function NewProjectModal({
  onClose,
  onCreated
}: {
  onClose: () => void;
  onCreated: (id: string, mode: "idea" | "script") => void | Promise<void>;
}) {
  const [busy, setBusy] = useState<"" | "idea" | "script">("");

  const create = async (mode: "idea" | "script") => {
    if (busy) return;
    setBusy(mode);
    try {
      const data = await api.createProject({ title: "未命名项目" });
      toast("项目已建好");
      await onCreated(data.project.id, mode);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="overlay" onClick={() => !busy && onClose()}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>新建项目</h3>
        </div>
        <div className="modal-body">
          <div className="field">
            <label>选择创作方式</label>
            <div style={{ display: "grid", gap: 10 }}>
              {MODES.map((m) => (
                <button
                  key={m.key}
                  className="btn"
                  style={{ display: "block", textAlign: "left", padding: "14px 16px", height: "auto" }}
                  disabled={Boolean(busy)}
                  onClick={() => void create(m.key)}
                >
                  <b style={{ display: "block", fontSize: 14, marginBottom: 4 }}>{m.title}</b>
                  <span style={{ color: "var(--dim, #99a0ad)", fontSize: 12 }}>
                    {busy === m.key ? "正在创建项目…" : m.desc}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose} disabled={Boolean(busy)}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
