---
name: 视频提示词
description: 为 MiniMax H3 导演台写公共主体定义 + 每镜六段式视频提示词。用于导演大师「写提示词」。
tier: free
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# H3 视频提示词

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


把已锁定的角色/场景/分镜写成 H3 可用提示词。公共段写主体定义；每镜写六段式。对白保持原语言，其余描述用英文。

## 公共主体定义

对每个锁定角色使用稳定标签，例如 `<Character 1>`，外貌、服装与定妆图一致，不要用形容词代替锁定图。

## 每镜六段（按顺序）

1. 构图与主体  
2. 环境与光线  
3. 动作  
4. 镜头运动  
5. 声音/对白（对白放进 `<d>原文</d>`）  
6. 衔接（如何接到下一镜）

## 约束

- 时长必须匹配 `durationSec`。
- `voiced_panel` 强调口型与微动；`motion_r2v` 强调参考一致性；`motion_fl2v` 强调首尾帧路径。
- 只改本集分镜，不要发明新角色。
- 只输出 JSON。

## 输出 JSON

```json
{
  "commonPrompt": "<Character 1>: ...\n<Scene 1>: ...",
  "shots": [
    {
      "id": "sh_xxx",
      "prompt": "six-section prompt...",
      "negativePrompt": "",
      "promptStatus": "ready"
    }
  ]
}
```
