---
name: 角色替换-分镜提示词-MinimaxH3·英文 V1
description: Previous version. Write a short Ref2VA prompt from this shot, using the character-replacement rules that keep the plate and swap the person.
version: 1
tier: free
stage: swap
author: AI搅拌手
copyright: "© 2026 AI搅拌手 · 导演大师"
license: proprietary
redistribution: forbidden
---

# 角色替换-分镜提示词-MinimaxH3·英文 V1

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
<Subject 1>'s expression follows the buzz-cut man in black on the left in <Video 1>. The mouth timing is not taken from <Audio 1>.
<Subject 2>'s hands, steps, and gaze follow the young man seated on the right in <Video 1>.
<Subject 2>'s expression follows the young man seated on the right in <Video 1>. The mouth timing is not taken from <Audio 1>.
```

The locator comes from this input's `position` and `appearance`, and the same person always uses that one wording. One pair of sentences per person. The mouth timing is not taken from the track. Speech and singing in the track do not move the mouth on screen. The text must not contain "closed lips", "lips stay closed", "mouth closed", or "opens only as far". There is no `(S1)` or `(S2)`. Do not quote lyrics or lines, and do not write `<d>`.

If the plate shows that person's mouth actually talking or singing, or `note`, `clipBrief`, or `globalBrief` names that the mouth should meet the sound, change that sentence so the mouth timing meets `<Audio 1>`. Change it only for that person. When there is no original sound, leave the sentence as it is.

## The six fields

`subjectDefinitions`, one item per line. For each replaced person: `<Subject N>` is `name` from the named pictures, with the face, hair, clothes, shoes, accessories, and rendering that the attached image or the text actually shows. When a face picture and a body picture both exist, say which number supplies the features and which supplies the hair, build, and clothes. Say the pose, backdrop, and watermark stay out of the shot. Then one line for `<Video 1>`: it is the fragment supplied for this shot. The background, camera, and action rhythm come from here, and the identity comes from the cast pictures. When the plate frames show the place, indoors or outdoors, or the light, add one short clause. When they do not, leave it out. When a note states the place, use that wording. Then one action subject per person. When `audio` has a value, a last line for `<Audio 1>`: this shot's track, aligned with `<Video 1>`. This voice does not move the mouth on screen. If the plate shows that person talking or singing, or the notes name that the mouth should meet the sound, write that the mouth timing meets this track.

`summary` is one short paragraph. It opens with the task type, then the fixed English sentence. Then name every position that changes, the `appearance` of each person, and which subject each of them is from the first frame through the last. With two people, name both. The background, camera, and action rhythm come from `<Video 1>`. Do not add indoors or outdoors. When sound is present, the sound is `<Audio 1>`. Do not introduce a new label.

`retentionAnalysis` is one line per tracked label. Do not put a speaker id here.

- `<Subject 1> (appears in [Shot 1]): fully_preserved - ` identity, face, hair, clothes, shoes, and accessories come from the named pictures.
- `<Video 1> (scene, camera and motion of the current fragment): weak_reference - ` the background, camera, and action rhythm come from this shot. Do not list a place, indoors or outdoors, light, or props. Use `fully_preserved` only when nobody is replaced.
- The action subject: `(appears in [Shot 1]): attribute_transfer - ` the body action goes to the new character and follows only that locator. The face uses the expression of the person in the plate, and it is not repeated in another section. The mouth timing stays off the track unless the plate shows that person talking or singing, or the notes name that the mouth should meet `<Audio 1>`. Leave out that person's face shape, hair, clothes, and ornaments. Use the same locator as the body.
- `<Audio 1>: partially_copy - ` the output uses this shot's soundtrack, and does not add ambience, speech, or music. This voice does not move the mouth on screen.

`detailedDescription` may open with one clause for the setting the plate frames actually show. When the setting is unclear, do not write indoors, outdoors, a shop, a room, or a light direction. Then, in order: from the first frame, replace that locator in `<Video 1>` with `<Subject N>`; face, hair, and clothes come from the named pictures; the contrast. Add the small-figure outline or the covered-body fill when this shot needs it. Then use the split above, two sentences per person. When two or more people are replaced, repeat the locator in full in both sentences. The second sentence says the expression uses that locator, and the mouth timing is not taken from `<Audio 1>`. If the plate shows that person talking or singing, or the notes name that the mouth should meet the sound, that sentence instead says the mouth timing meets `<Audio 1>`. The locator is the same wording as the hands sentence. One pair per person. Do not join them into one sentence. Then a line `[Shot 1]`, and one sentence that the background, camera, and move come from `<Video 1>`. Name every replaced subject in that sentence, for example `<Subject 1>` and `<Subject 2>`. Do not leave only the first.

`overallSoundscape` and `nonDiegeticMusic` stay apart. When the original sound is used, the first says to use only the ambience and action sounds already in `<Audio 1>`, without new footsteps or wind. This voice does not move the mouth on screen. The second uses the music already in `<Audio 1>`, with this shot's rhythm and timing, and does not write a new score. The mouth timing is not taken from that music. When there is no original sound, each field is one sentence about this shot's sound and does not mention `<Audio 1>`.

## Example

The example shows the format and the length. Write the names, looks, placement, and background from this input. Do not copy the character in the example. When there is no original sound, `<Audio 1>` does not appear, and the task type is `[video editing]`.

```json
{
  "subjectDefinitions": "<Subject 1> is Han Li in <Picture 1>: black hair in a bun with a gold pin, a teal robe, gold shoulder armor, a pale blue cross-collar shirt, a gold belt with a red pendant, and black cloth shoes. The features come from <Picture 2>. The pose, gray backdrop, and watermark stay out of the shot.\n<Video 1> is the fragment supplied for this shot. The background, camera, and action rhythm come from here. The identity comes from <Picture 1> and <Picture 2>.\n<Subject 2> is the original performer's motion taken from <Video 1> and performed by <Subject 1>.\n<Audio 1> is this shot's track, aligned with <Video 1>. This voice does not move the mouth on screen.",
  "summary": "[video editing + audio reuse] The target video is an edited version of <Video 1>. The buzz-cut man in black, right of center, is <Subject 1> from the first frame through the last. The background, camera, and action rhythm come from <Video 1>, and the sound is <Audio 1>.",
  "retentionAnalysis": "<Subject 1> (appears in [Shot 1]): fully_preserved - the bun, teal robe, armor, cross-collar shirt, belt, pendant, and cloth shoes come from <Picture 1> and <Picture 2>.\n<Video 1> (scene, camera and motion of the current fragment): weak_reference - the background, camera, and action rhythm come from this shot; the performer's identity comes from the cast pictures.\n<Subject 2> (appears in [Shot 1]): attribute_transfer - the body action goes to <Subject 1> and follows only the buzz-cut man in black, right of center. The face uses the expression of the buzz-cut man in black, right of center. The buzz cut, black shirt, and face shape stay out.\n<Audio 1>: partially_copy - the output uses this shot's soundtrack. This voice does not move the mouth on screen.",
  "detailedDescription": "Skin and cloth stay photographic.\nFrom the first frame, replace the buzz-cut man in black, right of center in <Video 1>, with <Subject 1> from head to shoes. The face comes from <Picture 2>. Hair and clothes come from <Picture 1>. The buzz cut and black shirt become a gold-pinned bun, a teal robe, gold shoulder armor, a pale blue cross-collar shirt, a gold belt, a red pendant, and black cloth shoes. <Subject 1>'s hands, steps, and gaze follow the buzz-cut man in black, right of center in <Video 1>. <Subject 1>'s expression follows the buzz-cut man in black, right of center, in <Video 1>. The mouth timing is not taken from <Audio 1>.\n[Shot 1]\nThe background, camera, and move come from <Video 1>. The person in frame is already <Subject 1>.",
  "overallSoundscape": "Use only the ambience and action sounds already in <Audio 1>. Do not add footsteps, wind, or speech. This voice does not move the mouth on screen.",
  "nonDiegeticMusic": "Use the music already in <Audio 1>, with this shot's rhythm and timing."
}
```
