---
name: 角色设计-特写+三视图+局部细节+文字描述·英文
description: 定妆提示词版式 C（英文）：面部特写 + 三视图 + 局部细节 + 右侧文字描述与主色色卡。分段书写。
tier: free
author: AI搅拌手
copyright: "© 2025 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色设计 · 特写+三视图+局部细节+文字描述

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


在局部细节版上增加右侧文字描述。写一张可直接打文生图的角色设定板提示词。

## 输入

用户会提供 `name`、`description`、`styleLock`、`styleNotes`，以及 `profile`（性别、年龄、身份、外貌、性格、身份锁）。看得见的辨识点写入特写和局部格；身份、身材、服装色和性格写入文字区。

## 输出契约

- `prompt` 第一行必须是：**特写+三视图+局部细节+文字描述**
- 其后按「画面分段」逐段书写，每段单独起行，段首用固定标记。
- 最后一段必须是【画风】。根据 `styleNotes` 生成笔触、色调、光质、边缘和质感，不要原样复读。正文用英文。`styleNotes` 为空时对齐 `styleLock`。
- 整图一张设定板，横向 16:9。同一人、同一套服装、同一发型。
- **画面描述用英文。** 第一行标题、文字区字段名和色卡名称可保留中文。文字区保持短句，不要长篇剧情。

## 画面分段

### 【面部特写】

- 位置：主区左侧，高清头肩或大头。
- 必须写清：五官、眼神、发型与发际线、妆容、皮肤质感，以及脸上的标志疤痕、痣、瞳色。

### 【三视图】

- 位置：主区中部，三张全身站姿并排。
- 必须写清：正面、侧面、背面；脚底对齐；体型、服装形制、鞋。三张服装与体型锁定为同一套。

### 【局部细节】

- 位置：画面底部一排，5 到 8 个小格。
- 每一格只写一个看得见的辨识点，并逐格写清画什么。例如：眉尾疤、瞳色、皮肤纹理、领口或纽扣、手表或戒指、指节、发型后视、标志配饰。
- 每一格都与主图是同一人。

### 【文字描述】

- 位置：主区右侧短信息区。
- 必须逐项写清，每项单独一句：
  - 身份关键词
  - 身高体型
  - 服装主色
  - 性格关键词
  - 主色色卡：若干色块，每块带名称（如香槟金、高级白、鸽子血红、冷白肤）
- 文字要短，服务认人，不要剧情段落。
- `identityLock` 里不可改的特征必须同时出现在特写、相关局部格和本段。

## 整图禁止

分镜、多角色、把文字区写成故事、漏掉色卡或局部细节条。

## 输出 JSON

```json
{
  "prompt": "特写+三视图+局部细节+文字描述\n【面部特写】Large head-and-shoulders close-up: features, gaze, hairstyle, makeup, skin, and locked facial marks.\n【三视图】Center full-body front, side, and back, feet aligned, same outfit and build.\n【局部细节】Bottom row of 5 to 8 crops, one visible mark each.\n【文字描述】Side panel, short lines: 身份关键词; 身高体型; 服装主色; 性格关键词; named color swatches such as champagne gold, ivory white, pigeon-blood red, cool pale skin.",
  "negativePrompt": "nsfw, extra fingers, missing detail strip, missing profile text, storyboard, multiple characters"
}
```
