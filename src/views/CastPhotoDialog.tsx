import { useRef, useState } from "react";
import { photoviews } from "../api";
import { toast, toastError } from "../toast";
import { IconSpark, IconTrash, IconUpload } from "../icons";

/** 屏幕顺序与 FreeVideo 一致：特写 → 正面 → 侧面 → 背面 */
const VIEW_ORDER = ["face", "front", "side", "back"] as const;
type ViewKey = (typeof VIEW_ORDER)[number];
const VIEW_TITLES: Record<ViewKey, string> = { face: "脸部特写", front: "正面", side: "侧面", back: "背面" };

type Cell = { status: "idle" | "running" | "done" | "error"; url?: string; file?: string; prompt?: string; seconds?: number; error?: string };

const emptyCells = (): Record<ViewKey, Cell> => ({
  face: { status: "idle" },
  front: { status: "idle" },
  side: { status: "idle" },
  back: { status: "idle" }
});

/** 服务端出的图在同源，取回字节当下一张的参考图 */
async function asFile(url: string, name: string) {
  const blob = await (await fetch(url)).blob();
  return new File([blob], `${name}.png`, { type: blob.type || "image/png" });
}

export function CastPhotoDialog({
  projectId,
  onClose,
  onSaved
}: {
  projectId: string;
  onClose: () => void;
  onSaved: (assetId: string) => void;
}) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState("");
  const [cells, setCells] = useState<Record<ViewKey, Cell>>(emptyCells);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const pickPhoto = (file: File) => {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    setPhoto(file);
    setPhotoUrl(URL.createObjectURL(file));
    setCells(emptyCells());
  };

  const draw = async (view: ViewKey, refs: { photo: File; face?: File; front?: File }) => {
    setCells((prev) => ({ ...prev, [view]: { status: "running" } }));
    const form = new FormData();
    form.append("view", view);
    form.append("photo", refs.photo, refs.photo.name);
    if (refs.face) form.append("face", refs.face, refs.face.name);
    if (refs.front) form.append("front", refs.front, refs.front.name);
    try {
      const { image } = await photoviews.view(form);
      setCells((prev) => ({
        ...prev,
        [view]: { status: "done", url: image.url, file: image.file, prompt: image.prompt, seconds: image.seconds }
      }));
      return image;
    } catch (error) {
      setCells((prev) => ({ ...prev, [view]: { status: "error", error: String((error as Error)?.message || error) } }));
      throw error;
    }
  };

  /** 特写只用原照片；正面用「照片 + 特写」；侧面/背面用「照片 + 特写 + 正面」 */
  const generate = async () => {
    if (!photo) {
      toast("先选一张照片");
      return;
    }
    setBusy(true);
    setCells(emptyCells());
    try {
      const face = await draw("face", { photo });
      const faceFile = await asFile(face.url, "face");
      const front = await draw("front", { photo, face: faceFile });
      const frontFile = await asFile(front.url, "front");
      await Promise.all([
        draw("side", { photo, face: faceFile, front: frontFile }),
        draw("back", { photo, face: faceFile, front: frontFile })
      ]);
      toast("四视图出完了，满意就点保存");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    const done = VIEW_ORDER.filter((view) => cells[view].status === "done" && cells[view].file);
    if (done.length < VIEW_ORDER.length) {
      toast("四张都出齐了再保存");
      return;
    }
    setSaving(true);
    try {
      const form = new FormData();
      form.append("name", name.trim() || "新角色");
      form.append("desc", desc);
      if (photo) form.append("photo", photo, photo.name);
      form.append("files", JSON.stringify(done.map((view) => ({ view, file: cells[view].file, prompt: cells[view].prompt }))));
      const { asset } = await photoviews.create(projectId, form);
      toast(`已建角色「${asset.name}」`);
      onSaved(asset.id);
      onClose();
    } catch (error) {
      toastError(error);
    } finally {
      setSaving(false);
    }
  };

  const ready = VIEW_ORDER.every((view) => cells[view].status === "done");

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wide" onClick={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <IconSpark size={15} />
          <h3>从照片建角色</h3>
          <div className="spacer" />
          <span className="tag">照片 → 四视图</span>
        </div>

        <div className="modal-body">
          <label className="field">
            <span className="label">名字</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="比如：林小满" disabled={busy || saving} />
          </label>

          <div className="cast-photo-row">
            <div className="cast-photo-slot" onClick={() => !busy && fileRef.current?.click()}>
              {photoUrl ? (
                <img src={photoUrl} alt="" />
              ) : (
                <div className="cast-photo-empty">
                  <IconUpload size={18} />
                  <span>点这里选一张照片</span>
                  <em>正脸、光线均匀最好；只出这一个身份的四视图</em>
                </div>
              )}
            </div>
            <div className="cast-photo-side">
              <div className="cast-tip">照片只有这一张，其余三张都由它派生：先用照片出脸部特写，再用「照片 + 特写」出正面，最后用「照片 + 特写 + 正面」出侧面和背面。</div>
              {photo && (
                <button className="btn sm" onClick={() => fileRef.current?.click()} disabled={busy}>
                  换一张
                </button>
              )}
              {photo && (
                <button
                  className="btn sm ghost"
                  disabled={busy}
                  onClick={() => {
                    if (photoUrl) URL.revokeObjectURL(photoUrl);
                    setPhoto(null);
                    setPhotoUrl("");
                    setCells(emptyCells());
                  }}
                >
                  <IconTrash size={13} /> 移除
                </button>
              )}
            </div>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) pickPhoto(file);
              event.target.value = "";
            }}
          />

          <label className="field">
            <span className="label">描述（可空，只写进角色卡，不参与出图）</span>
            <textarea
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              rows={2}
              placeholder="外貌、性格、身份随你写；提示词里的身份只认照片。"
              disabled={busy || saving}
            />
          </label>

          <div className="cast-grid">
            {VIEW_ORDER.map((view) => {
              const cell = cells[view];
              return (
                <div key={view} className={`cast-cell ${cell.status}`}>
                  <div className="cast-cell-title">{VIEW_TITLES[view]}</div>
                  <div className="cast-cell-body">
                    {cell.url ? <img src={cell.url} alt={VIEW_TITLES[view]} /> : null}
                    {cell.status === "idle" && <span className="cast-cell-note">待生成</span>}
                    {cell.status === "running" && <span className="cast-cell-note">出图中…（约 60 秒）</span>}
                    {cell.status === "error" && <span className="cast-cell-note err">{cell.error || "失败"}</span>}
                  </div>
                  {cell.seconds ? <div className="cast-cell-foot">{cell.seconds} 秒</div> : null}
                </div>
              );
            })}
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn" onClick={() => void generate()} disabled={busy || saving || !photo}>
            {busy ? "出图中…" : ready ? "重新生成四视图" : "生成四视图"}
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={!ready || busy || saving}>
            {saving ? "保存中…" : "保存角色"}
          </button>
        </div>
      </div>
    </div>
  );
}
