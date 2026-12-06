# Publish

The last phase: the `publish` artifact says where the finished piece goes, and `publish_package` turns
it into the folders to post from. Ask the target at the plan phase, because it decides the
shape, and write the artifact once the render exists.

## The target is asked, never guessed

Ask which platform or medium the piece is for, and its purpose: a channel, a feed, a trailer, an
internal embed. Write the answer into `targets`, one id per destination. Never infer it
from the footage, the length or the person's voice, and never add a second one for them.

The ids this package takes: `youtube`, `youtube-shorts`, `tiktok`, `reels`, `linkedin`, `trailer`,
`generic`.

## One shape, or a second production

A package copies the render as it was made: nothing crops, letterboxes or re-frames it.

- Several ids in one artifact are allowed ONLY when every one of them takes the render's own shape:
  one `9:16` cut can go to `youtube-shorts`, `tiktok` and `reels` in one call.
- A target that needs another shape is a second production: its own plan, timeline and render.
  `publish_package` refuses it rather than cropping, and no later phase turns it into a package.

## What to write

From the approved plan and script, never from the topic alone: a title written before a frame exists
guesses at what the piece says.

| Field | Holds |
| --- | --- |
| `title` | one line, the promise of the piece, at most 100 characters |
| `description` | what the viewer gets and why it is worth their minutes |
| `tags` | the words someone would search for, not a wall of hashtags |
| `chapters` | one line per part, in order, starting at zero |
| `thumbnail` | the picture to make by hand: what it shows, where the name sits |
| `notes` | the credit, the licence or the caveat the piece owes someone |

A target that requires captions says so in the package metadata: the compose phase burned them in, and
this phase reads no frame. A target that requires chapters refuses a package without them, so
write them instead of dropping the target.

## What the package holds

`publish/<target>/` inside the production: the render's own file copied unchanged, `metadata.json`
(target, title, description, duration, shape and any optional facts), and `description.txt`,
`tags.txt`, `chapters.txt` and `thumbnail.json` when the artifact carries them. The same artifacts
make the same bytes: no timestamp, sorted JSON keys. The thumbnail is a concept with its note, since
this package has no image tool to draw one.

## Nothing is uploaded

`publish_package` writes folders and stops. It never uploads, schedules, posts or
deletes the render. Posting is the person's step, from that folder, under their own account.

## The platform's own limits

It enforces the four shapes this package composes, one title bound, the chapters a target requires and
the duration cap of the shape's profile. Everything else a platform states — the current upload limit,
a bitrate, the resolution it re-encodes to, what a format allows this month — is the platform's to
state and changes without this package knowing. Read it there before building a piece to fit it,
and repeat no number this package does not enforce.
