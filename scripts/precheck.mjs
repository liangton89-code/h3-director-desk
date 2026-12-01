#!/usr/bin/env node
// 终端版自检：node scripts/precheck.mjs
// 缺模型/缺节点/缺工具都会列出来（含下载位置），有问题时退出码 1。
import { runCheck } from "../server/precheck.mjs";

const levelMark = { ok: "  ✓", warn: "  !", error: "  ✗" };

const result = await runCheck();
console.log(`\n环境自检：${result.summary}（${result.checkedAt.replace("T", " ").slice(0, 19)}）\n`);
for (const item of result.checks) {
  console.log(`${levelMark[item.level] || "  "} ${item.label}`);
  if (item.level !== "ok" && item.detail) console.log(`      ${item.detail}`);
  if (item.level !== "ok" && item.fix) {
    for (const line of String(item.fix).split("\n")) console.log(`      ${line}`);
  }
}
console.log("");
if (!result.passed) {
  console.error(`有 ${result.errors} 项必须先处理。`);
  process.exitCode = 1;
} else {
  console.log("全部通过。");
}
