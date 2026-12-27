// 桌面端入口：在 Electron 主进程里直接拉起导演工作台服务，再用应用窗口打开，
// 不再经过浏览器页面；生产构建静态托管，启动就是单窗口。
import { app, BrowserWindow, Menu, dialog, shell } from "electron";
import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, "..");
const WORKSPACE = "D:\\director";

// 部分 Windows 环境（管理员会话 / 受管桌面）下 Chromium 沙箱初始化失败会静默退出，本地应用直接关闭以保稳。
app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("disable-gpu-sandbox");

let win = null;

// GUI 进程没有可写的控制台：服务端（tela 预热、出片进度轮询）一 console.log，
// 管道是断的就会抛 EPIPE，Electron 直接弹「A JavaScript error occurred in the main process」。
// 这里统一兜住：stdout/stderr 的写错误只吞掉，console 换成永不抛的实现；
// 真出错也先落 desktop.log，不打断窗口。
function hardenStdio() {
  for (const stream of [process.stdout, process.stderr]) {
    if (!stream || typeof stream.on !== "function") continue;
    stream.on("error", (error) => {
      if (error?.code === "EPIPE") return;
      try {
        logLine(`stdout/stderr 出错：${String(error?.stack || error)}`);
      } catch {
        /* 记不下来就算了 */
      }
    });
  }
  const write = (stream) => (...args) => {
    try {
      if (!stream || stream.destroyed || stream.writableEnded) return;
      stream.write(`${args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" ")}\n`);
    } catch {
      /* 控制台没了就算了 */
    }
  };
  console.log = write(process.stdout);
  console.info = write(process.stdout);
  console.debug = () => {};
  console.warn = write(process.stderr);
  console.error = write(process.stderr);
  process.on("uncaughtException", (error) => {
    if (error?.code === "EPIPE") return;
    try {
      logLine(`主进程未捕获异常：${String(error?.stack || error)}`);
    } catch {
      /* 日志失败不上抛 */
    }
  });
}

hardenStdio();

function logLine(text) {
  try {
    if (!process.env.DIRECTOR_DATA) return;
    fs.appendFileSync(
      path.join(process.env.DIRECTOR_DATA, "desktop.log"),
      `[${new Date().toISOString()}] ${text}\n`
    );
  } catch {
    /* 日志失败不影响启动 */
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/** 数据目录：环境变量 > 上次记住的 > 旧工作区 D:\director\data > 用户目录 */
function resolveDataDir() {
  if (process.env.DIRECTOR_DATA) return path.resolve(process.env.DIRECTOR_DATA);
  const cfgFile = path.join(app.getPath("userData"), "desktop.json");
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  } catch {
    /* 首次启动 */
  }
  if (cfg.dataDir && fs.existsSync(cfg.dataDir)) return cfg.dataDir;
  const legacy = path.join(WORKSPACE, "data");
  if (fs.existsSync(path.join(legacy, "projects"))) {
    try {
      fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
      fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, dataDir: legacy }, null, 2));
    } catch {
      /* 记住失败不影响启动 */
    }
    return legacy;
  }
  const dir = path.join(app.getPath("userData"), "data");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 旧工作区里的大模型工具（tela 出片、Spark 配音）按需复用，不打包进安装包 */
function wireEngineEnv() {
  const pairs = [
    ["TELA_EXE", path.join(WORKSPACE, ".tela", "bin", "tela.exe")],
    ["TELA_MODELS", path.join(WORKSPACE, ".tela", "models")],
    ["SPARK_HOME", path.join(WORKSPACE, ".tts")]
  ];
  for (const [name, p] of pairs) {
    if (!process.env[name] && fs.existsSync(p)) process.env[name] = p;
  }
}

function waitHealth(url, timeoutMs = 45000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http
        .get(url, (res) => {
          res.resume();
          if (res.statusCode === 200) return resolve();
          retry();
        })
        .on("error", retry);
    };
    const retry = () => {
      if (Date.now() - start > timeoutMs) return reject(new Error("工作台服务启动超时"));
      setTimeout(tick, 250);
    };
    tick();
  });
}

async function createWindow(url) {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: "#12110f",
    autoHideMenuBar: true,
    title: "H3 导演工作台",
    icon: path.join(APP_ROOT, "build", "icon.ico"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  Menu.setApplicationMenu(null);
  win.once("ready-to-show", () => win.show());
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target) && !target.startsWith(url)) shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && (input.key === "F12" || (input.control && input.shift && input.key.toLowerCase() === "i"))) {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
  win.on("closed", () => {
    win = null;
  });
  await win.loadURL(url);
}

app
  .whenReady()
  .then(async () => {
    try {
      wireEngineEnv();
      process.env.DIRECTOR_DATA = resolveDataDir();
      process.env.NODE_ENV = "production";
      process.env.HOST = "127.0.0.1";
      process.env.PORT = String(await freePort());
      await import(pathToFileURL(path.join(APP_ROOT, "server", "index.mjs")).href);
      const url = `http://127.0.0.1:${process.env.PORT}`;
      await waitHealth(`${url}/api/health`);
      await createWindow(url);
      logLine(`桌面窗口已打开：${url}，数据目录 ${process.env.DIRECTOR_DATA}`);
    } catch (error) {
      logLine(`启动失败：${String(error?.stack || error)}`);
      dialog.showErrorBox("H3 导演工作台启动失败", String(error?.stack || error));
      app.quit();
    }
  });

app.on("window-all-closed", () => app.quit());
