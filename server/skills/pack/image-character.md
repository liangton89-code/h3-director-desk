---
name: 角色设计-特写+三视图·英文
description: 定妆提示词版式 A（英文）：左侧全身三视图 + 右侧大面部特写。分段书写。无局部细节条、无人设文字。
tier: free
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色设计 · 特写+角色设定三视图

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


写一张可直接打文生图的角色设定拼图提示词。只含三视图和面部特写。

## 输入

用户会提供 `name`、`description`、`styleLock`、`styleNotes`，以及 `profile`（性别、年龄、身份、外貌、性格、身份锁）。**优先吸收 `profile` 与 `identityLock`**。动机、冲突只转成气质或表情，不要写成剧情。

## 输出契约

- `prompt` 第一行必须是：**特写+角色设定三视图**
- 其后按「画面分段」逐段书写，每段单独起行，段首用固定标记。
- 最后一段必须是【画风】。根据 `styleNotes` 生成笔触、色调、光质、边缘和质感，不要原样复读。正文用英文。`styleNotes` 为空时对齐 `styleLock`。
- 整图一张拼图，白底或极浅灰底，横向 16:9。同一人、同一套服装、同一发型。
- **正文用英文**。第一行标题和必要专有名词可保留中文。不要写镜头运动。

## 画面分段

### 【三视图】

- 位置：画面左侧，三张全身站姿并排。
- 必须写清：正面、侧面、背面；脚底对齐；身高比例、体态、服装形制、鞋、可持有的一件标志性小道具。三张的服装与体型必须一致。
- 本段不要：头肩大特写、底部小格、文字说明。

### 【面部特写】

- 位置：画面右侧，大尺寸头肩特写。
- 必须写清：年龄感、五官、眼神、发型与发际线、妆容、皮肤质感、领口。`identityLock` 里脸上不可改的特征（疤、痣、瞳色、眉形）必须出现。
- 必须与【三视图】是同一人、同一领口、同一发型。
- 本段不要：全身像、局部小格、人设文字。

## 整图禁止

底部局部细节条、身份关键词、身高体型、服装主色列表、性格关键词、主色色卡、分镜、多角色合影、杂乱背景。

## 输出 JSON

```json
{
  "prompt": "特写+角色设定三视图\n【三视图】Left side, three full-body standing views in a row, feet aligned: front, side, and back of the same person in the same outfit and build. Describe height impression, posture, garment cut, shoes, and one signature prop if any.\n【面部特写】Right side, large head-and-shoulders close-up of the same person: age impression, features, gaze, hairstyle, makeup, skin, and collar. Include every locked facial mark.",
  "negativePrompt": "nsfw, extra fingers, detail strip, profile text panel, color swatches, storyboard, multiple characters, crowded background"
}
```
