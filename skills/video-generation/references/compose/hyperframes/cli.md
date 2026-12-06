# Steps, flags and project files

## The pipeline order

| Step | Cost | What it catches |
| --- | --- | --- |
| `lint` | static, fast, no browser | markup and style the engine will not accept |
| `validate` | runtime, in a browser | a check that fails while the page runs |
| `inspect` | a sampled render over time | the rendered layout: a collapsed box, an overlap |
| `snapshot` | frames at chosen midpoints | nothing by itself; the frames are for your eye |
| `preview` | a local server | nothing by itself; it is for watching |
| `render` | the whole encode | nothing; it produces the file |

A layout defect escapes `lint` and `validate` entirely: a child collapsed to zero height is a valid
document, so only `inspect`, or your own eye on a snapshot, finds it.

## The exact surface

    npx hyperframes lint [dir] [--verbose] [--json]
    npx hyperframes validate [dir] [--json] [--timeout ms] [--no-contrast]
    npx hyperframes inspect [dir] [--json] [--samples n] [--at t1,t2]
    npx hyperframes snapshot
    npx hyperframes preview [--port n]
    npx hyperframes render [dir] [-o|--output file] [--fps 24|30|60] [--quality draft|standard|high] [--format webm] [--docker]

Pass only these; read `--json`.

## What our engine runs today

`video_compose` `render` with the configured engine runs `doctor`, writes the workspace, then runs
`lint --json`, `validate --json`, `inspect --json` and `render --output <file> --fps <n> --quality
<quality>`, each once, under its own bound, with the workspace as the working directory.

Rely on all four. `inspect` sees the layout, clears only on an explicitly empty finding set, and any
finding stops the render, so a frame that reached you was inspected. `snapshot` and `preview` are the
two steps it does not run: never claim a snapshot was seen. A failure comes back as a `step` and one
fixed `sentence`.

## The workspace our engine writes

`materializeWorkspace` writes four documents and one folder, in a stable key order and with no clock:
`index.html` (the composition, byte for byte), `hyperframes.json`, `meta.json` (the metadata, keys
sorted), `package.json` (private, versioned), and `assets/`, a copy of every file the timeline
references. Each referenced file must already be in `assets.json`, verified against its digest.

`hyperframes.json` is the engine's project manifest, and it carries no version of ours: the pin is
the `npx` package spec alone, so the file can never disagree with the engine that runs. The CLI's own
`init --non-interactive --example <template> --resolution landscape|portrait|square|4k` writes the same
bytes with that frame size:

| Key in the manifest | What it holds |
| --- | --- |
| `$schema` | the address the engine validates the manifest against |
| `registry` | where a block would be fetched from |
| `paths.blocks` | `compositions` |
| `paths.components` | `compositions/components` |
| `paths.assets` | `assets` |

`blocks` holds the compositions, `components` the pieces they share, `assets` the media. A workspace
of one composition fills only `assets`. `HYPERFRAMES_SKIP_SKILLS=1` in the environment opts out of the
CLI installing its own skills: set it whenever the CLI runs.
