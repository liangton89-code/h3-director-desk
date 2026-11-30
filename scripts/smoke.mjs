// 自检：在一个临时端口 + 临时数据目录里把工作台拉起来，逐项打勾，然后自己收摊。
//
// 用法：npm run smoke          （生产模式，需要先 npm run build）
//       node scripts/smoke.mjs （dist 不存在时自动退回开发模式）
//
// 它不改动你真实的 data/ 目录，也不会去动 ComfyUI（--no-engine）。
// 返回码 0 = 全部通过；非 0 = 有项目没通过，逐行看输出。

import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "✔" : "✘"} ${name}${detail ? `  ${detail}` : ""}`);
}

async function getJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const text = await res.text();
    return { status: res.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const prod = fs.existsSync(path.join(ROOT, "dist", "index.html"));
  const port = await freePort();
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "h3desk-smoke-"));
  const node = process.execPath;
  const args = ["server/index.mjs", "--no-engine", ...(prod ? ["--prod"] : [])];

  console.log(`工作台自检：${prod ? "生产模式（dist/）" : "开发模式（vite 中间件）"}`);
  console.log(`临时端口 ${port}，临时数据目录 ${dataDir}\n`);

  const child = spawn(node, args, {
    cwd: ROOT,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DIRECTOR_DATA: dataDir, NODE_ENV: prod ? "production" : "development" }
  });

  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));

  const base = `http://127.0.0.1:${port}`;
  try {
    let health = null;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) break;
      const res = await getJson(`${base}/api/health`, 3000).catch(() => null);
      if (res?.json?.ok) {
        health = res.json;
        break;
      }
      await new Promise((r) => setTimeout(r, 700));
    }

    check("服务能起来 /api/health", Boolean(health), health ? `port=${health.port} prod=${health.prod}` : `退出码 ${child.exitCode}`);
    if (!health) throw new Error("服务没起来");

    check("数据目录被隔离到临时目录", path.resolve(health.dataDir) === path.resolve(dataDir), health.dataDir);
    check("3D 子应用已构建", health.has3d === true, health.has3d ? "" : "跑 npm run build:3d");
    check("ComfyUI 离线时不拖垮服务", typeof health.comfy === "string", health.comfy);

    const wf = await getJson(`${base}/api/workflows`);
    const keys = (wf.json?.workflows || []).map((w) => w.key);
    check("内置工作流能列出来", keys.length >= 5, `${keys.length} 条：${keys.join(", ")}`);

    const projects = await getJson(`${base}/api/projects`);
    check("空数据目录也能列项目", projects.status === 200 && Array.isArray(projects.json?.projects), `HTTP ${projects.status}`);

    // 建一个项目 → 建一章 → 建一镜，确认写入链路通（随后随临时目录一起删掉）
    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "自检项目", intro: "smoke", aspect: "16:9" })
    }).then((r) => r.json()).catch(() => null);
    check("能新建项目", Boolean(created?.project?.id), created?.project?.title || "");
    if (created?.project?.id) {
      const pid = created.project.id;
      const chapter = await fetch(`${base}/api/projects/${pid}/chapters`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "第 1 章" })
      }).then((r) => r.json()).catch(() => null);
      const shot = chapter?.chapter?.id
        ? await fetch(`${base}/api/projects/${pid}/chapters/${chapter.chapter.id}/shots`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "自检镜头", prompt: "一个人站在雨里" })
          }).then((r) => r.json()).catch(() => null)
        : null;
      check("能建章建镜", Boolean(shot?.shot?.id), shot?.shot?.title || "");

      if (shot?.shot?.id) {
        const segments = await fetch(`${base}/api/projects/${pid}/shots/${shot.shot.id}/segments/split`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}"
        }).then((r) => r.json()).catch(() => null);
        check("提示词切段接口有回应", Boolean(segments), segments?.error || `${segments?.segments?.length || 0} 段`);
      }

      const back = await getJson(`${base}/api/projects/${pid}`);
      check("项目能读回来", back.json?.project?.chapters?.[0]?.shots?.length === 1, "1 镜");
    }

    const home = await fetch(`${base}/`).then((r) => ({ status: r.status, text: r.text() })).catch(() => null);
    const html = home ? await home.text : "";
    check("首页能打开", home?.status === 200 && html.includes("id=\"root\""), `HTTP ${home?.status}`);

    const three = await fetch(`${base}/3d/`).catch(() => null);
    check("3D 子应用能打开", three?.status === 200, `HTTP ${three?.status}`);

    const agent = await getJson(`${base}/api/agent`);
    check("Agent 接入说明能生成", Boolean(agent.json?.agent?.name), `${agent.json?.agent?.name || ""}@${agent.json?.agent?.version || ""}`);
  } finally {
    if (child.exitCode === null) child.kill();
    await new Promise((r) => setTimeout(r, 400));
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) {
    if (stderr.length) console.log(`\n服务端 stderr 尾部：\n${stderr.join("").split("\n").slice(-15).join("\n")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("\n自检本身挂了：", error?.message || error);
  process.exitCode = 1;
});
