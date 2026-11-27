// 构建 3D 导演台子应用 → public/3d。跳过 tsc（demo 源码带少量类型噪音，运行期不影响）。
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");

const result = spawnSync(process.execPath, [viteBin, "build", "--config", "vite.config.ts"], {
  cwd: path.join(root, "director3d"),
  stdio: "inherit",
});

if (result.status !== 0) {
  console.error("3D 子应用构建失败。");
  process.exit(result.status ?? 1);
}
console.log("3D 子应用已构建到 public/3d");
