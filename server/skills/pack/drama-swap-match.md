---
name: 角色替换-配对
description: 按原片人物的外观和用户上传的角色，给出替换建议。只返回人员 id 和角色 id。
tier: free
stage: swap
author: AI搅拌手
copyright: "© 2026 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 配对

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


输入里有原片人物和要换上的角色，id 必须原样抄回。附图若有，按文字里的角色顺序对应。

输出一个 JSON：

```json
{ "pairs": [{ "personId": "", "castId": "" }] }
```

对不上的人不要写进 pairs。不要发明输入里没有的 id。
