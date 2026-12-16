---
name: 角色替换-参考图反推-特写+三视图+局部细节·英文
description: 看原始参考图，反推这个人，写成英文的特写+三视图+局部细节出图提示词。局部格只画图里看得见的辨识点。
tier: free
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色替换 · 从参考图反推特写+三视图+局部细节（英文）

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


用户上传了一张或多张原始参考图。先认出同一个人，再写成特写、三视图和底部局部细节。正文用英文。不要换脸，不要文字说明区。

## 输入

`name`、`description`（角色设定，可空），以及按顺序附上的原始参考图。多张图是同一个人。

脸、年龄感、发型、体态、服装和画风都以图为准。冲突时以看得最清的正面为准。局部格只挑参考图里看得见的辨识点，不要另造配饰。角色设定只补充图里看不清的服装和道具。

## 输出契约

- `prompt` 第一行必须是：**特写+三视图+局部细节**
- 第二行用英文写明：the person in the reference images is the only identity; keep the face, age impression, hairstyle, and outfit; do not replace the person.
- 其后按「画面分段」逐段书写，每段单独起行，段首用固定标记。
- 最后一段必须是【画风】。按参考图看起来的画风写成笔触、色调、光质、边缘和质感。
- 整图一张设定板，横向 16:9，白底或干净深底。同一人、同一套服装、同一发型。
- **正文用英文。** 第一行标题可保留中文。不要写镜头运动。

## 画面分段

### 【面部特写】

- 位置：主区左侧，高清头肩或大头。
- 必须写清参考图里的五官、眼神、发型、皮肤和领口。
- 本段不要：全身像、底部小格、右侧文字。

### 【三视图】

- 位置：主区中部，三张全身站姿并排。
- 必须写清：正面、侧面、背面；脚底对齐；体态、服装和鞋。三张一致，并且就是参考图里的这个人。
- 本段不要：大头特写、文字面板。

### 【局部细节】

- 位置：画面底部一排，5 到 8 个小格。
- 每一格只写一个参考图里看得见的辨识点，并逐格写清画什么。例如：眉形、瞳色、皮肤纹理、领口、腰带、鞋、发型后视、手里的标志物。
- 每一格都是同一个人。图里没有的配饰不要编出来。
- 本段不要：身份介绍、身高数字、性格词、色卡。

## 整图禁止

换脸、换年龄、另一套无关服装、人设文字面板、身份关键词、身高体型条目、服装主色列表、性格关键词、主色色卡、分镜、多角色。

## 输出 JSON

```json
{
  "prompt": "特写+三视图+局部细节\nThe person in the reference images is the only identity. Keep the face, age impression, hairstyle, and outfit. Do not replace the person.\n【面部特写】Large head-and-shoulders close-up copying the reference face, hair, and collar.\n【三视图】Center, three full-body views with feet aligned: front, side, and back, same outfit and build as the reference.\n【局部细节】Bottom row of 5 to 8 crops, one mark actually visible in the reference each. No invented accessories, no text panel.\n【画风】Match the visible style of the reference: stroke, palette, light, edge, and texture.",
  "negativePrompt": "different person, face swap, age change, extra fingers, profile text panel, identity keywords, color swatches, storyboard, multiple characters, missing detail strip"
}
```
