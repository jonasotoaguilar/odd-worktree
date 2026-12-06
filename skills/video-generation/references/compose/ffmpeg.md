# The ffmpeg engine

The base engine and the default: one timeline in, one MP4 out, no browser.

## The four profiles

The timeline's size selects the profile, which decides the encoder settings; an undeclared size is
refused.

| Aspect | Size | fps | crf | Cap |
| --- | --- | --- | --- | --- |
| 16:9 | 1920x1080 | 30 | 20 | none |
| 9:16 | 1080x1920 | 30 | 22 | 180 s |
| 1:1 | 1080x1080 | 30 | 22 | 60 s |
| 21:9 | 2560x1080 | 30 | 18 | none |

- `libx264` in `yuv420p` for all four; the crf belongs to the profile, never a caller.
- The small shapes carry a higher crf, delivered at a lower bitrate; the wide frame the lowest,
  because it has the most detail to lose.
- A cap is the platform's limit: past it a piece is cut down, not stretched.

## The filter shapes

One graph does the whole cut, because one child does the whole render.

- **scale and pad** — each input is scaled to fit with its aspect kept, then padded to the exact size
  with black bars; the fit never crops, and every scale carries `flags=lanczos`, so the text of an
  interface keeps its edges.
- **motion** — a zoomed or panned still goes through a zoom filter reading the output frame counter,
  so a frame never depends on the ones before it.
- **xfade** — a crossfade junction joins two streams at the offset the segment layout gives it, so
  the cut shortens by exactly the crossfade's length.
- **concat** — a cut junction appends both segments.
- **ass** — burned captions from a subtitle file written before the render, applied last at the
  frame's own size.
- Every branch ends in the same pixel format and time base, so a junction takes both.

## Determinism

A declared property, not a hope: one encoder thread, so the bytes do not depend on the host;
bitexact demuxer, video and audio flags, so nothing host-specific reaches the streams; input metadata
dropped, so no author, date or device leaks; one fixed encoder configuration — a two-second keyframe
interval from the fps, scene cut off, no B-frames.

The picture is silent; audio is a separate pass over 24-bit PCM WAV, whose header carries no
timestamp.

## The audio path

- Every input is resampled to 48 kHz stereo floating point first, so a 44.1 kHz mono clip and a music
  bed add up.
- Narration is delayed to its start in milliseconds and summed with normalize off: a sum, so a quiet
  clip is not made quieter by the clip count.
- Music is looped to cover the timeline, trimmed to the sample, with its own dB volume (default
  -18 dB, the figure under dialogue) and fades.
- Ducking: the music is compressed keyed by the narration bus, 12 dB by default over a 200 ms attack
  and a 500 ms release. The threshold follows the requested reduction, not a guess.
- Loudness: to the target integrated loudness (default -14 LUFS, valid -24 to -9) with a -1.5 dBTP
  true-peak ceiling, back to 48 kHz, trimmed to the exact sample count.
- The mux is a copy: the picture is copied, never re-encoded, and the audio is AAC at 192 kbit/s.

## Three failure modes to recognise

1. **A size no profile declares.** The refusal names all four shapes — 1920x1080, 1080x1920,
   1080x1080, 2560x1080 — so fix the timeline.
2. **A video segment that cannot fit its file.** Its in-point plus its duration runs past the probed
   length, so the cut would silently shorten: refused before the child starts.
3. **A track and a picture that disagree.** They differ by more than a tenth of a second: the mux
   refuses rather than hand over a render whose sound ends early.

Each is a refusal, not a warning: no input is retried, no second engine is tried.
