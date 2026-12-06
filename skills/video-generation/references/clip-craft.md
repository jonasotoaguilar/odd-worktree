# Writing a clip prompt

A clip is asked for in words and nothing else, so the prompt is the whole design of the shot.
`generate.md` is the tool contract — the five slots, the call, the record it leaves. This file is the
craft of that one paragraph.

## Length and shape

- Aim for 80 to 150 words. That range is unconfirmed: the guides published for this model family
  point here, and nothing measured on this machine does. No clip this package generated has had its
  words counted, so say that when you quote the figure.
- Open with up to four cinematic tags — light, framing, angle, colour — because the model reads them
  as a camera and a grade before it reads a sentence.
- Then two to five plain sentences: who and what, what it does, where it is, what stands behind it.
- One background movement, and only one — drifting smoke, water running, a crowd shifting. A frame
  where nothing at all moves comes back as a freeze, and that is the commonest way a good prompt dies.
- One continuous shot: no cut, no second scene. No sound word and no on-screen text; both are later
  phases of this skill, and a model asked for either answers a morph.
- Write the events in time order when the order matters, and by prominence when it does not. A person
  who has not seen the clip has to be able to say what happens, and in what order.

## The terms a model mixes up

The plain vocabulary for framing, angle, light and lens is `prompting.md`'s. This table holds only
the confusable pairs, each on its own row, because a single word in the wrong column asks for a
different picture.

| Write | It changes | It is not |
| --- | --- | --- |
| dolly in, dolly out | the camera body travels through space | a zoom: nothing gains perspective |
| zoom in, zoom out | the lens alone, the camera still | a dolly: the perspective is flat |
| pan | the camera pivots on one spot | a truck: there is no sideways slide |
| truck | the camera slides sideways | a pan: there is no pivot |
| tilt | the camera aims up or down | a crane: the height does not change |
| crane | the camera rises or falls | a tilt: the aim holds |
| static | zero movement: no push, no zoom, no focus change | a slow move of any kind |
| bird's-eye | straight down, the frame is a plan | an aerial: no altitude is implied |
| aerial | a height above the subject | top-down: the angle is not fixed |

- State the height as well as the angle — knee, chest, eye, over the head — because "eye level" and
  "low angle" are different pictures of the same street.
- Say what is sharp. A shallow depth of field keeps the subject and blurs the rest; a deep one keeps
  the room behind them crisp. Untold, the model picks either.

## A mood word is worth nothing

"Epic", "moody" and "cinematic" name a feeling, not a pixel, and a model asked for one has to guess
which picture you meant. Write the visible cause of the feeling instead: the low angle that makes the
figure tower, the backlight that rims the shoulders, the slumped posture, the empty chairs, the single
hard lamp.

## The same person in the next clip

A model starts each clip from nothing, so it forgets what the last one showed. Pick three to six
visible attributes — the red coat, the shaved head, the scar above the left eyebrow — and restate them
verbatim in every prompt that shows that person. A pronoun, a name, or "the same character" carries
nothing. Repeat the style, the light and the grade words the same way for the same reason: two clips
read as one production when the words that describe them are the words that described the first.

## The pass before the call

Draft the prompt, then self-review it against the five slots of `generate.md` before anything is
spent: is each slot filled, or deliberately empty; is every confusable term disambiguated; is a mood
word left where a visible cause belongs; is there a second subject or a second action; does the
background move exactly once. Rewrite what fails. This self-review costs no tool call, and it is the
cheapest minute in the whole production.

## When a take misses

- Start simple, and add one element per take — never two, or you cannot tell which one broke it.
- On a misfire, strip back rather than forward: freeze the camera, simplify the action, drop the
  second subject. The plain prompt is the one that works before the decorated one does.
- Keep a seed that gave a good clip: a different take is a different seed (`generate.md`), and a
  different shot is a different prompt.
- Stop at three takes for one shot and ask the person what to change. A fourth take is their decision,
  because it spends their machine's minutes.
