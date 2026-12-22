#!/usr/bin/env node
/**
 * 把「豆包」注册成 OpenTV 的本机 Agent（写 ~/.opentv/config.json 的 customAgents）
 * 用法： node install.mjs        注册/更新
 *        node install.mjs --default   同时设为 OpenTV 默认 Agent
 *        node install.mjs --remove    卸载
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'doubao-agent.mjs');
const NODE_BIN = process.env.DOUBAO_AGENT_NODE || 'C:\\Program Files\\nodejs\\node.exe';
const CFG = path.join(os.homedir(), '.opentv', 'config.json');

const args = process.argv.slice(2);
const wantRemove = args.includes('--remove');
const wantDefault = args.includes('--default');

if (!fs.existsSync(CFG)) {
  console.error(`✗ 找不到 ${CFG}，请先启动一次 OpenTV。`);
  process.exit(1);
}
if (!fs.existsSync(NODE_BIN)) {
  console.error(`✗ 找不到 node：${NODE_BIN}，可用 DOUBAO_AGENT_NODE 环境变量指定。`);
  process.exit(1);
}

const raw = fs.readFileSync(CFG, 'utf8');
const cfg = JSON.parse(raw);

// 备份
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const bak = `${CFG}.bak-${stamp}`;
fs.writeFileSync(bak, raw, 'utf8');

const list = Array.isArray(cfg.customAgents) ? cfg.customAgents : [];
const without = list.filter((a) => a && a.id !== 'doubao');

if (wantRemove) {
  cfg.customAgents = without;
  if (cfg.settings?.defaultAgent?.agentId === 'doubao') {
    delete cfg.settings.defaultAgent;
  }
  fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2), 'utf8');
  console.log(`✓ 已卸载「豆包」本机 Agent。备份：${bak}`);
  process.exit(0);
}

const entry = {
  id: 'doubao',
  label: '豆包 (Doubao)',
  bin: NODE_BIN,
  argsTemplate: [SCRIPT, '{prompt}'],
  models: ['default'],
  supportsMcp: true,
  description: '豆包本机 Agent 壳：接 OpenTV 画布状态查询，回答走本机模型接口（默认 DeepSeek）。',
};

cfg.customAgents = [...without, entry];
if (wantDefault) {
  cfg.settings = cfg.settings || {};
  cfg.settings.defaultAgent = { agentId: 'doubao', modelId: 'default' };
}

fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2), 'utf8');
console.log(`✓ 已注册「豆包 (Doubao)」为本机 Agent`);
console.log(`  bin        : ${NODE_BIN}`);
console.log(`  入口脚本   : ${SCRIPT}`);
console.log(`  默认 Agent : ${wantDefault ? '已设为豆包' : '未改动（仍是 ' + (cfg.settings?.defaultAgent?.agentId || '未设置') + '）'}`);
console.log(`  配置备份   : ${bak}`);
console.log('  重启 OpenTV 后生效（Agent 面板下拉里选「豆包 (Doubao)」）。');
