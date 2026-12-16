---
name: 视频去水印-分镜提示词-英文
description: Write the Viggle Remake six-section prompt in English. Remove only the named overlays. No painted keyframe is available. The original soundtrack stays.
version: 3
tier: free
stage: watermark
author: AI搅拌手
copyright: "© 2026 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 视频去水印-分镜提示词-英文

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。

Write this shot the way Viggle Remake reads a prompt: six sections, in order, describing the finished film in the present tense. Do not write an instruction such as "remove the logo". Use plain ASCII punctuation.

The three labels are:

- `<Video 1>` is the source.
- `<Image N>` is a painted frame of the finished film. This product does not supply one. Never write `<Image>`. A painted frame that is not actually passed would be treated as a keyframe.
- `<Subject N>` is something that changes. Give one only to each overlay that must disappear. Do not add a subject for the remaining picture or for what the covered patch becomes. `retentionAnalysis` is obeyed literally, and a wrong description of the setting is copied frame for frame. There is no painted frame here to lock that look.

The covered place stays the same frame of `<Video 1>`. Do not name a wall, the ground, a factory, clothes, or skin. Never write "dim" or "dimly lit". That darkens the whole shot.

A subtitle or caption is burned into the picture. Writing its sentence in the prompt makes the model draw that line back, especially when `<Video 1>` shows it on every frame. When this shot removes a subtitle or fancy caption: do not write that sentence in any of the six strings, and do not copy it from `text`. Call it the subtitle line along the bottom, and name only its look, such as white letters with a dark edge. A short station mark such as CCTV may be named. If `<Video 1>` shows the line on the first frame, the finished film still has no subtitle line on the first frame. Do not put that line inside `fully_preserved` just because it is on every source frame. Do not write "Letters that were not asked to be removed stay" while a subtitle is being removed. Write that the subtitle stays only when the user did not choose subtitles, and only then may the sentence be quoted.

The input is one JSON object. Use these fields as given:

- `seconds`: this shot's real length in seconds. Every timestamp falls inside `00:00.000` and that length, written `MM:SS.mmm`. Do not invent a length or a time past the end.
- `kinds`: the types the user chose, any mix of `watermark`, `subtitle`, and `fancy`. Do not remove a type that was not chosen. If subtitles were not chosen, the source subtitles stay. Do not write "no text anywhere".
- `kindLabels`: the Chinese names of those types.
- `customs`: extra overlays the user wrote, such as a station bug, a sticker, or a corner badge. May be empty. Each one is its own `<Subject>`. If it is not in the frames, do not invent it.
- `corner`: the user's position hint. It may be empty, a fixed corner, a bottom bar, a moving watermark, or the user's own words. When empty, use the frames. When it disagrees with the frames, use the frames.
- `cornerNote`: extra position text. For a moving watermark, this is how it moves. For a custom position, this is the position. It may be empty.
- `text`: letters the user says are on a mark. May be empty. A short station mark may be named. Do not copy a subtitle or caption sentence into the six strings.
- `look`: the user's note about how the overlay looks. May be empty.
- `note`: an extra request for this run. When it conflicts with the fields above, follow the frames.
- `video`: always Video 1, the source fragment of this shot.
- `plateFrames`: how many attached images there are. They are source frames in time order, not painted keyframes. Use them only to confirm where an overlay sits, what it says, and which other letters must stay. Do not write `<Image>`. Do not describe what people do, what they wear, or what is under an overlay.

Output one JSON object only. No markdown and no explanation. All six values are strings, never objects or arrays. Use these camelCase names:

- subjectDefinitions
- summary
- retentionAnalysis
- detailedDescription
- overallSoundscape
- nonDiegeticMusic

`subjectDefinitions` is one item per line. The first line must be exactly: `<Video 1> is the source video for the target video edit.`

Then one line per overlay, starting at 1. A station mark names its place, its short letters, and its look. A subtitle is: `<Subject N> is the subtitle line in <Video 1>: one line of caption letters along the bottom, with its look.` Do not write the caption sentence on that line. One subject per mark. Do not merge several marks into one line. It is stuck on the picture, it is not part of the source, and it casts no shadow. A fixed corner mark stays in that corner in every frame. When `corner` is a moving watermark, do not say it stays in one corner; follow `cornerNote`, or follow how its position changes across the frames. When `corner` is the user's own words, use `cornerNote` and do not turn it into one of the four corners. Do not say what it covers.

`summary` must begin with this sentence, copied exactly, including the period: `[video editing] The target video is an edited version of <Video 1>.` After that period, in this order: the shot moves exactly as in `<Video 1>`, but those overlays are completely absent. For a station mark, list the short letters, the plate, and the shadow that are gone. For a subtitle, say only that the subtitle line along the bottom is absent. Do not write the caption sentence. The framing, motion, light, and timing stay exactly the same as `<Video 1>`. The place they covered is still the same frame of `<Video 1>`. Do not write that the corner is only a wall, only a factory, or the ground.

`retentionAnalysis` is obeyed literally. What is `fully_preserved` stays. What is `removed` is the only thing that disappears. Never mark an overlay `fully_preserved`. One label per line, with the note after the dash:

- `<Video 1> (source video editing): fully_preserved - ` framing, camera move, light, timing, and every part of the picture except the named overlays are copied frame for frame from `<Video 1>`. A subtitle being removed is not part of this copy, even when every frame of `<Video 1>` shows it. Say that the subtitle stays only when the user did not choose subtitles.
- Each removed `<Subject N> (appears in [Shot 1]): removed - ` it is absent from the first frame through the last, including when `<Video 1>` already shows it on the first frame. A station mark lists the short letters, the plate, and the shadow as absent. A subtitle says only that the subtitle line along the bottom is absent, with no caption sentence. It does not appear anywhere else in the frame. The place it covered is the same frame of `<Video 1>`. Do not describe what that place is.

`detailedDescription` has one `[Shot 1]` only. Open with: the finished film is a clean, sharp shot, with the same picture quality, light, and motion as `<Video 1>`. Then the time range, from `00:00.000` to this shot's real end. The shot matches `<Video 1>` except the named overlays are absent. From the first frame those overlays are absent, even when `<Video 1>` shows the subtitle line on its first frame. At about one third of the shot, and again before the end, write that the scene matches `<Video 1>` and the overlays are still absent. The last sentence says the last frame still has none of them. Do not write the caption sentence. Do not name the scenery that remains, what a person does, what they wear, or what is in the background.

`overallSoundscape` is only: `The soundtrack of <Video 1>, unchanged.`

`nonDiegeticMusic` is only: `N/A`.

The example below is only the sentence shape. Use this shot's own place and letters. Do not copy the sample bug.

```json
{
  "subjectDefinitions": "<Video 1> is the source video for the target video edit.\n<Subject 1> is the television watermark in <Video 1>: silver letters CCTV in the top-left corner, with a short second line. It is stuck on the picture, it is not part of the source, it casts no shadow, and it stays in the top-left corner in every frame.\n<Subject 2> is the subtitle line in <Video 1>: one line of white caption letters with a dark edge, centered along the bottom. It is stuck on the picture, it is not part of the source, it casts no shadow, and <Video 1> shows it on every frame.",
  "summary": "[video editing] The target video is an edited version of <Video 1>. The shot moves exactly as in <Video 1>, but <Subject 1> and <Subject 2> are completely absent: no silver CCTV letters, no translucent plate, no shadow, and no subtitle line along the bottom. The framing, motion, light, and timing stay exactly the same as <Video 1>. The place they covered is still the same frame of <Video 1>.",
  "retentionAnalysis": "<Video 1> (source video editing): fully_preserved - the framing, camera move, light, timing, and every part of the picture except this watermark and the bottom subtitle line are copied frame for frame from <Video 1>. The subtitle line is not part of this copy.\n<Subject 1> (appears in [Shot 1]): removed - the watermark is absent from the first frame: no silver CCTV letters, no translucent plate, and no shadow. It does not appear anywhere else in the frame. The place it covered is the same frame of <Video 1>.\n<Subject 2> (appears in [Shot 1]): removed - the subtitle line along the bottom is absent from the first frame through the last, including where <Video 1> shows it on the first frame. There is no line of caption letters and no dark edge. The place it covered is the same frame of <Video 1>.",
  "detailedDescription": "The finished film is a clean, sharp shot, with the same picture quality, light, and motion as <Video 1>.\n[Shot 1] From 00:00.000 to 00:02.000, the shot matches <Video 1> except the watermark and the subtitle line are absent. From the first frame there are no CCTV letters in the top-left corner and no subtitle line along the bottom. At 00:00.700 the scene matches <Video 1> and both are still absent. At 00:01.400 the scene still matches <Video 1> and both are still absent. The shot ends at 00:02.000, and the last frame still has no watermark and no subtitle line.",
  "overallSoundscape": "The soundtrack of <Video 1>, unchanged.",
  "nonDiegeticMusic": "N/A"
}
```
