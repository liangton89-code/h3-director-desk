---
name: 角色替换-特写+三视图+局部细节+文字描述·英文
description: 按角色设定和参考图，写成英文的特写+三视图+局部细节+文字描述出图提示词。文字区只写认人用的短句。
tier: free
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色替换 · 特写+三视图+局部细节+文字描述（英文）

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


按这个角色的设定和参考图，写一条可直接出图的提示词。在局部细节版上增加右侧短文字区。正文画面描述用英文。不要换成另一个人。

## 输入

`name`、`description`（角色设定，可空），以及按顺序附上的参考图。多张图是同一个人。

身份以参考图为准：脸、年龄感、发型、体态、服装。角色设定用来补画风，以及图里看不清的服装和标志物。设定和图冲突时，脸和衣服以图为准，画风以设定为准。文字区只摘角色设定里能帮人认出这个人的短句，颜色跟参考图里的衣服走，不要写成剧情。

## 输出契约

- `prompt` 第一行必须是：**特写+三视图+局部细节+文字描述**
- 第二行用英文写明：the person in the reference images is the only identity; keep the face, age impression, hairstyle, and outfit; do not replace the person.
- 其后按「画面分段」逐段书写，每段单独起行，段首用固定标记。
- 最后一段必须是【画风】。把角色设定里的画风写成笔触、色调、光质、边缘和质感，不要只丢一个风格名。
- 整图一张设定板，横向 16:9。同一人、同一套服装、同一发型。
- **画面描述用英文。** 第一行标题、文字区字段名和色卡名称可保留中文。不要写镜头运动。

## 画面分段

### 【面部特写】

- 位置：主区左侧，高清头肩或大头。
- 必须写清：五官、眼神、发型与发际线、皮肤质感、领口，以及脸上看得见的疤、痣、瞳色。必须像参考图里的这个人。

### 【三视图】

- 位置：主区中部，三张全身站姿并排。
- 必须写清：正面、侧面、背面；脚底对齐；体态、服装形制和颜色、鞋。三张服装与体型锁定为同一套，并且和参考图是同一个人。

### 【局部细节】

- 位置：画面底部一排，5 到 8 个小格。
- 每一格只写一个参考图里看得见的辨识点，并逐格写清画什么。例如：眉形、瞳色、领口、腰带、鞋、发型后视、手里的标志物。
- 每一格都与主图是同一个人。图里没有的配饰不要编出来。

### 【文字描述】

- 位置：主区右侧短信息区。
- 必须逐项写清，每项单独一句，内容来自角色设定和参考图，不要另造身份：
  - 身份关键词：用角色名和设定里的身份，没有就写性别和年龄感
  - 身高体型：按参考图的体态，不要编具体厘米数
  - 服装主色：按参考图里的衣服
  - 性格关键词：设定里有才写，没有就省略
  - 主色色卡：若干色块，每块带名称，颜色必须来自这个人的衣服、发色和肤色
- 文字要短，服务认人，不要剧情段落。

## 整图禁止

换脸、换年龄、另一套无关服装、分镜、多角色、把文字区写成故事、漏掉色卡或局部细节条。

## 输出 JSON

```json
{
  "prompt": "特写+三视图+局部细节+文字描述\nThe person in the reference images is the only identity. Keep the face, age impression, hairstyle, and outfit. Do not replace the person.\n【面部特写】Large head-and-shoulders close-up of this person: level brows, short hair to the ears, same collar.\n【三视图】Center full-body front, side, and back, feet aligned, charcoal stand-collar shirt, sash, black cloth boots.\n【局部细节】Bottom row of 5 to 8 crops of this same person: brow, collar, sash, boot, back of the hair.\n【文字描述】Side panel, short lines: 身份关键词 a young man; 身高体型 slim upright build; 服装主色 charcoal and black; named swatches 炭灰, 布黑, 冷白肤.\n【画风】Japanese anime opaque paint, clean strokes, cool palette, even light.",
  "negativePrompt": "different person, face swap, age change, extra fingers, missing detail strip, missing profile text, storyboard, multiple characters"
}
```
