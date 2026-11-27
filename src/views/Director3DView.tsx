import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, mediaUrl } from "../api";
import { toast, toastError } from "../toast";
import type { Project, Shot } from "../types";
import type { Selection } from "../App";
import { IconCube, IconRefresh, IconCamera, IconX } from "../icons";

const SCENE_KEY_PREFIX = "storyai-3d-director-desk-demo:";

type Vec3 = [number, number, number];

interface SceneCamera {
  id: string;
  name?: string;
  fov?: number;
  transform?: { position?: Vec3; rotation?: Vec3 };
  target?: Vec3;
}

interface SceneObject {
  id: string;
  name?: string;
  kind?: string;
  visible?: boolean;
  transform?: { position?: Vec3; rotation?: Vec3 };
}

interface SceneAsset {
  id: string;
  kind: string;
  sourceType: "model" | "image";
  fileName: string;
  name?: string;
  url: string;
  projectionMode?: "equirectangular" | "backdrop";
}

interface SceneProject {
  version?: number;
  scene?: Record<string, unknown>;
  assets?: SceneAsset[];
  cameras?: SceneCamera[];
  activeCameraId?: string;
  objects?: SceneObject[];
  panoramaAssetId?: string | null;
}

/** 3D 台的默认场景参数（对齐 DirectorProject.scene 的字段） */
function skeletonScene(): SceneProject {
  return {
    version: 1,
    scene: {
      scale: 1,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      backgroundColor: "#0a0c10",
      panoramaYaw: 0,
      panoramaRadius: 16,
      showLabels: true,
      snapToGrid: true,
      showGround: false,
      groundOpacity: 0.55,
      groundHeight: 0
    },
    assets: [],
    objects: [],
    cameras: [],
    activeCameraId: undefined,
    panoramaAssetId: null
  };
}

/** 把抽帧存下的背景板塞进 3D 场号：没场景就建骨架并直接挂上，已有场景只补资产（用哪张由用户在场景面板选）。 */
function withBackground(scene: SceneProject | null, url: string, assetId: string) {
  const fresh = !scene;
  const base: SceneProject = scene ? { ...scene } : skeletonScene();
  const assets: SceneAsset[] = Array.isArray(base.assets) ? [...base.assets] : [];
  if (!assets.some((a) => a.id === assetId)) {
    assets.push({
      id: assetId,
      kind: "panorama",
      sourceType: "image",
      fileName: "bg_frame.jpg",
      name: "视频抽帧背景板",
      url,
      projectionMode: "backdrop"
    });
  }
  const next: SceneProject = { ...base, assets };
  if (fresh) next.panoramaAssetId = assetId;
  return next;
}

function sceneKey(projectId: string, shotId: string) {
  return `${SCENE_KEY_PREFIX}${projectId}:${shotId}`;
}

/** 兼容「裸 DirectorProject」与「{...uiState, project}」两种持久化形状。 */
function unwrapScene(raw: unknown): SceneProject | null {
  if (!raw || typeof raw !== "object") return null;
  const node = raw as Record<string, unknown>;
  if (Array.isArray(node.cameras)) return node as SceneProject;
  if (node.project && typeof node.project === "object") return unwrapScene(node.project);
  return null;
}

function shotSizeName(mm: number) {
  if (mm < 21) return "大远景／超广角";
  if (mm < 30) return "全景";
  if (mm < 45) return "中景";
  if (mm < 70) return "中近景";
  if (mm < 105) return "近景／特写";
  return "长焦特写";
}

/** 从 3D 场号推导一段可直接写进提示词的「镜头语言」。 */
export function buildCameraText(scene: SceneProject | null) {
  const camera = scene?.cameras?.find((c) => c.id === scene.activeCameraId) || scene?.cameras?.[0];
  if (!camera) return "";

  const pos = camera.transform?.position || [0, 1.6, 4];
  const target = camera.target || [0, 1.2, 0];
  const fov = camera.fov || 40;

  const dx = target[0] - pos[0];
  const dy = target[1] - pos[1];
  const dz = target[2] - pos[2];
  const flat = Math.max(0.01, Math.hypot(dx, dz));
  const dist = Math.hypot(flat, dy);
  const pitch = Math.round((Math.atan2(-dy, flat) * 180) / Math.PI);
  const mm = Math.round(12 / Math.tan(((fov / 2) * Math.PI) / 180));

  const parts: string[] = [];
  parts.push(`镜头语言：${camera.name?.trim() || "机位"}，${shotSizeName(mm)}`);
  const tilt = pitch > 8 ? `俯拍 ${pitch}°` : pitch < -8 ? `仰拍 ${Math.abs(pitch)}°` : "平视";
  parts.push(`机位高 ${pos[1].toFixed(1)}m，距主体 ${dist.toFixed(1)}m，${tilt}`);
  parts.push(`视角 ${Math.round(fov)}°（≈${mm}mm）`);

  const yaw = camera.transform?.rotation?.[1] ?? Math.atan2(dx, dz);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  const actors = (scene?.objects || [])
    .filter((o) => o.visible !== false && o.kind !== "camera" && o.kind !== "panorama" && o.name)
    .map((o) => {
      const p = o.transform?.position || [0, 0, 0];
      const lateral = (p[0] - pos[0]) * rightX + (p[2] - pos[2]) * rightZ;
      return { name: (o.name || "").trim(), lateral };
    })
    .filter((o) => o.name);

  if (actors.length) {
    const line = actors
      .sort((a, b) => a.lateral - b.lateral)
      .map((a) => {
        const where = a.lateral > 0.4 ? "画面左侧" : a.lateral < -0.4 ? "画面右侧" : "画面中央";
        return `${a.name}（${where}）`;
      })
      .join("、");
    parts.push(`画内主体：${line}`);
  }

  return parts.join("；");
}

interface Props {
  project: Project;
  setProject: (project: Project) => void;
  selection: Selection;
  has3d: boolean;
  onBack: () => void;
}

export function Director3DView({ project, setProject, selection, has3d, onBack }: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastShot, setLastShot] = useState("");

  const shot: Shot | null = useMemo(() => {
    for (const chapter of project.chapters) {
      const hit = chapter.shots.find((s) => s.id === selection.shotId);
      if (hit) return hit;
    }
    return null;
  }, [project, selection.shotId]);

  const key = shot ? sceneKey(project.id, shot.id) : "";
  const src = shot ? `/3d/?instanceId=${encodeURIComponent(`${project.id}:${shot.id}`)}&theme=dark` : "";

  // 进台前先把服务端存的 3D 场号写进同源 localStorage，子应用初始化时就能读到。
  useEffect(() => {
    if (!shot || !key) return;
    const stored = shot.from3d?.scene ? unwrapScene(shot.from3d.scene) : null;
    const bgUrl = shot.background?.rel ? mediaUrl(project.id, shot.background.rel) : "";
    const seeded = bgUrl ? withBackground(stored, bgUrl, `bg-${shot.id}`) : stored;
    if (seeded) {
      try {
        localStorage.setItem(key, JSON.stringify(seeded));
      } catch (error) {
        console.warn("写入 3D 场号失败", error);
      }
    }
    setLastShot(shot.from3d?.rel ? mediaUrl(project.id, shot.from3d.rel) : "");
  }, [key, project.id, shot]);

  const readScene = useCallback(() => {
    try {
      const raw = iframeRef.current?.contentWindow?.localStorage.getItem(key);
      return raw ? unwrapScene(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  }, [key]);

  const persist = useCallback(
    async (dataUrl?: string) => {
      if (!shot) return;
      setSaving(true);
      try {
        const scene = readScene();
        const camera = scene?.cameras?.find((c) => c.id === scene.activeCameraId) || scene?.cameras?.[0];
        const result = await api.saveCapture(project.id, shot.id, {
          dataUrl: dataUrl || "",
          cameraText: buildCameraText(scene),
          cameraName: camera?.name || "",
          scene: scene || undefined
        });
        const fresh = await api.getProject(project.id);
        setProject(fresh.project);
        if (result.shot.from3d?.rel) setLastShot(mediaUrl(project.id, result.shot.from3d.rel));
        toast(dataUrl ? "机位截图 + 场号已回存" : "3D 场号已回存");
      } catch (error) {
        toastError(error);
      } finally {
        setSaving(false);
      }
    },
    [project.id, readScene, setProject, shot]
  );

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const type = event.data?.type;
      if (type === "storyai:director-desk-ready") {
        setReady(true);
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: "storyai:director-desk-session",
            payload: { instanceId: `${project.id}:${shot?.id || ""}`, theme: "dark" }
          },
          window.location.origin
        );
        return;
      }
      if (type === "storyai:director-desk-captures-sent") {
        const captures = event.data?.payload?.captures;
        const first = Array.isArray(captures) ? captures[0]?.dataUrl : "";
        void persist(typeof first === "string" ? first : undefined);
        return;
      }
      if (type === "storyai:director-desk-close") {
        onBack();
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onBack, persist, project.id, shot?.id]);

  if (!shot) {
    return (
      <div className="empty">
        <strong>还没选镜头</strong>
        <span>回分镜台点一个镜头，再进 3D 导演台摆位。</span>
      </div>
    );
  }

  if (!has3d) {
    return (
      <div className="empty">
        <strong>3D 子应用还没构建</strong>
        <span className="mono">npm run build:3d</span>
      </div>
    );
  }

  return (
    <div className="view3d">
      <div className="float">
        <span className="tag accent">
          <IconCube size={12} /> {shot.title || "未命名镜头"}
        </span>
        {!ready && <span className="label">正在加载 3D 导演台…</span>}
        <span className="spacer" />
        {lastShot && (
          <a className="btn ghost sm" href={lastShot} target="_blank" rel="noreferrer">
            <IconCamera size={13} /> 上次截图
          </a>
        )}
        <button className="btn ghost sm" onClick={() => void persist()} disabled={saving}>
          <IconRefresh size={13} /> {saving ? "回存中…" : "回存场号"}
        </button>
        <button className="btn ghost sm" onClick={onBack}>
          <IconX size={13} /> 回分镜台
        </button>
      </div>

      <iframe
        ref={iframeRef}
        src={src}
        title="3D 导演台"
        allow="fullscreen"
        onLoad={() => window.setTimeout(() => setReady(true), 1500)}
      />
    </div>
  );
}
