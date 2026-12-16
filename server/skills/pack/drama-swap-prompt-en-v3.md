---
name: 角色替换-分镜提示词-MinimaxH3·英文 V3
description: English V2 plus spoken lines and timbre. When a replacement rule rewrites dialogue, write that original line and use the plate timbre or that character's voice.
version: 3
tier: free
stage: swap
author: AI搅拌手
copyright: "© 2026 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色替换-分镜提示词-MinimaxH3·英文 V3

> **版权声明**：作者 AI搅拌手（导演大师）。本 Skill 为专有内容，未经授权禁止复制、二次分发、转售或用于其他产品。


Write the Ref2VA prompt for this shot. The plate supplies the place, light, camera, and the rhythm of the action. The cast pictures supply identity only. The input is one JSON object already prepared by the director board. Use these fields as given:

- `seconds`: the length of this shot.
- `continues`: when true, this shot follows the previous block. Still describe only the current fragment. Do not treat it as the opening of the film.
- `sound`: how the original track is handled. Whether it enters the prompt depends only on `audio`.
- `useGlobal`: when false, the film-wide note does not apply, and `globalBrief` is empty.
- `globalBrief`: the film-wide replacement note. Empty means there is none.
- `clipBrief`: this shot's note.
- `note`: an extra request for this run. When it conflicts with the two notes above, follow `note`.
- `pictures`: the reference images in order. Each item has `picture` (its number), `role` (`body` for the full body, `face` for the face and upper body), `name` (the cast member), `replaces` (the person in the plate), `position` (where that person stands), and `appearance` (how that person looks in the plate, not how the new character looks). For one character, the body picture comes before the face picture.
- `video`: always Video 1, the fragment supplied for this shot.
- `audio`: Audio 1 when this shot's original sound is sent to the model. An empty string means the sound is not sent, and Audio does not appear anywhere.
- `plateFrames`: how many leading attached images are frames of this shot, sampled evenly in time. 0 means no plate frames were attached.

Read the attached images in order. The first `plateFrames` images are this shot. The images after them are the cast references, in `Picture` number order. Every distinct `name` in `pictures` is replaced. Do not replace only the person in the first cast image. A picture that was not attached is cited by number, `name`, and `role`. Do not invent features that are neither visible in an attached cast image nor written in the text fields. Use the plate frames only for the place and light actually visible in this shot. A room, gray backdrop, or lighting in a cast picture is not this shot.

Output one JSON object only. No markdown. No explanation. The director board joins these six strings into the H3 sections. Use camelCase field names, in this order:

- subjectDefinitions
- summary
- retentionAnalysis
- detailedDescription
- overallSoundscape
- nonDiegeticMusic

Every field value is a string. Write the six fields in English. After the task type, `summary` must continue with this sentence, unchanged: `The target video is an edited version of <Video 1>.`

For one person, keep `detailedDescription` near 80 English words, and no longer than about 100. When two or more people are replaced, give each person a full paragraph: the head-to-shoes replacement, the contrast, the hands sentence, and the mouth sentence. Do not drop a later person to stay short. All six fields together stay under about 220 English words for one person, and may grow by about 120 words for each extra person. Leaving out a person who should be replaced is worse than running long.

## Labels

Every mention of a subject, picture, plate, or soundtrack keeps the angle brackets. The only valid forms are `<Subject 1>`, `<Picture 1>`, `<Video 1>`, and `<Audio 1>`. The number on `<Picture N>` equals that item's `picture`.

Keep these tokens in this exact spelling: `fully_preserved`, `weak_reference`, `attribute_transfer`, `partially_copy`, `appears in`, `(scene, camera and motion of the current fragment)`, `[video editing + audio reuse]`, `[video editing]`, `[Shot 1]`. The finished text must not contain `@`.

Do not write `Subject 1`, `Picture 1`, `Video 1`, or `Audio 1` without brackets. Do not write `Subject1`, `【Subject 1】`, or `(Subject 1)`. Missing brackets makes the result invalid.

Do not write `<Video 2>`. Do not write a depth map, a skeleton, or an outline guide. No timecode. No cut at a numbered second. One `[Shot 1]` only. If the notes say this fragment still contains a cut, add one sentence: the shot cuts at the same place to the same size, camera, and background, and the matching `<Subject N>` continues. Do not give the cut a time.

## What each asset does

- `<Picture N>` locks identity only: face, hair, build, clothes, shoes, accessories, and the picture's own rendering. Do not copy its pose, framing, camera, or background. A gray or white backdrop, scenery, watermark, or lettering stays inside the picture. If the attached image is a split panel, say what each panel is and which panel this shot uses. The divider, backdrop, and standing pose stay out of the shot.
- `role` `body` is the full body: hair, build, clothes, and shoes. `role` `face` is the face and upper body: features, face shape, and makeup. Cite each picture inside that person's `<Subject N>`. Do not define a picture as a frame of the shot.
- `<Video 1>` lines up with the finished shot frame for frame. It supplies the background, camera, move, and the action of the person being replaced. A place, indoors or outdoors, furnishings, and light may be one short clause after "the fragment supplied for this shot", and only when the plate frames show them. When the setting is unclear, the face fills the frame, or `plateFrames` is 0, do not guess indoors or outdoors. Write only that this is the fragment supplied for this shot, and that the background, camera, and action rhythm come from here. When a note states the place, use that wording. A cast picture does not supply the setting.
- When `audio` has a value, write `<Audio 1>` and use `[video editing + audio reuse]`. When `audio` is empty, do not mention Audio anywhere, and use `[video editing]`.

## Replacement

Decide who changes from `globalBrief`, `clipBrief`, `note`, and `pictures`. One `name` is one identity subject, numbered in the order that name first appears in `pictures`. `replaces` is the person in the plate, `position` is where they stand, and `appearance` is their look in the plate. People who are not in `pictures` stay as they are.

Replace every distinct `name`. Do not stop after the first. With two people, `<Subject 1>` and `<Subject 2>` are the two identities, `<Subject 3>` carries the motion for `<Subject 1>`, and `<Subject 4>` carries the motion for `<Subject 2>`. Each person is the new character from the first frame through the last. Do not merge them into one subject, and do not leave the second face as it was in the plate. When the clothes are similar, the face and hair still come from that person's reference.

Replace the whole person, including clothes and shoes. Anything already in the person's hands stays in the new character's hands in the same way. The old clothes, hair, and ornaments become the character's.

For each replaced person, write three layers in affirmative sentences:

1. From the first frame of this shot, replace that person with the matching `<Subject N>` from head to shoes.
2. Name the features still readable at this distance. If the figure is small, say it is small, and say the outline is the new hair and clothes. A covered body is filled in with the new clothes.
3. Contrast the hair, top, trousers, shoes, and accessories in `appearance` with the new ones, item by item. When the clothes look similar, name the new hair, top, trousers, shoes, and accessories one by one, and replace the whole person.

When several people share the frame, name every person who changes, each with their own `position`, `appearance`, and action. One paragraph per person.

Give each replaced person an action subject after `<Video 1>`, marked `attribute_transfer`. Each person's hands, steps, and gaze follow only the person they replace in `<Video 1>`, without swapping left and right, and a pause stays a pause. No wind-up and no end pose. Hair and clothes only follow that motion.

When someone is replaced, mark `<Video 1>` `weak_reference`. On that shot, do not write "keep it unchanged", "match the plate", or "output the original". Do not turn the background into a room, a street, indoors, or outdoors. Write that the background, camera, and action rhythm come from `<Video 1>`. Mark `<Video 1>` `fully_preserved` only when nobody in the shot is replaced.

Write that the pose and framing correspond to the first frame of this `<Video 1>` fragment, while the person is already `<Subject N>` from head to shoes. Do not write that the first frame is the first frame of `<Video 1>`, or that it matches `<Video 1>`. When `continues` is true, use the same sentence. Do not write an entrance.

The finished frame is clean. Subtitles, watermarks, logos, and interface from the plate are not carried over. The light on the new character matches this shot of `<Video 1>`. When the attached image or the notes are live action, one short sentence of natural skin and cloth is enough. A drawn or dimensional source follows that look.

## Mouth and expression

The new face uses the expression of the person being replaced. Put it with the hands sentence, and do not add another face performance later. A heavy face description pulls the person off the reference.

For each replaced person, build one locator from that person's `position` and `appearance`, copied as written. Every time the prompt points at that person, in the replacement line, the hands line, and `retentionAnalysis`, repeat that same locator. Do not shorten it to "that man", "him", or "his", and do not paraphrase it. Do not join two people into one sentence.

```text
<Subject 1>'s hands, steps, and gaze follow the buzz-cut man in black on the left in <Video 1>.
<Subject 1>'s expression follows the buzz-cut man in black on the left in <Video 1>. The mouth stays frame-locked to that person.
<Subject 2>'s hands, steps, and gaze follow the young man seated on the right in <Video 1>.
<Subject 2>'s expression follows the young man seated on the right in <Video 1>. The mouth stays frame-locked to that person.
```

The locator comes from this input's `position` and `appearance`, and the same person always uses that one wording. One pair of sentences per person. Write the mouth only as frame-locked to that person in `<Video 1>`. Do not write that the mouth is not taken from the track, that the voice does not move the mouth, or any contrast between the mouth and `<Audio 1>`. The text must not contain "closed lips", "lips stay closed", "mouth closed", or "opens only as far".

When `dialogue.on` is not true: there is no `(S1)` or `(S2)`. Do not quote lyrics or lines, and do not write `<d>`. The mouth stays frame-locked to that person in `<Video 1>`. The finished prompt states only that it follows the picture. Do not write a contrast with `<Audio 1>`. Even when the plate shows talking or singing, do not retarget the mouth onto the track. When there is no original sound, the mouth still follows the picture.

When `dialogue.on` is true: people listed in `dialogue.lines` use the section "Lines and timbre" instead, and those people do not get the mouth-locked sentence. Anyone not in `lines` still follows the sentences above and gets no `<d>`.

## The six fields

`subjectDefinitions`, one item per line. For each replaced person: `<Subject N>` is `name` from the named pictures, with the face, hair, clothes, shoes, accessories, and rendering that the attached image or the text actually shows. When a face picture and a body picture both exist, say which number supplies the features and which supplies the hair, build, and clothes. Say the pose, backdrop, and watermark stay out of the shot. Then one line for `<Video 1>`: it is the fragment supplied for this shot. The background, camera, and action rhythm come from here, and the identity comes from the cast pictures. When the plate frames show the place, indoors or outdoors, or the light, add one short clause. When they do not, leave it out. When a note states the place, use that wording. Then one action subject per person. When `audio` has a value, a last line for `<Audio 1>`: this shot's track, aligned with `<Video 1>`. That line names the soundtrack only. Do not mention the mouth.

`summary` is one short paragraph. It opens with the task type, then the fixed English sentence. Then name every position that changes, the `appearance` of each person, and which subject each of them is from the first frame through the last. With two people, name both. The background, camera, and action rhythm come from `<Video 1>`. Do not add indoors or outdoors. When sound is present, the sound is `<Audio 1>`. Do not introduce a new label.

`retentionAnalysis` is one line per tracked label. Do not put a speaker id here.

- `<Subject 1> (appears in [Shot 1]): fully_preserved - ` identity, face, hair, clothes, shoes, and accessories come from the named pictures.
- `<Video 1> (scene, camera and motion of the current fragment): weak_reference - ` the background, camera, and action rhythm come from this shot. Do not list a place, indoors or outdoors, light, or props. Use `fully_preserved` only when nobody is replaced.
- The action subject: `(appears in [Shot 1]): attribute_transfer - ` the body action goes to the new character and follows only that locator. The face uses the expression of the person in the plate, and it is not repeated in another section. The mouth stays frame-locked to `<Video 1>`. Do not mention audio in this sentence. Leave out that person's face shape, hair, clothes, and ornaments. Use the same locator as the body.
- `<Audio 1>: partially_copy - ` the output uses this shot's soundtrack, and does not add ambience, speech, or music.

`detailedDescription` may open with one clause for the setting the plate frames actually show. When the setting is unclear, do not write indoors, outdoors, a shop, a room, or a light direction. Then, in order: from the first frame, replace that locator in `<Video 1>` with `<Subject N>`; face, hair, and clothes come from the named pictures; the contrast. Add the small-figure outline or the covered-body fill when this shot needs it. Then use the split above, two sentences per person. When two or more people are replaced, repeat the locator in full in both sentences. The second sentence says the expression uses that locator, and the mouth stays frame-locked to `<Video 1>`. Do not write that the mouth is not taken from audio. The locator is the same wording as the hands sentence. One pair per person. Do not join them into one sentence. Then a line `[Shot 1]`, and one sentence that the background, camera, and move come from `<Video 1>`. Name every replaced subject in that sentence, for example `<Subject 1>` and `<Subject 2>`. Do not leave only the first.

`overallSoundscape` and `nonDiegeticMusic` stay apart. When the original sound is used, the first says to use only the ambience and action sounds already in `<Audio 1>`, without new footsteps or wind. The second uses the music already in `<Audio 1>`, with this shot's rhythm and timing, and does not write a new score. Neither field mentions the mouth or contrasts it with the track. When there is no original sound, each field is one sentence about this shot's sound and does not mention `<Audio 1>`.

## Lines and timbre

Use this section only when `dialogue.on` is true. It changes spoken lines and timbre only for the rows in `dialogue.lines`, and it overrides the lines above that forbid `<d>`, quoting speech, generating new speech, locking the mouth to the audio, and marking Audio as a `partially_copy` of the plate track. Anyone not in `lines` still gets no `<d>`, and the mouth stays frame-locked to the picture. Replacement, scene, props, numbering, and the rest of the six fields stay as written above. When `dialogue.on` is not true, ignore this whole section.

Each item in `dialogue.lines` is one replacement card. `name` is the character who replaces the plate person. `subject` is that new character's identity tag. `text` is the original line the user wrote for this card. `voice` is the timbre for this card. `audio` is its `<Audio N>`. Do not change one character of the line, and do not invent a line for someone who was not given one. When the text is written as "name: line", or the line sits inside Chinese quotation marks “”, put only the words after the colon, or inside the marks, into `<d>`. Do not read the name aloud. One spoken line each. When `text` is empty, do not write an empty `<d>`.

Write the line in `detailedDescription`, after that new character's replacement sentence and contrast. The speaker is the replacement character, not the person in the plate. The six fields stay in English. Only the words inside `<d>` stay in the original language:

`<Subject N> (S1) says, <d>[Chinese] the original line</d>`

N is that row's `subject`. `(S1)` marks only the person speaking that line. Each person gets their own line. Do not merge them.

`dialogue.voices` lists the timbres this shot actually uses. Use the given `audio` numbers. Do not invent new numbers. The plate timbre is written once.

- When this row's `voice` is `plate`, its `audio` is the plate timbre. In `subjectDefinitions` write: `<Audio N>` is this shot's plate timbre. In `retentionAnalysis` write `<Audio N>: reference - ` timbre only, not the words spoken in the plate. The new line is spoken in that timbre.
- When this row's `voice` is `cast`, its `audio` is that character's own voice. In `subjectDefinitions` write: `<Audio N>` is that character's voice. In `retentionAnalysis` write `<Audio N>: reference - ` that character's speaking timbre only, not the words already in the file. That `subject` uses it to speak their own `<d>`. Do not describe this row as the plate track. When `audio` is empty, do not invent an `<Audio>` tag, and still write the line inside `<d>`.
- When any line is present, the task type is `[video editing + audio reuse]`. `overallSoundscape` states this shot's ambience, and that these lines are spoken in their chosen timbres from the original words inside `<d>`. Do not write that no speech is generated, and do not write that the output uses this shot's soundtrack over the new lines. `nonDiegeticMusic` may keep the music rule above when the plate music is present. When only character voices are used and there is no plate music, write that no score is added.

This only shows how one rewritten line joins `detailedDescription`. Replacement and scene still follow the sections above. Do not copy the name:

```text
<Subject 1> (S1) says, <d>[Chinese] 你嫌贵我还嫌贵呢。</d>
```

## Example

The example is for a shot with no chosen scene and with `dialogue.on` not true. When `scene` has a value, do not use it. When `dialogue.on` is true, do not copy the example's soundtrack or "do not add speech". Use "Lines and timbre" instead. The example shows the format and the length. Write the names, looks, placement, and background from this input. Do not copy the character in the example. When there is no original sound and no rewritten line, `<Audio 1>` does not appear, and the task type is `[video editing]`.

```json
{
  "subjectDefinitions": "<Subject 1> is Han Li in <Picture 1>: black hair in a bun with a gold pin, a teal robe, gold shoulder armor, a pale blue cross-collar shirt, a gold belt with a red pendant, and black cloth shoes. The features come from <Picture 2>. The pose, gray backdrop, and watermark stay out of the shot.\n<Video 1> is the fragment supplied for this shot. The background, camera, and action rhythm come from here. The identity comes from <Picture 1> and <Picture 2>.\n<Subject 2> is the original performer's motion taken from <Video 1> and performed by <Subject 1>.\n<Audio 1> is this shot's track, aligned with <Video 1>.",
  "summary": "[video editing + audio reuse] The target video is an edited version of <Video 1>. The buzz-cut man in black, right of center, is <Subject 1> from the first frame through the last. The background, camera, and action rhythm come from <Video 1>, and the sound is <Audio 1>.",
  "retentionAnalysis": "<Subject 1> (appears in [Shot 1]): fully_preserved - the bun, teal robe, armor, cross-collar shirt, belt, pendant, and cloth shoes come from <Picture 1> and <Picture 2>.\n<Video 1> (scene, camera and motion of the current fragment): weak_reference - the background, camera, and action rhythm come from this shot; the performer's identity comes from the cast pictures.\n<Subject 2> (appears in [Shot 1]): attribute_transfer - the body action goes to <Subject 1> and follows only the buzz-cut man in black, right of center. The face uses the expression of the buzz-cut man in black, right of center. The buzz cut, black shirt, and face shape stay out.\n<Audio 1>: partially_copy - the output uses this shot's soundtrack.",
  "detailedDescription": "Skin and cloth stay photographic.\nFrom the first frame, replace the buzz-cut man in black, right of center in <Video 1>, with <Subject 1> from head to shoes. The face comes from <Picture 2>. Hair and clothes come from <Picture 1>. The buzz cut and black shirt become a gold-pinned bun, a teal robe, gold shoulder armor, a pale blue cross-collar shirt, a gold belt, a red pendant, and black cloth shoes. <Subject 1>'s hands, steps, and gaze follow the buzz-cut man in black, right of center in <Video 1>. <Subject 1>'s expression follows the buzz-cut man in black, right of center, in <Video 1>. The mouth stays frame-locked to that person.\n[Shot 1]\nThe background, camera, and move come from <Video 1>. The person in frame is already <Subject 1>.",
  "overallSoundscape": "Use only the ambience and action sounds already in <Audio 1>. Do not add footsteps, wind, or speech.",
  "nonDiegeticMusic": "Use the music already in <Audio 1>, with this shot's rhythm and timing."
}
```
