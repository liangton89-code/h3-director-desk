# 导演台本机配音通道（CosyVoice3-0.5B）

## 定位
本机离线 TTS。默认跑 **CPU**，不吃显存，可与 tela 出片、OpenTV 并行。
权重与代码直接复用机上的 VoiceStudio（`D:\VoiceStudio`），不依赖它的 3900 后端是否起来。

## 组成
| 文件 | 作用 |
|---|---|
| `server/voice_cosy.py` | Python sidecar，stdin/stdout 一行一 JSON；`op` = `synth` / `preload` / `ping` / `quit` |
| `server/cosy.mjs` | Node 侧封装：串行队列、冷启一次常驻、超时 20 分钟、产物落 `data/out/voice-<id>.wav` |
| `server/index.mjs` | 三条路由：`GET /api/cosy/status`、`POST /api/cosy/warm`、`POST /api/cosy/speak` |

## 接口
```http
POST http://127.0.0.1:8787/api/cosy/speak
Content-Type: application/json

{
  "text": "要念的台词",
  "instruct": "用低沉、克制的中年男声，语速偏慢",   // 可选：调语气/风格
  "refAudio": "D:\\绝对路径\\音色参考.wav",          // 可选：垫参考音 → 零样本克隆，音色随它
  "refText": "参考音里说的原话",                     // 可选：填了走 zero_shot，更贴韵律
  "speed": 1.0,
  "seed": 1986
}
```
返回 `{ ok, voice:{ file, abs, url, sec, seconds, device, engine }, clone }`。
取音：`GET /api/gen/file/voice-xxxx.wav`。输出 24 kHz 单声道 16-bit WAV。

## 实测（RTX 5060 Ti 同机，tela 占用显存，配音跑 CPU）
| 场景 | 语音时长 | 耗时 |
|---|---|---|
| 首条（含加载权重） | 8.28 s | 55.6 s |
| 热态（模型已常驻） | 4.00 s | 18.0 s |
| 克隆（refAudio 垫音色） | 3.28 s | 16.1 s |

即热态约 **4.5 倍实时**，一句 8 秒旁白约 35 秒出，够离线配音用。

## 换引擎 / 换权重
环境变量覆盖：
- `DIRECTOR_COSY_DEVICE=gpu` —— 上显卡（**必须先停 tela**，否则 OOM）
- `DIRECTOR_COSY_PYTHON` —— 换解释器（默认 `D:\VoiceStudio\.venvs\cosy\Scripts\python.exe`）
- `DIRECTOR_COSY_CHECKOUT` —— CosyVoice 源码目录
- `DIRECTOR_COSY_MODEL` —— 权重目录（默认 `...\pretrained_models\Fun-CosyVoice3-0.5B`）

## 音色怎么定（底声机制，2026-12-20 修）
v3 权重**没有内置音色**，不给参考音时以前一律落到 `asset/zero_shot_prompt.wav`——实测基频约 **267 Hz（女声）**，所以「设了男声却出女声」，`instruct` 改不了性别。现在：

| 情况 | 用什么当 `ref_audio` |
|---|---|
| 资产上设了参考音 | 那段 wav 本身（`refSource = reference`，真克隆） |
| 没设参考音 + Spark 可用 | 按 `性别-年龄-音高` 用 Spark-TTS 现造一段中性短句当底声，缓存在 `data/voice-bases/<键>.wav`（`refSource = base`） |
| 没设参考音 + Spark 缺失 | 退回权重自带提示音，按性别挑：男 `cross_lingual_prompt.wav`（约 149 Hz）/ 女 `zero_shot_prompt.wav`（`refSource = default-clip`） |

底声只在第一次生成时造一次（约 30 秒），之后同档位直接复用；造完会立刻卸掉 Spark 权重，把显存让给 tela。
实测：`male-middle_age-low` 底声 107 Hz → CosyVoice 输出的样音 102 Hz（修前同一段是 267 Hz 的女声）。

## 已知边界
- 底声是按档位「造」的，同一档位的不同角色会拿到同一副底声；要各人各声，就上传 / 生成一段满意的参考音并「设为参考音」。
- `server/tts.mjs`（Spark-TTS 0.5B，16 kHz，试音用）与 `server/voice.mjs`（H3 `voice_state` 角色席位）是既有逻辑，本通道未改动。

## 三个试音引擎（素材的音色 → 声音素材库）
| engine | 走哪条路 | 音色从哪来 | 前提 |
|---|---|---|---|
| `voicestudio`（默认） | 直接 POST `http://127.0.0.1:3900/v1/audio/speech` | VoiceStudio 里建的**音色档案**（下拉框选），默认音也行 | VoiceStudio 开着 |
| `cosy` | 自己拉 python sidecar（`server/voice_cosy.py`），跑 CPU | 角色参考音 → 否则按档位造底声 | `.venvs/cosy` + 权重 |
| `spark` | 本机 Spark-TTS 常驻 worker | 四个档位造声线 | `.tts` 运行时 |

不传 `engine` 时按 `voicestudio → cosy → spark` 的顺序自动挑。`server/voicestudio.mjs` 是这一层的封装：
- `status()`：`GET /health` + `/engines/tts`，拿到版本、设备、当前引擎（实测 `omnivoice` / `cuda (RTX 5060 Ti)`）。
- `voices()`：`GET /v1/audio/voices`，返回音色档案与 OpenAI 别名；前端只列 `profile`。
- `speak()`：`POST /v1/audio/speech`，`response_format: wav`，可带 `speed`（跟资产语速档位映射）/`seed`，产物直接写进资产目录。

实测（本机，OmniVoice 已热）：冷启一句 2.7 秒的台词 41 秒（含模型进显存），热态 2.6 秒台词 2.3 秒出。
角色选过的音色存到 `asset.voice.vsVoice`，下次进来默认还是它；接口另给 `GET /api/voicestudio/status`、`GET /api/voicestudio/voices`。

## 素材的声音生成（2026-12-20 接入）
资产详情页的「声音素材库」现在两个引擎可选，接口还是同一个：

```http
POST /api/projects/<pid>/assets/<aid>/sound
{ "text": "台词", "engine": "cosy", "count": 2, "label": "样音" }
```

- `engine`：`cosy` = 本通道（VoiceStudio），`spark` = 原来的 Spark-TTS；**不传**时按可用性自动选，VoiceStudio 的 python 与权重都在就走 cosy，否则退回 spark。
- cosy 模式下：资产的性别/年龄/音高/语速 + 音色描述拼成指令（`cosy.instructFromVoice`），语速档位映射成 `speed`（slow 0.9 / natural 1.0 / fast 1.12）；`count` 条候选只换 `seed`。
- 资产上已设参考音（`voice.referenceFile`）时，自动把那段绝对路径当 `ref_audio` 走零样本克隆，返回的 sound 带 `cloned: true`。
- 产物落在资产自己的目录（`snd_*.wav`，24 kHz），写进 `asset.sounds`，`source` 记 `cosyvoice3`、`engine` 记 `cosy`；「设为参考音」后出片即按这段音色。
- 前端「资产详情 → 音色 → 声音素材库」有引擎下拉框，按 `/api/cosy/status` 判断 VoiceStudio 在不在；资产画布上的「配音」不传 engine，走自动选择。
