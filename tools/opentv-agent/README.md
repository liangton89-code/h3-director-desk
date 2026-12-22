# 豆包 × OpenTV 本机 Agent

把「豆包」接成 OpenTV Agent 面板里可选的本机 Agent。OpenTV 的本机 Agent 协议是：把 prompt 当参数交给一个可执行文件，把它的 stdout 当流式回复显示。

## 文件

| 文件 | 作用 |
|---|---|
| `doubao-agent.mjs` | 壳主体：收 prompt → 调模型（流式）→ 写 stdout；内置精简画布工具 + OpenTV 原生 MCP 画布工具 |
| `config.json` | 模型配置（baseUrl / model / apiKey / maxToolRounds） |
| `install.mjs` | 往 `~/.opentv/config.json` 的 `customAgents` 注册/卸载（自动备份） |
| `logs/agent.log` | 每轮 prompt 长度、MCP 工具数、工具调用与报错 |

## 当前接线

```
OpenTV Agent 面板 → 豆包 (Doubao)
  bin         : C:\Program Files\nodejs\node.exe
  argsTemplate: ["D:\director\tools\opentv-agent\doubao-agent.mjs", "{prompt}"]
  supportsMcp : true   ← 面板据此显示「画布工具」，而不是「仅支持纯对话」
  默认 Agent   : doubao（config.json → settings.defaultAgent）
  模型         : DeepSeek（deepseek-chat，取环境变量 DEEPSEEK_API_KEY）
```

## 设为默认 Agent（需对 OpenTV 打一处小补丁）

OpenTV 源码里有一个硬白名单：

```js
var supported = new Set(["codex","claude","agy","hermes","dsh"]);
function defaultAgentId(v){ ...; return supported.has(v) ? v : "opentv-native" }
```

不在名单里的 agent 会被强行降级成 `opentv-native`（所以早期 `dsh` 也显示成 opentv-native）。要让它认「豆包」，在
`D:\opentv\resources\app-server\chunks\chunk-CFK5U73D.mjs` 里把 `"doubao"` 加进该白名单：

```js
var supported=new Set(["codex","claude","agy","hermes","dsh","doubao"]);
```

改完 `node --check` 过一遍，重启 OpenTV，再执行 `install.mjs --default`，`GET /api/settings` 的 `defaultAgent` 就会稳定是 `doubao`。

- 备份：`D:\director\data\out\chunk-CFK5U73D.mjs.bak-20261220-002724`（该备份已含两处 sglang 多参考图补丁，但**不含**本白名单）
- **OpenTV 升级会覆盖这个文件**，升级后要重打三处补丁（两处 sglang + 这一处白名单）
- 已知：用 API 直接 `POST /agent/sessions` 不带 `agentId` 时仍会落到内置 `opentv-native`，这是 OpenTV 自己的会话默认值；界面里的默认 Agent 走的是本设置

## 常用操作

```powershell
# 注册 / 更新（幂等）
node D:\director\tools\opentv-agent\install.mjs

# 同时设为 OpenTV 默认 Agent
node D:\director\tools\opentv-agent\install.mjs --default

# 卸载
node D:\director\tools\opentv-agent\install.mjs --remove

# 命令行单测（不经 OpenTV）
node D:\director\tools\opentv-agent\doubao-agent.mjs "画布上还有几个节点没跑完？"
```

改完配置需**重启 OpenTV** 生效。

## 能力

**精简只读工具**（优先用，返回短）

- `opentv_list_projects`：项目列表
- `opentv_canvas_status`：各画布节点状态统计 + 未完成清单
- `opentv_node_get`：单节点提示词 / 负面词 / 模型 / 比例 / 分辨率 / 时长 / 报错

**精简写入工具**

- `opentv_node_patch`：改单节点字段（`prompt / negativePrompt / label / aspectRatio / resolution / durationSec / model / mode / generateAudio`）
- `opentv_run_node`：单节点运行（重跑），可等最多 90 秒回报状态

**OpenTV 原生画布工具（MCP）**

声明 `supportsMcp: true` 后，OpenTV 会挂会话级 MCP 通道，把地址塞进 `OPENTV_MCP_URL`、令牌塞进 `OPENTV_MCP_TOKEN`（每轮一次性）。壳内实现了最小 MCP 客户端：`initialize → notifications/initialized → tools/list（分页）→ tools/call`，实测拿到 50 个原生工具（建节点、连线、生成素材等），只屏蔽名字含 delete/destroy/drop/purge/truncate 的破坏性工具。

同名工具以精简版为准（原生 `opentv_get_canvas` 会把整张画布 dump 出来，几轮就冲爆上下文）；原生工具只在精简工具做不到时才用。

## 写权限的四道闸

1. **先预览后落笔**：`confirm` 缺省 false，只返回「旧 → 新」对照；主人明确同意后才 `confirm=true` 真写。
2. **写前整张画布备份**：快照存到 `D:\director\data\out\canvas-<项目>-<画布>-backup-<时间戳>.json`。
3. **revision 乐观锁**：提交带 `expectedRevision`，期间画布被别人改过就整笔失败（`Canvas revision conflict`），不会覆盖别人的改动。
4. **只改不删**：白名单字段之外一律拒绝；不新增/删除节点、不改连线、不批量跑全画布。

改提示词后节点会标 `stale`，需重跑才出新图 / 新片。

## 排障

| 现象 | 处理 |
|---|---|
| 面板仍显示「仅支持纯对话」 | 确认 `/api/agents` 里 `doubao` 的 `supportsMcp` 为 true；重启 OpenTV，再重开 Agent 面板 |
| 默认 Agent 又变回 `opentv-native` | OpenTV 升级把 `chunk-CFK5U73D.mjs` 覆盖了，重打白名单补丁再 `install.mjs --default` |
| 回复里出现 `<invoke>` 之类片段 | 工具轮次没走完（`maxToolRounds` 默认 12），再说一次或缩小到单节点 |
| `Canvas revision conflict` | 画布被别人改过，重读一次再提交即可；不是参数问题 |
| 面板报「未返回有效文本输出」 | 看 `logs/agent.log`；多半是模型 key 失效或到 api.deepseek.com 不通 |

## 换成豆包（火山方舟）大脑

编辑 `config.json`：

```json
{
  "baseUrl": "https://ark.cn-beijing.volces.com/api/v3",
  "model": "doubao-seed-1-6-250615",
  "apiKey": "你的方舟 key",
  "apiKeyEnv": ""
}
```

任何 OpenAI 兼容端点都行。

## 已验证

| 场景 | 结果 |
|---|---|
| 面板问答 | 6 秒返回，自行调用画布查询 |
| 读 `vid-shot-04b2` | 正确读出 `Canvas revision conflict` 与提示词开头 |
| 改 `vid-shot-04b2` label | 写入成功（revision 变更、节点数不变），已还原并核对 |
| 未确认时的改动 | 只返回预览，不落盘 |
| MCP 工具发现 | 50 个原生工具，1 个破坏性被挡，合并后 52 个可用 |

## 回滚

```powershell
node D:\director\tools\opentv-agent\install.mjs --remove
copy C:\Users\Administrator\.opentv\config.json.bak-<时间戳> C:\Users\Administrator\.opentv\config.json
```
