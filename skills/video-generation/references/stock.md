# Stock footage and stills

## Search

`stock_search` takes `kind` (`video` or `image`), a `query`, an optional `orientation`, and an
optional `limit` from 1 to 20.

- Write the query as what is in frame, not as an instruction to a camera operator: see `prompting.md`
  for the vocabulary.
- The answer is deterministic: sorted by provider, then id, then page URL. A rerun answers the same
  list in the same order, so do not re-sort it for presentation.
- A provider that has no filter for what you asked is asked without it. Nothing is guessed.

## Orientation per shape

| Piece | Ask for |
| --- | --- |
| `16:9`, 1920x1080 | `landscape` |
| `9:16`, 1080x1920 | `portrait` |
| `1:1`, 1080x1080 | `square` |
| `21:9`, 2560x1080 | `landscape`, then crop |

- Pexels filters all three. Pixabay filters a still with `horizontal` and `vertical` only, so a
  `square` asks it for nothing, and its footage endpoint takes no orientation at all. Where the
  provider takes none, filter the candidates yourself on `width` and `height` before you pick.
- A frame has to survive the crop to the target size: a 1080-wide still cannot fill a 2560-wide cut
  without upscaling, and it will look it.

## Choosing between candidates

- `duration`, for footage: the clip has to cover the segment plus the in-point, so a 4 s shot needs
  more than 4 s of file. A shorter clip is refused later as starting past the end of its file.
- `width` and `height`, for both: enough pixels for the target frame at its own size.
- `licence` and `licenceUrl`: the provider's own named licence. Read it, and keep it.
- `bytes`, when the provider states it, and `author`, which is what an attribution names.
- One pick per segment. Two segments may share a pick only when the cut really repeats the shot.

## The fetch

- Pass ONE candidate object back unchanged as `candidate`. Do not retype it, do not reorder its
  fields, do not substitute a `downloadUrl` of your own.
- `stock_fetch` downloads that one file under a fixed 64 MiB bound and records `digest`, `source` (the
  media URL), `licence`, `licenceUrl`, `author`, `width`, `height` and `duration` in `assets.json`.
- The file lands in the production's `assets/` under a stable name — `<kind>-<NN><ext>` — and that
  name is what a segment's `file` quotes later.
- A second fetch of the same media URL answers from the cache with no network call at all.
- This is the only way a pixel enters a production: a still read from a file of your own cannot be
  recorded here, so a still in a cut comes from `stock_search` with `kind` `image`.
- Keep the licence and the author beside the file wherever the cut is published.

## The failure playbook

| Sentence | Meaning and what to do |
| --- | --- |
| "The Pexels API key is not configured; configure it in /login and choose the option with /video-generation." | no key at all; the person configures it, you do not |
| "… refused the API key; configure it again in /login." | 401, the key is wrong |
| "… refused that request; check what the API key may reach." | 403, the account may not do this |
| "… answered that it is rate limited; try again later." | 429, wait; do not hammer |
| "… answered with a server error; try again later." | 5xx, the provider is broken |
| "Refused: that stock URL is not an https URL." | a candidate from outside the tool, drop it |
| "Refused: that stock URL is not a host … serves." | same, the host is not the provider's |
| "The stock media declares more bytes than the caller allows, so nothing was downloaded." | pick a smaller candidate |
| "The stock media grew past the number of bytes the caller allows, so it was stopped." | the same |
| "The stock source redirected to a host it does not serve, so nothing was downloaded." | the link moved out of the provider; pick another candidate |
| "A stock fetch needs a … candidate that a stock search answered." | you edited or rebuilt the object; pass it unchanged |

Every one of them is reported verbatim and ends the step. Nothing here is worth a retry with another
provider, another key or a generated clip.
