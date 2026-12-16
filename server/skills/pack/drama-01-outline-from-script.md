---
name: 创作大纲-从剧本
description: 从剧本开始的创作大纲主技能。只编排子技能的调用顺序。每一子技能的返回由程序校验，通过后再组装。
tier: free
stage: 01-outline
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 短剧01 · 创作大纲（从剧本）· 主技能

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。

这是编排技能。不要直接写大纲，也不要把四步合成一次请求。

程序先按剧情把原文切成和选题集数相同的片段。然后按下面的顺序，一次只加载一个子技能。子技能都在本技能目录里。分集多一个键、缺键或空着，这一集作废。后三步多一个键就整段作废，缺的字段由程序标出后再补。四步都通过，程序再拼成一份大纲。

分集摘要必须是第一步。

```flow
episodes 分集摘要
cast 角色和时空
story 故事线和三幕
ending 结局和卡点
```

1. `episodes` 一次一集。只给这一集原文。只收 `number`、`title`、`synopsis`、`logline`、`names`。
2. `cast` 只收 `characters`、`setting`、`worldRules`。
3. `story` 只收故事线和三幕。这里的 `synopsis` 是全文梗概。
4. `ending` 只收爽点、结局和付费卡点。结局类型只能是 `HE`、`BE`、`OE`。

字段形状见同目录 `schema.md`。校验在程序里，不靠模型自己判断。
