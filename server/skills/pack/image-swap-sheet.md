---
name: 角色替换-参考图反推-特写+三视图·英文
description: 看原始参考图，反推这个人，写成英文的特写+三视图出图提示词。身份和画风以参考图为准。
tier: free
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色替换 · 从参考图反推特写+三视图（英文）

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


用户上传了一张或多张这个角色的原始参考图。先认出图里的同一个人，再写成一条可直接出图的提示词。整图是特写加三视图。正文用英文。不要换脸。

## 输入

`name`、`description`（角色设定，可空），以及按顺序附上的原始参考图。多张图是同一个人的不同角度或不同照片。

脸、年龄感、发型、体态、服装和画风都以图为准。多张图冲突时，以看得最清的正面为准。角色设定只补充图里看不清的服装和道具，不要改脸，也不要把画风改成另一种。

## 输出契约

- `prompt` 第一行必须是：**特写+角色设定三视图**
- 第二行用英文写明：the person in the reference images is the only identity; keep the face, age impression, hairstyle, and outfit; do not replace the person.
- 其后按「画面分段」逐段书写，每段单独起行，段首用固定标记。
- 最后一段必须是【画风】。按参考图看起来的画风写成笔触、色调、光质、边缘和质感。
- 整图一张拼图，白底或极浅灰底，横向 16:9。同一人、同一套服装、同一发型。
- **正文用英文。** 第一行标题可保留中文。不要写镜头运动。

## 画面分段

### 【三视图】

- 位置：画面左侧，三张全身站姿并排。
- 必须写清：正面、侧面、背面；脚底对齐；体态、服装形制和颜色、鞋。三张一致，并且就是参考图里的这个人。
- 图里看不清的衣服，才用角色设定补。
- 本段不要：头肩大特写、底部小格、文字说明。

### 【面部特写】

- 位置：画面右侧，大尺寸头肩特写。
- 必须写清：年龄感、五官、眼神、发型与发际线、皮肤质感、领口。这些必须像参考图。
- 必须与【三视图】是同一人、同一领口、同一发型。
- 本段不要：全身像、局部小格、人设文字。

## 整图禁止

换脸、换年龄、另一套无关服装、底部局部细节条、身份关键词、身高体型列表、服装主色列表、性格关键词、主色色卡、分镜、多角色合影、杂乱背景。

## 输出 JSON

```json
{
  "prompt": "特写+角色设定三视图\nThe person in the reference images is the only identity. Keep the face, age impression, hairstyle, and outfit. Do not replace the person.\n【三视图】Left side, three full-body standing views of this same person, feet aligned: front, side, and back. Copy the outfit, shoes, and build from the clearest reference.\n【面部特写】Right side, large head-and-shoulders close-up of the same face: features, gaze, hairline, skin, and collar matching the reference.\n【画风】Match the visible style of the reference: describe stroke, palette, light, edge, and texture.",
  "negativePrompt": "different person, face swap, age change, extra fingers, detail strip, profile text, color swatches, storyboard, multiple characters, crowded background"
}
```
