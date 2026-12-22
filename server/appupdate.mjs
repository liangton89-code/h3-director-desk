// 工作台自身的更新：跟 GitHub 上的最新发布 / 远端仓库对比本机，再按当前形态更新。
// 两条通道：
//   1) 安装版（NSIS 安装包跑起来的）：下载 GitHub Release 里的 Setup.exe，交给你点着装。
//   2) 源码版（git 仓库里 npm run dev / start 跑起来的）：git fetch 比提交 → 快进拉取 → 补依赖 → 重建前端。
// 慢活全在后台跑，前端轮询 /api/app/update/status 看进度，跟 tela 更新一个套路。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { ROOT, DATA_DIR } from "./store.mjs";

const REPO = "liangton89-code/h3-director-desk";
const DL_DIR = path.join(DATA_DIR, "updates");
const PKG_FILE = path.join(ROOT, "package.json");

// 国内代理优先，不通再退回 github 原始地址
const API_MIRRORS = [
  (p) => `https://api.github.com/repos/${REPO}/${p}`,
  (p) => `https://ghfast.top/https://api.github.com/repos/${REPO}/${p}`,
  (p) => `https://gh-proxy.com/https://api.github.com/repos/${REPO}/${p}`
];
const DL_MIRRORS = [
  (tag, name) => `https://ghfast.top/https://github.com/${REPO}/releases/download/${tag}/${name}`,
  (tag, name) => `https://gh-proxy.com/https://github.com/${REPO}/releases/download/${tag}/${name}`,
  (tag, name) => `https://github.com/${REPO}/releases/download/${tag}/${name}`
];

/* ---------------- 网络小工具（超时 + 重定向 + 镜像兜底） ---------------- */

function httpRequest(url, { method = "GET", headers = {}, timeoutMs = 30000 } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, { method, headers: { "User-Agent": "h3desk-updater", ...headers }, timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects > 6) return reject(new Error("重定向过多"));
        resolve(httpRequest(new URL(res.headers.location, url).toString(), { method, headers, timeoutMs }, redirects + 1));
        return;
      }
      resolve(res);
    });
    req.on("timeout", () => req.destroy(new Error("网络超时")));
    req.on("error", reject);
    req.end();
  });
}

function readAll(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on("data", (c) => chunks.push(c));
    res.on("end", () => resolve(Buffer.concat(chunks)));
    res.on("error", reject);
  });
}

async function getJson(url, timeoutMs = 20000) {
  const res = await httpRequest(url, { timeoutMs });
  const buf = await readAll(res);
  if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`);
  return JSON.parse(buf.toString("utf8"));
}

/* ---------------- 本机形态：版本 / 提交 / 有没有 git ---------------- */

function sh(cmd, args, timeout = 20000) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", timeout, windowsHide: true });
  return { ok: r.status === 0, out: String(r.stdout || "").trim(), err: String(r.stderr || "").trim(), text: `${r.stdout || ""}${r.stderr || ""}` };
}

export function localVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(PKG_FILE, "utf8"));
    return String(pkg.version || "0.0.0");
  } catch {
    return "0.0.0";
  }
}

let gitCache = { at: 0, info: null };
function gitBase() {
  if (gitCache.info && Date.now() - gitCache.at < 15000) return gitCache.info;
  const isRepo = fs.existsSync(path.join(ROOT, ".git"));
  if (!isRepo) {
    gitCache = { at: Date.now(), info: { isRepo: false, branch: "", head: "", dirty: [], commitAt: "" } };
    return gitCache.info;
  }
  const branch = sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]).out || "main";
  const head = sh("git", ["rev-parse", "--short", "HEAD"]).out;
  const commitAt = sh("git", ["log", "-1", "--format=%cI"]).out;
  const status = sh("git", ["status", "--porcelain"]);
  const dirty = status.text
    ? status.text
        .split(/\r?\n/)
        .filter(Boolean)
        // porcelain 是「两位状态 + 空格 + 路径」，首行前面的空格会被 trim 掉，所以用正则剥状态位
        .map((line) => line.replace(/^..\s*/, "").trim())
        // 本机自动生成的东西不算「改过代码」，不然永远显示有改动
        .filter((f) => !/^(data\/|release\/|dist\/|node_modules\/|\.tela\/|\.tmp)/.test(f))
    : [];
  const info = { isRepo: true, branch, head, dirty, commitAt };
  gitCache = { at: Date.now(), info };
  return info;
}

/* ---------------- 远端发布（GitHub Releases） ---------------- */

let releaseCache = { at: 0, data: null, error: "" };

async function latestRelease(force = false) {
  if (!force && releaseCache.data && Date.now() - releaseCache.at < 5 * 60 * 1000) return releaseCache.data;
  let lastError = null;
  for (const mirror of API_MIRRORS) {
    try {
      const data = await getJson(mirror("releases/latest"), 20000);
      const tag = String(data.tag_name || "");
      if (!tag) throw new Error("发布里没有版本号");
      const assets = (data.assets || []).map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url }));
      const release = {
        tag,
        version: tag.replace(/^v/i, ""),
        name: String(data.name || tag),
        publishedAt: String(data.published_at || ""),
        notes: String(data.body || "").slice(0, 4000),
        htmlUrl: String(data.html_url || ""),
        asset: pickInstaller(assets),
        assets
      };
      releaseCache = { at: Date.now(), data: release, error: "" };
      return release;
    } catch (error) {
      lastError = error;
    }
  }
  releaseCache = { at: Date.now(), data: releaseCache.data, error: String(lastError?.message || lastError || "读取失败") };
  throw lastError || new Error("读取最新发布失败");
}

/** 发布里的安装包：优先 Setup 命名的 exe，其次任意 exe，取最大的那个 */
function pickInstaller(assets) {
  const exes = (assets || []).filter((a) => /\.exe$/i.test(a.name));
  if (!exes.length) return null;
  const setup = exes.filter((a) => /setup/i.test(a.name));
  const pool = setup.length ? setup : exes;
  return pool.sort((a, b) => (b.size || 0) - (a.size || 0))[0];
}

/* ---------------- 版本比较 ---------------- */

function verParts(v) {
  return String(v || "0")
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .map((x) => Number(x) || 0);
}

function newer(a, b) {
  const pa = verParts(a);
  const pb = verParts(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

/* ---------------- 源码通道：本地 git 与远端对比 ---------------- */

let remoteCache = { at: 0, branch: "", data: null, error: "" };

async function compareRemote(force = false) {
  const base = gitBase();
  if (!base.isRepo) return null;
  const branch = base.branch || "main";
  if (!force && remoteCache.data && remoteCache.branch === branch && Date.now() - remoteCache.at < 60 * 1000) {
    return remoteCache.data;
  }
  const run = (args, timeout = 60000) => runAsync("git", args, { timeout });
  let error = "";
  try {
    // fetch 失败（没网 / 没凭据）也不崩，只是拿不到远端数据
    await run(["fetch", "--quiet", "--prune", "origin", branch], 90000);
  } catch (err) {
    error = String(err?.message || err);
  }
  const upstream = `origin/${branch}`;
  const counts = sh("git", ["rev-list", "--left-right", "--count", `HEAD...${upstream}`]);
  if (!counts.ok) {
    const data = { branch, upstream, behind: 0, ahead: 0, commits: [], files: [], upstreamExists: false };
    remoteCache = { at: Date.now(), branch, data: { ...data, error: error || "远端没有这个分支" }, error: error || "远端没有这个分支" };
    return remoteCache.data;
  }
  const [ahead, behind] = counts.out.split(/\s+/).map((n) => Number(n) || 0);
  const log = sh("git", ["log", "--oneline", "-30", `HEAD..${upstream}`]);
  const commits = log.out
    ? log.out.split(/\r?\n/).filter(Boolean).map((line) => {
        const idx = line.indexOf(" ");
        return { hash: line.slice(0, idx), subject: line.slice(idx + 1) };
      })
    : [];
  const filesOut = sh("git", ["diff", "--name-only", `HEAD..${upstream}`]).out;
  const files = filesOut ? filesOut.split(/\r?\n/).filter(Boolean) : [];
  const data = { branch, upstream, behind, ahead, commits, files, upstreamExists: true };
  remoteCache = { at: Date.now(), branch, data, error: error ? `fetch 失败：${error}` : "" };
  return data;
}

/* ---------------- 对外：信息汇总 ---------------- */

export async function info({ refresh = false } = {}) {
  const current = localVersion();
  const git = gitBase();
  let release = releaseCache.data;
  let releaseError = "";
  try {
    release = await latestRelease(refresh);
  } catch (error) {
    releaseError = String(error?.message || error);
  }
  let remote = null;
  try {
    remote = await compareRemote(refresh);
  } catch (error) {
    remote = { error: String(error?.message || error) };
  }
  const installed = !git.isRepo;
  return {
    repo: REPO,
    current: {
      version: current,
      mode: installed ? "installed" : "source",
      dir: ROOT,
      branch: git.branch,
      head: git.head,
      commitAt: git.commitAt,
      dirty: git.dirty,
      isRepo: git.isRepo
    },
    latest: release
      ? {
          tag: release.tag,
          version: release.version,
          name: release.name,
          publishedAt: release.publishedAt,
          notes: release.notes,
          htmlUrl: release.htmlUrl,
          assetName: release.asset?.name || "",
          assetSize: release.asset?.size || 0
        }
      : null,
    releaseError: releaseError || releaseCache.error,
    // 版本号比发布新 → 有更新；源码版再叠一层「远端提交领先」
    updateAvailable: Boolean(release && newer(release.version, current)) || Boolean(remote && remote.behind > 0),
    remote,
    state: publicState()
  };
}

/* ---------------- 后台任务状态 ---------------- */

const state = {
  running: false,
  done: false,
  error: "",
  kind: "",
  message: "",
  percent: 0,
  startedAt: 0,
  finishedAt: 0,
  file: "",
  note: "",
  log: []
};

function publicState() {
  return { ...state, log: state.log.slice(-120) };
}

function logLine(text) {
  const line = `[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}] ${text}`;
  state.log.push(line);
  if (state.log.length > 300) state.log = state.log.slice(-200);
  state.message = text;
  console.log("  [app-update]", text);
}

function setPercent(p) {
  state.percent = Math.max(0, Math.min(100, Math.round(p)));
}

function reset(kind) {
  state.running = true;
  state.done = false;
  state.error = "";
  state.kind = kind;
  state.message = "";
  state.percent = 0;
  state.file = "";
  state.note = "";
  state.startedAt = Date.now();
  state.finishedAt = 0;
  state.log = [];
}

export function updateStatus() {
  return publicState();
}

/* ---------------- 下载安装包 ---------------- */

function runAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: ROOT, windowsHide: true, ...opts });
    let out = "";
    let err = "";
    child.stdout?.on("data", (c) => (out += c));
    child.stderr?.on("data", (c) => (err += c));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`${path.basename(cmd)} 退出码 ${code}：${(err || out).slice(-400)}`));
      resolve({ out, err });
    });
  });
}

async function downloadFile(url, dest, { expectSize = 0, name = "" } = {}) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let have = await fsp.stat(part).then((s) => s.size).catch(() => 0);
  if (expectSize && have === expectSize) {
    await fsp.rename(part, dest).catch(() => {});
    return expectSize;
  }
  const headers = {};
  if (have > 0) headers.Range = `bytes=${have}-`;
  let res = await httpRequest(url, { headers, timeoutMs: 120000 });
  if (res.statusCode === 416) {
    res.resume();
    await fsp.rm(part, { force: true });
    have = 0;
    res = await httpRequest(url, { timeoutMs: 120000 });
  }
  if (!res.statusCode || res.statusCode >= 400) {
    res.resume();
    throw new Error(`下载失败 HTTP ${res.statusCode}`);
  }
  const total = expectSize || (Number(res.headers["content-length"]) || 0) + (res.statusCode === 206 ? have : 0);
  const mode = res.statusCode === 206 && have > 0 ? "a" : "w";
  if (mode === "w") have = 0;
  const fd = fs.openSync(part, mode);
  let got = have;
  let last = 0;
  try {
    await new Promise((resolve, reject) => {
      res.on("data", (chunk) => {
        try {
          fs.writeSync(fd, chunk);
        } catch (error) {
          reject(error);
          res.destroy();
          return;
        }
        got += chunk.length;
        const now = Date.now();
        if (now - last > 500) {
          last = now;
          state.message = `下载 ${name} ${(got / 1048576).toFixed(1)}/${total ? (total / 1048576).toFixed(0) : "?"} MB`;
          if (total) setPercent((got / total) * 100);
        }
      });
      res.on("end", resolve);
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("下载中断")));
    });
  } finally {
    fs.closeSync(fd);
  }
  const finalSize = fs.statSync(part).size;
  if (total && finalSize !== total) throw new Error(`下载体量不符 ${finalSize} != ${total}`);
  await fsp.rm(dest, { force: true });
  await fsp.rename(part, dest);
  return finalSize;
}

/** 下载最新安装包，下载完只是躺在 data/updates 里，装不装由你点 */
export async function startDownload({ refresh = false } = {}) {
  if (state.running) throw Object.assign(new Error("已经在跑一个更新任务了"), { status: 409 });
  reset("download");
  void (async () => {
    try {
      const release = await latestRelease(refresh);
      if (!release.asset) throw new Error("这个发布里没有 exe 安装包，可能只发了源码");
      const name = release.asset.name;
      const dest = path.join(DL_DIR, name);
      logLine(`最新发布 ${release.tag} · ${name}（${(release.asset.size / 1048576).toFixed(1)} MB）`);
      const have = await fsp.stat(dest).then((s) => s.size).catch(() => 0);
      if (have && have === release.asset.size) {
        logLine("本机已有同体积安装包，跳过下载");
      } else {
        let lastError = null;
        for (const mirror of DL_MIRRORS) {
          try {
            logLine("开始下载安装包…");
            await fsp.rm(`${dest}.part`, { force: true });
            await downloadFile(mirror(release.tag, name), dest, { expectSize: release.asset.size, name });
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            logLine(`下载源失败：${String(error?.message || error)}`);
          }
        }
        if (lastError) throw lastError;
      }
      state.file = dest;
      state.note = "下载完成。点「打开安装包」装完后重启工作台即可（安装向导会提示关掉旧窗口）。";
      setPercent(100);
      state.running = false;
      state.done = true;
      state.finishedAt = Date.now();
      logLine(`安装包已就绪：${dest}`);
    } catch (error) {
      state.error = String(error?.message || error);
      state.running = false;
      state.finishedAt = Date.now();
      logLine(`失败：${state.error}`);
    }
  })();
  return publicState();
}

/** 把下载好的安装包拉起来（NSIS 向导，参数默认下一步下一步） */
export async function openInstaller() {
  const file = state.file || (await latestDownloaded());
  if (!file) throw new Error("还没有下载好的安装包，先点「下载安装包」");
  if (!fs.existsSync(file)) throw new Error(`安装包不在了：${file}`);
  const child = spawn(file, [], { detached: true, stdio: "ignore", windowsHide: false });
  child.unref();
  logLine(`已拉起安装包：${path.basename(file)}`);
  return { file };
}

/** 上次下好、但服务重启过（state 丢了）时，从磁盘上找最新的安装包 */
async function latestDownloaded() {
  try {
    const names = await fsp.readdir(DL_DIR);
    const exes = names.filter((n) => /\.exe$/i.test(n));
    if (!exes.length) return "";
    const withTime = await Promise.all(
      exes.map(async (n) => {
        const full = path.join(DL_DIR, n);
        const st = await fsp.stat(full);
        return { full, mtime: st.mtimeMs };
      })
    );
    withTime.sort((a, b) => b.mtime - a.mtime);
    return withTime[0].full;
  } catch {
    return "";
  }
}

/* ---------------- 源码通道：拉取 + 补依赖 + 重建 ---------------- */

const npmCmd = process.platform === "win32" ? "cmd.exe" : "npm";

function npm(args) {
  return process.platform === "win32" ? runAsync(npmCmd, ["/c", "npm", ...args]) : runAsync("npm", args);
}

async function runStep(label, fn) {
  logLine(label);
  try {
    await fn();
  } catch (error) {
    throw new Error(`${label.replace(/…$/, "")}失败：${String(error?.message || error)}`);
  }
}

/**
 * 源码版一键更新：git pull --ff-only → package.json 变了就 npm install → 前端/服务端变了就 npm run build。
 * 有未提交改动时拒绝执行，免得把在写的东西冲掉。
 */
export async function startGitUpdate() {
  if (state.running) throw Object.assign(new Error("已经在跑一个更新任务了"), { status: 409 });
  const base = gitBase();
  if (!base.isRepo) throw Object.assign(new Error("当前是安装版，没有 git 仓库；请走「下载安装包」通道"), { status: 400 });
  if (base.dirty.length) {
    throw Object.assign(
      new Error(`本机有 ${base.dirty.length} 个未提交的改动（${base.dirty.slice(0, 3).join("、")}${base.dirty.length > 3 ? " 等" : ""}），先提交或 stash 再来更新`),
      { status: 400 }
    );
  }
  reset("git");
  const branch = base.branch || "main";
  void (async () => {
    try {
      const remote = await compareRemote(true);
      if (!remote || !remote.upstreamExists) throw new Error(remote?.error || "远端没有对应分支");
      if (remote.behind === 0) {
        logLine(`已经是最新（${branch} 与远端一致）`);
        state.note = "代码已是最新，不用更新。";
        setPercent(100);
        state.running = false;
        state.done = true;
        state.finishedAt = Date.now();
        return;
      }
      logLine(`远端领先 ${remote.behind} 个提交，开始拉取`);
      if (remote.ahead > 0) logLine(`本地另有 ${remote.ahead} 个提交未推送；快进拉取会失败，先推送或另起分支`);
      await runStep("拉取代码…", () => runAsync("git", ["pull", "--ff-only", "origin", branch], { timeout: 180000 }));
      gitCache = { at: 0, info: null };
      setPercent(45);
      const files = remote.files || [];
      const pkgChanged = files.some((f) => /^package(-lock)?\.json$/.test(f));
      const needBuild = files.some((f) => /^(src\/|index\.html$|vite\.config|public\/|package\.json$|tsconfig)/.test(f));
      if (pkgChanged) {
        await runStep("安装依赖…", () => npm(["install", "--no-audit", "--no-fund"]));
        setPercent(65);
      } else {
        logLine("依赖没变，跳过 npm install");
      }
      if (needBuild) {
        await runStep("重建前端（vite build）…", () => npm(["run", "build"]));
        setPercent(95);
      } else {
        logLine("前端源码没变，跳过构建");
      }
      state.note = "代码已更新。服务端文件变了的话要重启工作台才生效（关掉窗口重新打开）。";
      setPercent(100);
      state.running = false;
      state.done = true;
      state.finishedAt = Date.now();
      logLine("完成");
    } catch (error) {
      state.error = String(error?.message || error);
      state.running = false;
      state.finishedAt = Date.now();
      logLine(`失败：${state.error}`);
    }
  })();
  return publicState();
}

/** 上一轮下载好的安装包路径（设置面板首屏显示「已下载」用） */
export async function downloaded() {
  const file = state.file || (await latestDownloaded());
  return file && fs.existsSync(file) ? { file, size: fs.statSync(file).size } : null;
}