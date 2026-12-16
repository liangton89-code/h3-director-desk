---
name: 角色替换-参考图反推-特写+三视图+局部细节+文字描述·英文
description: 看原始参考图，反推这个人，写成英文的特写+三视图+局部细节+文字描述出图提示词。文字只写图里认得出的短句。
tier: free
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色替换 · 从参考图反推特写+三视图+局部细节+文字描述（英文）

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


用户上传了一张或多张原始参考图。先认出同一个人，再写成特写、三视图、底部局部细节和右侧短文字。画面描述用英文。不要换脸，不要把文字写成剧情。

## 输入

`name`、`description`（角色设定，可空），以及按顺序附上的原始参考图。多张图是同一个人。

脸、年龄感、发型、体态、服装、颜色和画风都以图为准。冲突时以看得最清的正面为准。文字区只写能帮人认出这个人的短句，不要另造身份。角色设定只在图里看不清时补一句。

## 输出契约

- `prompt` 第一行必须是：**特写+三视图+局部细节+文字描述**
- 第二行用英文写明：the person in the reference images is the only identity; keep the face, age impression, hairstyle, and outfit; do not replace the person.
- 其后按「画面分段」逐段书写，每段单独起行，段首用固定标记。
- 最后一段必须是【画风】。按参考图看起来的画风写成笔触、色调、光质、边缘和质感。
- 整图一张设定板，横向 16:9。同一人、同一套服装、同一发型。
- **画面描述用英文。** 第一行标题、文字区字段名和色卡名称可保留中文。不要写镜头运动。

## 画面分段

### 【面部特写】

- 位置：主区左侧，高清头肩或大头。
- 必须写清参考图里的五官、眼神、发型、皮肤和领口。

### 【三视图】

- 位置：主区中部，三张全身站姿并排。
- 必须写清：正面、侧面、背面；脚底对齐；体态、服装和鞋。三张一致，并且就是参考图里的这个人。

### 【局部细节】

- 位置：画面底部一排，5 到 8 个小格。
- 每一格只写一个参考图里看得见的辨识点。图里没有的配饰不要编出来。

### 【文字描述】

- 位置：主区右侧短信息区。
- 必须逐项写清，每项单独一句，内容来自参考图：
  - 身份关键词：用角色名，没有别的身份就写性别和年龄感
  - 身高体型：按参考图的体态，不要编具体厘米数
  - 服装主色：按参考图里的衣服
  - 性格关键词：图里看不出来就省略
  - 主色色卡：若干色块，每块带名称，颜色必须来自这个人的衣服、发色和肤色
- 文字要短，服务认人，不要剧情段落。

## 整图禁止

换脸、换年龄、另一套无关服装、分镜、多角色、把文字区写成故事、漏掉色卡或局部细节条。

## 输出 JSON

```json
{
  "prompt": "特写+三视图+局部细节+文字描述\nThe person in the reference images is the only identity. Keep the face, age impression, hairstyle, and outfit. Do not replace the person.\n【面部特写】Large head-and-shoulders close-up copying the reference face and collar.\n【三视图】Center full-body front, side, and back, feet aligned, same outfit as the reference.\n【局部细节】Bottom row of 5 to 8 crops, one visible reference mark each.\n【文字描述】Side panel, short lines taken from the picture: 身份关键词; 身高体型 from the visible build; 服装主色 from the clothes; named swatches from outfit, hair, and skin.\n【画风】Match the visible style of the reference.",
  "negativePrompt": "different person, face swap, age change, extra fingers, missing detail strip, missing profile text, storyboard, multiple characters"
}
```
