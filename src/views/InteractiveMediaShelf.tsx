import { useCallback, useEffect, useState } from "react";
import { interactiveGames } from "../api";
import { toastError } from "../toast";
import type { InteractiveMediaGroup } from "../types";
import { IconFilm, IconLayers, IconRefresh } from "../icons";

function fmtSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * 互动影游作品的素材清单：作品导入分镜 / 挂片源之后，东西都落在作品自己的 media 目录里，
 * 短剧项目的资产货架看不到，所以单独列一块。
 */
export function InteractiveMediaShelf({
  compact = false,
  lockTo = "",
  onOpenGame
}: {
  compact?: boolean;
  /** 锁定某件作品：只列它的素材，默认展开（作品上下文里的资产库用） */
  lockTo?: string;
  onOpenGame?: (id: string) => void;
}) {
  const [groups, setGroups] = useState<InteractiveMediaGroup[]>([]);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState(!compact || Boolean(lockTo));
  const [only, setOnly] = useState(lockTo);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await interactiveGames.media();
      setGroups(res.games);
      setTotal(res.total);
    } catch (error) {
      toastError(error);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = async () => {
    setBusy(true);
    await load();
    setBusy(false);
  };

  const locked = Boolean(lockTo);
  const shown = locked ? groups.filter((group) => group.id === lockTo) : only ? groups.filter((group) => group.id === only) : groups;
  const heavy = groups.reduce((sum, group) => sum + group.bytes, 0);
  const lockedBytes = shown.reduce((sum, group) => sum + group.bytes, 0);

  return (
    <div className={`ims${open ? " open" : ""}`}>
      <div className="ims-head">
        <button className="ims-toggle" onClick={() => setOpen((value) => !value)}>
          <IconLayers size={14} />
          <span className="ims-title">互动影游素材</span>
          <span className="ims-sub">
            {locked
              ? `${total} 个片源${lockedBytes ? ` · ${fmtSize(lockedBytes)}` : ""}`
              : `${total} 个 · ${groups.length} 件作品${heavy ? ` · ${fmtSize(heavy)}` : ""}`}
          </span>
          <span className="ims-arrow">{open ? "收起" : "展开"}</span>
        </button>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => void refresh()} disabled={busy} title="重新扫一遍作品素材目录">
          <IconRefresh size={13} /> {busy ? "刷新中…" : "刷新"}
        </button>
      </div>

      {open && (
        <>
          {!locked && groups.length > 0 && (
            <div className="ims-chips">
              <button className={`ims-chip${only ? "" : " on"}`} onClick={() => setOnly("")}>
                全部 {total}
              </button>
              {groups.map((group) => (
                <button
                  key={group.id}
                  className={`ims-chip${only === group.id ? " on" : ""}`}
                  onClick={() => setOnly(group.id === only ? "" : group.id)}
                  title={group.title}
                >
                  {group.title.slice(0, 14)} <span>{group.count}</span>
                </button>
              ))}
            </div>
          )}

          {!groups.length && (
            <div className="ims-empty">
              {locked
                ? "这件作品还没有片源。去编辑器点「导入分镜」，片源会复制到作品的 media 目录。"
                : "还没有作品。上传剧本 / 策划文档建一件作品，或给作品导入短剧分镜，片源会列在这里。"}
            </div>
          )}

          {locked && !shown.length && total > 0 && (
            <div className="ims-empty">这件作品还没挂片源（其他作品有 {total} 个）。</div>
          )}

          {shown.map((group) => (
            <div key={group.id} className="ims-group">
              <div className="ims-group-head">
                {locked ? (
                  <span className="ims-group-title static">片源</span>
                ) : (
                  <button
                    className="ims-group-title"
                    onClick={() => onOpenGame?.(group.id)}
                    title={onOpenGame ? "打开这件作品的编辑器" : group.title}
                    disabled={!onOpenGame}
                  >
                    {group.title}
                  </button>
                )}
                <span className="ims-sub">
                  {group.count} 个 · {fmtSize(group.bytes)} · {group.aspect}
                </span>
                <span className="spacer" />
                {!group.count && <span className="ims-sub">（这个作品还没挂素材，片源为空画面）</span>}
              </div>
              {!!group.count && (
                <div className="ims-grid">
                  {group.files.map((file) => {
                    const name = file.rel.split("/").pop() || file.rel;
                    return (
                      <a
                        key={file.rel}
                        className={`ims-item kind-${file.kind}`}
                        href={file.url}
                        target="_blank"
                        rel="noreferrer"
                        title={`${file.rel}（${fmtSize(file.size)}）`}
                      >
                        <div className="ims-thumb">
                          {file.kind === "image" ? (
                            <img src={file.url} alt={name} loading="lazy" />
                          ) : file.kind === "video" ? (
                            locked ? (
                              /* 作品自己的资产库：直接取一帧当封面，才看得出这是哪条片源 */
                              <video src={file.url} muted preload="metadata" />
                            ) : (
                              <IconFilm size={18} />
                            )
                          ) : (
                            <span className="ims-kind-big">{file.kind === "audio" ? "音频" : "文件"}</span>
                          )}
                          <span className="ims-kind">{file.kind === "video" ? "视频" : file.kind === "image" ? "图片" : file.kind === "audio" ? "音频" : "其他"}</span>
                        </div>
                        <div className="ims-name">{name}</div>
                        <div className="ims-size">{fmtSize(file.size)}</div>
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
