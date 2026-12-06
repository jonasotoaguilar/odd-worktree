# A searched track, `freesound`

## `music_search`

- Takes a `query`, optional `minDuration` and `maxDuration` in seconds, and an optional `limit` from 1
  to 20. The order is by title then id, so a rerun answers the same list.
- The licence gate is applied before a candidate reaches you: only CC0 and CC-BY survive. A
  NonCommercial, NoDerivatives, ShareAlike or Sampling licence, and any licence the client does not
  recognise, is dropped. Where every result is dropped, there is no track to fetch, and that is an
  answer, not a failure to work around.
- A CC-BY candidate carries its `attribution` text; a CC0 one carries none. Record the attribution
  with the file and repeat it wherever the video is published.

## `music_fetch`

- Takes the candidate unchanged, exactly like a stock pick, and records the licence, the attribution
  and the author beside the file.
- A preview that is not on the service's own host, or not https, is refused instead of downloaded.
