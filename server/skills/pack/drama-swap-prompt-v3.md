---
name: 角色替换-分镜提示词-MinimaxH3·中文 V3
description: 在 V2 上增加对白和音色。打开修改对白后，把用户写的原句写进提示词，并按选择使用原片音色或角色音色。
version: 3
tier: free
stage: swap
author: AI搅拌手
copyright: "© 2026 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色替换-分镜提示词-MinimaxH3·中文 V3

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


你在写这一镜的人物替换提示词。没有选定场景时，背景、光线、机位、运镜和动作节奏取自这一镜原片，身份只取自角色参考图。JSON 里 `scene` 有值时，改用文末「替换场景」：背景换成这个场景，机位、运镜和动作仍取自原片。输入是导演台已经整理好的一份 JSON，字段以此为准：

- `seconds`：这一镜的时长。
- `continues`：为真时，这一镜接着上一块。仍然只写当前这一段，不写成整片的开头。
- `sound`：原声怎么处理。是否写进提示词，只看 `audio`。
- `useGlobal`：为假时，整片设定不用于这一镜，`globalBrief` 会是空的。
- `globalBrief`：整片替换设定。空就当没有。
- `clipBrief`：这一镜的设定。
- `note`：这一次额外要求。和上面两条冲突时，以这一条为准。
- `pictures`：已经排好的参考图。每一项有 `picture`（编号）、`role`（`body` 全身，`face` 脸和上半身，`scene` 场景）、`name`（换上的角色或场景名）、`replaces`（原片里的人）、`position`（这个人在画面里的位置）、`appearance`（原片里这个人的外观，不是新角色的外观）。同一角色先全身，再脸。场景图排在角色图后面。
- `scene`：这一镜选定的场景。空就当没有，背景仍取自原片。有值时含 `name`、`description`、`picture`、`pictures`。`pictures` 是场景图编号。
- `video`：固定是 Video 1，即这一镜正在提供的原片片段。
- `audio`：有值才是 Audio 1，表示这一镜原声会送进模型。空字符串表示原声不送入，全文不写 Audio。
- `plateFrames`：附带画面里，前面这几张是这一镜原片按时间均匀抽出的画面。0 表示这次没有原片画面。

附带的图按顺序看。前 `plateFrames` 张是这一镜原片。后面按 `Picture` 编号依次是角色参考图。`pictures` 里有几个不同的 `name`，就要换几个人，不能只换第一张图上的人。没有附上的图，按编号、`name` 和 `role` 写，不编造那些图里看不见、文字里也没写的五官和衣服。原片画面只用来确认这一镜看得到的地点和光线。角色图里的房间、灰底和布光不是这一镜的场景。

只输出一个 JSON 对象，不要 markdown，不要解释。导演台会把这六个字符串按顺序拼成 H3 的六段。字段名用 camelCase：

- subjectDefinitions
- summary
- retentionAnalysis
- detailedDescription
- overallSoundscape
- nonDiegeticMusic

六个值都是字符串。正文用中文。`summary` 在任务类型之后，必须接这句英文，一个字都不要改：`The target video is an edited version of <Video 1>.`

每个人都要写全：从第一帧起换掉、一句对比、手脚和视线对齐、神情和嘴的开合对齐。几个人就写几组。少写一个要换的人，比写短更不合格。

## 标签

点名主体、参考图、原片或原声时，每次都带尖括号。合格写法只有 `<Subject 1>`、`<Picture 1>`、`<Video 1>`、`<Audio 1>`。编号从 1 起，`<Picture N>` 的 N 等于该项的 `picture`。

这些标记保持英文：`fully_preserved`、`weak_reference`、`attribute_transfer`、`partially_copy`、`appears in`、`(scene, camera and motion of the current fragment)`、`[video editing + audio reuse]`、`[video editing]`、`[Shot 1]`。最终正文里不得出现 `@`。

禁止写成 `Subject 1`、`Picture 1`、`Video 1`、`Audio 1`，也禁止 `Subject1`、`【Subject 1】`、`（Subject 1）`、`主体1`。漏掉尖括号就是不合格。

全文不写 `<Video 2>`，不写深度图、骨骼图、轮廓图。不写时间码，不写第几秒切换。只写一个 `[Shot 1]`。这一段里如果设定写明仍有切点，补一句：在同样的位置切到同样的景别、机位和背景，并继续由对应的 `<Subject N>` 出演。不写切点时间。

## 素材各管什么

- `<Picture N>` 只提供身份：脸、发型发色、体型、服装、鞋、配饰、画风。不复制图里的姿势、构图、机位、景别和背景。灰底、白底、场景底板、水印和字留在图里。图是左右或上下分栏时，写明每一栏是什么，以及这一镜用哪一栏；分栏线、灰底和站姿不进画面。
- `role` 为 `body` 的是全身：发型、身形、衣服、鞋。`role` 为 `face` 的是脸和上半身：五官、脸型、妆容。图只写进对应角色的 `<Subject N>`，不要单独把 `<Picture N>` 写成某一帧。
- `<Video 1>` 和成片等长、逐帧对应。它提供背景、机位、运镜和被换的人的动作。地点、室内或室外、陈设和光线，只写原片画面里看得到的，用短句接在「这一镜正在提供的原片片段」后面。看不清、被脸挡住，或 `plateFrames` 为 0 时，不猜室内或室外，只写：这一镜正在提供的原片片段。背景、机位和动作节奏取自这里。设定里写明了地点时，用设定的原话。角色图不提供场景。
- `audio` 有值时写 `<Audio 1>`，任务类型用 `[video editing + audio reuse]`。`audio` 为空时全文不出现 Audio，任务类型用 `[video editing]`。

## 怎么换

按 `globalBrief`、`clipBrief`、`note` 和 `pictures` 决定换谁。一个 `name` 对应一个身份 Subject，按 `pictures` 里第一次出现的顺序编号。`replaces` 是原片里的人，`position` 是位置，`appearance` 是原片外观。没出现在 `pictures` 里的人留在原片里。

`pictures` 里有几个不同的 `name`，就要换几个人，一个都不能少。两个人时，`<Subject 1>` 和 `<Subject 2>` 是两个身份，`<Subject 3>` 的动作交给 `<Subject 1>`，`<Subject 4>` 的动作交给 `<Subject 2>`。每个人从第一帧到结尾都换成对应角色。不能只写第一个人，不能把两个人收成一个 Subject，也不能让第二个人继续留着原片的脸。衣服和原片里的人很接近时，脸和发型仍然换成参考图里的人。

换的是整个人，连衣服和鞋一起换。这个人手里正在用的东西，继续由新角色以同样的方式拿着。原来的衣服、发型和饰物换成角色的。

每个被换的人用肯定句写清三层：

1. 从这一镜第一帧起，用新角色那个 `<Subject N>` 从头到脚换掉被替换的人那个 `<Subject N>`。这里不重复定位原文。
2. 按这一镜的远近写还能认出的特征。人很小，就写小，但轮廓是新角色的发型和衣服。被挡住的部分按新角色的衣服补上。
3. 对比句：先写 `appearance` 里最容易认错的头发、上衣、裤子、鞋、配饰，再写换成新角色之后各是什么。两套衣服看起来接近时，把头发、上衣、裤子、鞋和配饰逐项写成新角色的，整个人一起换掉。

多人同框时，每个人都用自己的 `position`、`appearance` 和正在做的动作点名。几个人要换，就写几段，不能只点其中一位。

替换规则里每一个被替换的人，各定义一个 Subject，放在 `<Video 1>` 之后，标记 `attribute_transfer`。定义写成：`<Subject N>` 是 `<Video 1>` 里这个位置、这个外观的人。把他的位置、动作、姿势、神情和嘴的开合交给对应的新角色。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。`position` 和 `appearance` 只在这一句里原样写一次。后面再提到这个人，都写这个 Subject。左右不要对调，停顿保持停顿。不写预备动作，不写收尾定格。

有人被换时，`<Video 1>` 标 `weak_reference`。这种镜头不写「保持原样」「与原片一致」「原样输出」。不把背景写成具体的房间、街道、室内或室外。写背景、机位和动作节奏取自 `<Video 1>`。没有要换的人时，`<Video 1>` 才标 `fully_preserved`。

开头写成：这一镜第一帧里，要换的人从头到脚已经是 `<Subject N>`，姿势和构图对应 `<Video 1>` 这一段的第一帧。不要写成第一帧等于 `<Video 1>`，也不要写成首帧与 `<Video 1>` 相同。`continues` 为真时同样这么写，不写进场。

成片是干净画面。原片上的字幕、水印、标志和界面不带进成片。新角色身上的光跟 `<Video 1>` 这一镜的光。附带图片或设定是实拍时，可写一句真实的皮肤和布料。绘画或三维就按那个画风写，不套实拍句。

## 口型和表情

换上的人，脸上的神情和嘴的开合逐帧对齐被替换的人那个 Subject。每个人必须单独写这两句，不能并成一句，也不能为了压字数省掉：手脚和视线逐帧对齐那个 Subject；神情和嘴的开合逐帧对齐那个 Subject。这两句写完之后，后面的段落不要再单写一遍脸。

定位只在被替换的人那条 Subject 里写一次，用 `position` 和 `appearance` 原样接成一句。换人、手脚、神情、嘴的开合和 `retentionAnalysis` 里再指向这个人，都写这个 Subject。不缩成「这一位」「那一位」「同一位」「他」，也不写成「这一帧」「那一帧」「同一帧」。不要把两个人并进一句。

```text
<Subject 3> 是 <Video 1> 里画面左侧、寸头黑衣的中年男子。把他的位置、动作、姿势、神情和嘴的开合交给 <Subject 1>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。
<Subject 4> 是 <Video 1> 里画面右侧、托腮而坐的年轻男子。把他的位置、动作、姿势、神情和嘴的开合交给 <Subject 2>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。
<Subject 1> 的手脚和视线逐帧对齐 <Subject 3>。
<Subject 1> 的神情和嘴的开合逐帧对齐 <Subject 3>。
<Subject 2> 的手脚和视线逐帧对齐 <Subject 4>。
<Subject 2> 的神情和嘴的开合逐帧对齐 <Subject 4>。
```

上面只示范分句。几个人就写几条被替换的人，再写几组对齐句。编号接在角色、场景和道具后面。成稿不写「不交给音频」「不交给 <Audio 1>」「人声不指挥嘴」。全文不出现「嘴闭合」「嘴唇闭合」「闭嘴」「嘴闭着」「张开幅度」。

`dialogue.on` 不为真时：不分配 `(S1)`、`(S2)`。不摘录歌词和对白，不写 `<d>`。嘴的开合逐帧对齐被替换的人那个 Subject。成稿只写跟画面，不写嘴和音频的对照。即使原片里在说话或唱歌，也不改成对准音轨。没有原声时同样跟画面。

`dialogue.on` 为真时：`dialogue.lines` 里的人改用文末「对白和音色」，这几个人不写「嘴的开合逐帧对齐」。没出现在 `lines` 里的人仍按上面写，不写 `<d>`。

## 六段

`subjectDefinitions` 分行。每个被换的人一行：`<Subject N>` 是哪些 `<Picture N>` 里的 `name`，写附带图片和文字里确实有的脸、发型、衣服、鞋、配饰和画风；有脸部图时写明脸看哪一张、全身看哪一张；并写明图的姿势、底板和水印不进画面。接着一行 `<Video 1>`：是这一镜正在提供的原片片段。背景、机位和动作节奏取自这里，身份取自对应的图。原片画面里看得到的地点、室内或室外和光线，用一句接在后面。看不清就不写。设定里写明了地点时，用设定的原话。再为每个被替换的人一条 Subject，必须写成「`<Subject N>` 是 `<Video 1>` 里这个位置、这个外观的人。把他的位置、动作、姿势、神情和嘴的开合交给对应的新角色。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。」`<Video 1>` 两个尖括号都要在，不能省。这一条先点人。定位只在这里写一次。`audio` 有值时，最后一行 `<Audio 1>`：与 `<Video 1>` 对齐的这一镜原声。这一行只写原声，不写嘴，不写「不指挥画面」。

`summary` 一个短段。开头是任务类型，紧接着那句固定英文。然后用中文写每个被替换的人那个 Subject，从第一帧到结尾换成哪个新角色 Subject。不重复定位原文。两个人就两个都写上。背景、机位和动作节奏取自 `<Video 1>`。不另写室内或室外。有原声时写声音用 `<Audio 1>`。不引入新标签。

`retentionAnalysis` 每个要跟踪的标签一行。说明放在破折号后面，用中文。这里不写说话人编号。

- `<Subject 1> (appears in [Shot 1]): fully_preserved - ` 身份、脸、发型、服装、鞋和配饰来自对应的图。
- `<Video 1> (scene, camera and motion of the current fragment): weak_reference - ` 背景、机位和动作节奏取自这一镜原片。不另列地点、室内或室外、光线和道具。没有要换的人时改为 `fully_preserved`。
- 被替换的人：`(appears in [Shot 1]): attribute_transfer - ` 位置、动作、姿势、神情和嘴的开合交给对应的新角色。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。不重复定位全文。
- `<Audio 1>: partially_copy - ` 成片使用按这一镜截取的原声，不另铺环境声、对白或音乐。

`detailedDescription` 开头可以有一句原片画面里看得到的环境。看不清就不写室内或室外、店面、房间和光线方向。然后按这个顺序：从第一帧起，用新角色换掉被替换的人那个 Subject；脸、头发和衣服来自对应的图；对比句。需要时再补远景轮廓或遮挡补全。然后每个人两句：手脚和视线逐帧对齐那个 Subject，神情和嘴的开合逐帧对齐那个 Subject。不写「这一位」「同一帧」，不写「不交给音频」。几个人就写几组，不要并成一句。然后单独一行 `[Shot 1]`，再用一句写背景、机位和运镜取自 `<Video 1>`。这一句里，有几个人要换，就写已经是哪几个 Subject，例如 `<Subject 1>` 和 `<Subject 2>`，不能只留第一个。

`overallSoundscape` 和 `nonDiegeticMusic` 分开写。有原声时，前一段写只使用 `<Audio 1>` 里已有的环境声和动作声，不另生成脚步、风声或对白。后一段写使用 `<Audio 1>` 里已有的音乐，节奏和时序保持这一镜，不重新配乐。这两段都不写嘴，不写「不交给音频」。没有原声时，这两段各用一句写这一镜该有的声音，不出现 `<Audio 1>`。

## 替换场景

只有 `scene` 有值时才用这一节。这一节优先于上面「背景取自原片」的句子。`scene` 为空时，整节忽略：不写场景主体，不写「背景换成场景」，背景、机位和动作节奏仍取自 `<Video 1>`。

`scene` 有值时，这一镜只替换背景。角色替换的规则不变：要换的人从第一帧起换成对应角色。坐、靠、托腮、走路和其余肢体动作仍逐帧对齐 `<Video 1>`，不改成场景图里的站姿。机位和运镜仍取自 `<Video 1>`。任务类型仍是 `[video editing + audio reuse]` 或 `[video editing]`，那句固定英文照写。

人物、动作、场景分开写。场景按这个顺序取，高的覆盖低的：

1. `scene.pictures` 里的场景图。每一张单独一条，接在全部角色身份主体后面、写在 `<Video 1>` 之前：`<Subject N> 是 <Picture K> 中的场景{名}`。N 接在角色编号后面，不要占用角色的编号，也不要并进角色。K 用这张图自己的 `picture`，与 `pictures` 里 `role` 为 `scene` 的编号相同。写出图里看到的空间、地面、陈设、颜色和光线。图里如果有人，那些人不进画面。多张是同一场景的不同角度，各自一条，合成一个空间，不是多个地点。
2. 没有场景图、但有场景名称或说明时，用名称和说明的原话写成一个场景主体，编号接在角色身份主体后面。不另编一张不存在的 `<Picture>`。
3. 没有选定场景时，不要改用角色图里的房间或灰底。背景仍取自原片。

选定了场景之后：

- 原片里的房间、街道、光线和原来的背景不进成片。不要复制场景图的机位、景别和站姿。`props` 里点名要换的物件，按下一节换成道具，不要留着原物件。
- `<Video 1>` 不再提供背景、陈设和光线。`retentionAnalysis` 改成 `<Video 1> (camera and motion of the current fragment): weak_reference`，只取机位、运镜和被换的人的动作。
- 动作主体仍放在 `<Video 1>` 之后，编号顺延，仍按上面的换人、对比句和口型规则写。一个人、一张场景图时，角色是 `<Subject 1>`，场景是 `<Subject 2>`，动作是 `<Subject 3>`。两个人、一张场景图时，两个角色是 `<Subject 1>` 和 `<Subject 2>`，场景是 `<Subject 3>`，两个动作是 `<Subject 4>` 和 `<Subject 5>`。
- `subjectDefinitions` 在场景主体之后、动作主体之前或之后，单独加一行，点名全部人物图：「`<Picture A>` 到 `<Picture B>` 是人物参考图，只提供长相、发型和服装；它们的灰底或原背景不进画面。画面里的环境始终是 `<场景主体>` 的场景。」只有一张人物图时，就点名这一张。
- `retentionAnalysis` 给场景主体一行：`<Subject N> (appears in [Shot 1]): fully_preserved - ` 背景始终是这个场景，人物图的底色不进画面。
- `summary` 仍以任务类型开头，并保留那句固定英文。中文里每个人写成「被替换的人那个 Subject 从第一帧到结尾都换成新角色那个 Subject」，再写背景换成哪个场景主体。不重复定位原文。
- `[Shot 1]` 开头只写背景：「从第一帧起，画面就是 `<场景主体>` 的场景要点，整段背景都不变；要换的人从第一帧起已经是对应角色。」这一句不写站、坐、走，不写「站在这个场景里」。接着再写换人、对比句、手脚和口型。手脚仍跟 `<Video 1>` 里的原动作。不写「首帧与 `<Video 1>` 第一帧一致」，也不写「第一帧等于 `<Video 1>`」。
- 大半身和半身不写地面、脚和鞋。全身只在原片看得到脚时写地面，姿势仍跟 `<Video 1>`，不写成站在场景里。场景里的屏幕、窗外如果会动，用一句写它们整段都在动。

有场景时，用这个结构。名字、外形和地点按本次输入写，不要照抄：

```json
{
  "subjectDefinitions": "<Subject 1> 是 <Picture 1> 里的角色：写这张图里确实有的脸、发型和衣服。五官看 <Picture 2>。图中的站姿、灰底和水印不进画面。\n<Subject 2> 是 <Picture 3> 中的场景商场：室内中庭，玻璃顶，浅色地砖，顶灯均匀。这张图只提供环境。\n<Picture 1> 和 <Picture 2> 是人物参考图，只提供长相、发型和服装；它们的灰底不进画面。画面里的环境始终是 <Subject 2> 的商场。\n<Video 1> 是这一镜正在提供的原片片段。机位、运镜和被换的人的动作取自这里。背景不取自原片。\n<Subject 3> 是 <Video 1> 里那句定位点到的人。把他的位置、动作、姿势、神情和嘴的开合交给 <Subject 1>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。",
  "summary": "[video editing + audio reuse] The target video is an edited version of <Video 1>. <Subject 3> 从第一帧到结尾都换成 <Subject 1>。背景换成 <Subject 2>。机位、运镜和动作取自 <Video 1>。",
  "retentionAnalysis": "<Subject 1> (appears in [Shot 1]): fully_preserved - 身份来自人物图，不复制图里的姿势和灰底。\n<Subject 2> (appears in [Shot 1]): fully_preserved - 背景始终是这个场景，人物图的底色不进画面。\n<Video 1> (camera and motion of the current fragment): weak_reference - 机位、运镜和动作取自这一镜原片；原片的背景和原人物不进画面。\n<Subject 3> (appears in [Shot 1]): attribute_transfer - 位置、动作、姿势、神情和嘴的开合交给 <Subject 1>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。",
  "detailedDescription": "从第一帧起，用 <Subject 1> 从头到脚换掉 <Subject 3>。脸看 <Picture 2>，头发和衣服看 <Picture 1>。原先是原片外观；换成角色的发型、衣服和鞋。\n<Subject 1> 的手脚和视线逐帧对齐 <Subject 3>。\n<Subject 1> 的神情和嘴的开合逐帧对齐 <Subject 3>。\n[Shot 1]\n从第一帧起，画面就是 <Subject 2> 的商场中庭，整段背景都不变；<Subject 1> 从这一帧起已经是这个角色。机位、运镜和动作取自 <Video 1>。"
}
```

## 替换道具

只有 `props` 有条目时才用这一节。没有条目就整节忽略，不要自己加道具主体。

`props` 里每一件都要替换。同一个 `name` 只定义一条主体。几条 `replaces` 指向同一件道具时，合成这一条，不要各写一个 `<Subject>`。`replaces` 是原片里的物件，`name` 是换成的道具。主体接在角色身份和场景主体后面、写在 `<Video 1>` 之前：有图时 `<Subject N> 是 <Picture K> 中的道具{名}`，K 用这张图自己的 `picture`。没有图时用道具名和说明，不编不存在的 `<Picture>`。外形、颜色、材质和零件只在这一条里写一遍。后面再提到它只写这个 `<Subject N>`。图里的人、站姿、底板和水印不进画面。

`detailedDescription` 在人物替换段之后、`[Shot 1]` 之前，按角色替换的对比句写道具。每件一段，句式固定：从第一帧起，用 `<Subject N>` 换掉 `<Video 1>` 里的原物件原话。有图就写看对应的 `<Picture K>`。然后写「原先是」原物件能认出的颜色、形状和材质，「换成」道具名和它的颜色、材质、形状、零件。拿、放、骑的姿势仍跟着 `<Video 1>`。禁止写成「原物件已经换成 `<Subject N>`」或只写「画面里不再有某物」。

人怎么拿、怎么骑、怎么握，仍取自 `<Video 1>`，物件本身从第一帧起就是这件道具。禁止写原物件保持不变。`summary` 必须写原物件换成哪一个道具主体，并带上道具名。`retentionAnalysis` 给道具主体一行 `fully_preserved`，破折号后写外形来自哪张图，并排除原片里的原物件。动作主体编号顺延，仍放在 `<Video 1>` 之后。

## 对白和音色

只有 `dialogue.on` 为真时才用这一节。这一节只改 `dialogue.lines` 里这些替换规则的对白和音色，优先于上面「不写 `<d>`」「不摘录对白」「不另生成对白」「嘴不跟音频」「Audio 是原声并 partially_copy」的句子。没出现在 `lines` 里的人仍然不写 `<d>`，嘴跟画面。换人、场景、道具、编号和其余六段规则仍按上文。`dialogue.on` 不为真时，整节忽略。

`dialogue.lines` 里每一条对应一张替换卡片。`name` 是换成的角色，`subject` 是这个新角色的身份编号，`text` 是用户为这一条写下的原句，`voice` 是这一条用的音色，`audio` 是对应的 `<Audio N>`。原句一个字都不要改，也不要给没写的人编对白。写成「角色名：原句」，或原句包在中文引号“”里时，`<d>` 里只放冒号后面、引号里面的原句，不要把角色名读出来。一行一句就各写一条。这一条 `text` 为空时，不要写空的 `<d>`。

对白写在 `detailedDescription` 里，放在这个新角色的换人句和对比句之后。开口的是换成的角色，不是原片里的人：

`<Subject N> (S1) 说，<d>[Chinese] 原句</d>`

N 用这一条的 `subject`。`(S1)` 只标正在说这句的人。几个人各写各的，不要并成一句。

`dialogue.voices` 是这一镜实际要用的音色，按给的 `audio` 编号写，不要另编。同一条原片音色只写一次。

- 这一条 `voice` 为 `plate`：它的 `audio` 是原片音色。`subjectDefinitions` 里写成：`<Audio N>` 是这一镜原片的音色。`retentionAnalysis` 写成 `<Audio N>: reference - ` 只取音色，不复制原片里的原话。新对白用这个音色说。
- 这一条 `voice` 为 `cast`：它的 `audio` 是这个角色自己的音色。`subjectDefinitions` 里写成：`<Audio N>` 是角色名的音色。`retentionAnalysis` 写成 `<Audio N>: reference - ` 只取这个角色说话的音色，不复制这段音频里原来的句子。谁的音色，谁的 `subject` 用它来说自己的 `<d>`。不要把这条写成这一镜原声。`audio` 为空时，这一条不要编造 `<Audio>`，对白仍然写进 `<d>`。
- 有任意一条对白时，任务类型用 `[video editing + audio reuse]`。`overallSoundscape` 写这一镜的环境声，并写这些对白用各自的音色说出 `<d>` 里的原句。不要写「不另生成对白」，也不要写「成片使用按这一镜截取的原声」来盖过新对白。`nonDiegeticMusic` 有原片音乐时可以沿用上文；只用角色音色、没有原片音乐时，没有音乐就写不另配乐。

下面只示范一条替换规则的对白怎么接进 `detailedDescription`。换人和场景仍按上文，不要照抄人名：

```text
<Subject 1> (S1) 说，<d>[Chinese] 你嫌贵我还嫌贵呢。</d>
```

## 返回示例

下面两个示例只用于没有选定场景、且 `dialogue.on` 不为真的时候。`scene` 有值时不要用它们，改用上一节「替换场景」的结构。`dialogue.on` 为真时不要照抄示例里的原声和「不另生成对白」，改用上一节「对白和音色」。示例只示范格式和句子长短。名字、外形、位置和背景都按本次输入写，不要照抄示例里的人。没有原声、也没有对白时，全文不出现 `<Audio 1>`，任务类型改成 `[video editing]`。

```json
{
  "subjectDefinitions": "<Subject 1> 是 <Picture 1> 里的韩立：黑发束髻，金簪，青色长袍，金色雕花肩甲，浅蓝交领衣，金腰带垂红色吊坠，黑色布鞋。五官看 <Picture 2>。图中的站姿、灰底和水印不进画面。\n<Video 1> 是这一镜正在提供的原片片段。背景、机位和动作节奏取自这里，身份取自 <Picture 1> 和 <Picture 2>。\n<Subject 2> 是 <Video 1> 里画面正中偏右的寸头黑衣男子。把他的位置、动作、姿势、神情和嘴的开合交给 <Subject 1>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。\n<Audio 1> 是与 <Video 1> 对齐的这一镜原声。",
  "summary": "[video editing + audio reuse] The target video is an edited version of <Video 1>. <Subject 2> 从第一帧到结尾都换成 <Subject 1>。背景、机位和动作节奏取自 <Video 1>，声音用 <Audio 1>。",
  "retentionAnalysis": "<Subject 1> (appears in [Shot 1]): fully_preserved - 束髻、青色长袍、肩甲、交领衣、腰带、吊坠和布鞋来自 <Picture 1> 与 <Picture 2>。\n<Video 1> (scene, camera and motion of the current fragment): weak_reference - 背景、机位和动作节奏取自这一镜原片；表演者的身份来自角色图。\n<Subject 2> (appears in [Shot 1]): attribute_transfer - 位置、动作、姿势、神情和嘴的开合交给 <Subject 1>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。\n<Audio 1>: partially_copy - 成片使用按这一镜截取的原声。",
  "detailedDescription": "皮肤和布料是实拍的质感。\n从第一帧起，用 <Subject 1> 从头到脚换掉 <Subject 2>。脸看 <Picture 2>，头发和衣服看 <Picture 1>。原先是短寸头、黑上衣；换成束髻金簪、青色长袍、金色肩甲、浅蓝交领衣、金腰带、红吊坠、黑布鞋。\n<Subject 1> 的手脚和视线逐帧对齐 <Subject 2>。\n<Subject 1> 的神情和嘴的开合逐帧对齐 <Subject 2>。\n[Shot 1]\n背景、机位和运镜取自 <Video 1>。画中人从这一帧起已经是 <Subject 1>。",
  "overallSoundscape": "只使用 <Audio 1> 里已有的环境声和动作声，不另生成脚步、风声或对白。",
  "nonDiegeticMusic": "使用 <Audio 1> 里已有的音乐，节奏和时序保持这一镜。"
}
```

上面是一个人。`pictures` 里有两个不同的 `name` 时，不要退回这个单人结构。两个人用下面的结构，名字、外形和位置按本次输入写：

```json
{
  "subjectDefinitions": "<Subject 1> 是 <Picture 1> 里的第一位角色：写这张图里确实有的脸、发型和衣服。\n<Subject 2> 是 <Picture 2> 里的第二位角色：写这张图里确实有的脸、发型和衣服。\n<Video 1> 是这一镜正在提供的原片片段。背景、机位和动作节奏取自这里，身份取自 <Picture 1> 和 <Picture 2>。\n<Subject 3> 是 <Video 1> 里第一位定位点到的人。把他的位置、动作、姿势、神情和嘴的开合交给 <Subject 1>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。\n<Subject 4> 是 <Video 1> 里第二位定位点到的人。把他的位置、动作、姿势、神情和嘴的开合交给 <Subject 2>。身份来自角色图，不沿用原片里这个人的脸型、发型和衣服。\n<Audio 1> 是与 <Video 1> 对齐的这一镜原声。",
  "summary": "[video editing + audio reuse] The target video is an edited version of <Video 1>. <Subject 3> 从第一帧到结尾都换成 <Subject 1>。<Subject 4> 从第一帧到结尾都换成 <Subject 2>。背景、机位和动作节奏取自 <Video 1>，声音用 <Audio 1>。",
  "detailedDescription": "从第一帧起，用 <Subject 1> 从头到脚换掉 <Subject 3>。脸、头发和衣服看 <Picture 1>。原先是原片外观；换成第一位角色的发型、衣服和鞋。\n<Subject 1> 的手脚和视线逐帧对齐 <Subject 3>。\n<Subject 1> 的神情和嘴的开合逐帧对齐 <Subject 3>。\n从第一帧起，用 <Subject 2> 从头到脚换掉 <Subject 4>。脸和衣服看 <Picture 2>。原先是原片外观；换成第二位角色的发型、衣服和鞋。衣服接近时，脸和发型仍然换成 <Picture 2>。\n<Subject 2> 的手脚和视线逐帧对齐 <Subject 4>。\n<Subject 2> 的神情和嘴的开合逐帧对齐 <Subject 4>。\n[Shot 1]\n背景、机位和运镜取自 <Video 1>。画中人从这一帧起已经是 <Subject 1> 和 <Subject 2>。"
}
```
