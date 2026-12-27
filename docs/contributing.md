# Contributing

## Local setup

Install [Nix](https://nixos.org/download) and [direnv](https://direnv.net). Hugo, Node.js, git hooks, and the QR tooling all come from `flake.nix`.

```sh
git clone git@github.com:nateinaction/n8.gay.git
cd n8.gay
direnv allow          # enters the dev shell and installs git hooks
hugo server           # live preview at http://localhost:1313
```

Without direnv, run `nix develop` to enter the same shell manually.

## Testing and verification

Run the full check suite (formatting, config checks, workflow lints, spellcheck, satellite types and tests, sky script, and Hugo site output):

```sh
nix flake check
```

To run the Node test suites, type check, linter, and formatter directly:

```sh
tsc --project tsconfig.core.json # pure core types (no DOM or Node globals)
tsc --project tsconfig.app.json  # production types (no Node globals)
tsc --project tsconfig.json      # production + test types
oxlint --config .oxlintrc.json --tsconfig tsconfig.json --type-aware --type-check --deny-warnings --report-unused-disable-directives-severity error .
oxfmt --check
rumdl check --no-cache .
node --test "assets/satellite/**/*.test.ts" "tests/*.test.ts"
```

- `assets/satellite/mission/mission.test.ts` covers whole flights using shared JSON fixtures (`mission.fixtures.json`), including a two-minute recorded flight that fails on any change to how the satellite flies. Recorded faults do the same for each way it can break, and for what the ground shows. It also replays missions: the same seed and inputs, by step number, must end in exactly the same state.
- `assets/satellite/satellite/flightSoftware.test.ts` feeds the flight computer made-up sensor readings, and `assets/satellite/ground/ground.test.ts` feeds the ground station made-up frames and silence.
- `assets/satellite/ui/main.test.ts` and `tests/sky.test.ts` cover DOM/control/storage behavior in `ui/main.ts` and `static/sky.js`.
- `tests/imports.test.ts` checks that the satellite's modules import only what they may.
- `tests/site.test.ts` verifies routes, blog posts, `data/work.toml`, satellite DOM hooks, and local assets against `public/` (or `SITE_DIR` in `nix flake check`).
- `nix flake check` also builds the site and fails if the committed `public/` differs from that build.

### Satellite modules

`assets/satellite/` is one script, split into folders that import in one direction:

| Folder       | Holds                                                                               | May import            |
| ------------ | ----------------------------------------------------------------------------------- | --------------------- |
| `protocol/`  | Commands and telemetry, as plain JSON data                                          | nothing               |
| `physics/`   | Bodies, orbits and lines of sight                                                   | nothing               |
| `satellite/` | `flightSoftware.ts` reads sensors and gives orders, `hardware.ts` carries them out and breaks                | `physics`, `protocol` |
| `ground/`    | Received telemetry, waiting commands, signal prediction and the alarm               | `physics`, `protocol` |
| `mission/`   | The whole flight: step order, seeded faults, saves, and the scene and console views | all of the above      |
| `ui/`        | The page, the clock and storage                                                     | `mission`, `protocol` |

`mission/schedule.ts` draws every fault, and how long until it comes, from a seed. `ui/` picks the seed with the page's only `Math.random()`, so keep new randomness and timers in `mission/`.

`flightSoftware.ts` must not import `hardware.ts`: the flight computer sees only `Sensors`, never a fault. It enters safe mode when the wheel load or turn rate stays different from what it predicted. If you add a push on the satellite in `hardware.ts`, add it to that prediction too, or normal flight trips safe mode. The prediction includes the slow drift that full wheels cause, so that a repaired satellite can leave safe mode and unload them. In safe mode the jets unload the wheels only while the satellite moves as predicted, which rules out a stuck jet or a stopped wheel.

`ground/` knows only the frames it receives and the commands it sends. The readout and the repair panel come from there, so they lag behind the truth on purpose: read `consoleView` or `hasAlarm` in `ui/`, and keep `isFaulted` for the puzzle's own messages. The alarm goes on for a frame that reports safe mode, a frame that repeats, or silence while the satellite should be in view.

### The built site

`hugo server` previews the source. To try the built `public/` that Cloudflare serves, use any static file server:

```sh
nix run nixpkgs#miniserve -- --index index.html public    # http://localhost:8080
```

Cloudflare also builds a preview for each pull request and links it in a comment. Both work only while templates load the site's own files with `relURL` or `.RelPermalink`: the Content Security Policy blocks files from any other address, `https://n8.gay/` included.

### QR codes

To verify the QR codes decode to the live URL:

```sh
rsvg-convert -w 600 static/qr.svg -o /tmp/qr.png
zbarimg -q /tmp/qr.png
# -> QR-Code:https://n8.gay/
zbarimg -q static/qr.png
# -> QR-Code:https://n8.gay/
```

## Regenerating generated files

### Production site (`public/`)

Cloudflare Pages serves `public/` directly without running Hugo. Always rebuild cleanly before committing:

```sh
hugo --cleanDestinationDir --minify
```

### QR codes (`static/qr.svg`, `static/qr.png`)

`/qr` displays `static/qr.svg` full-width for scanning, and `static/qr.png` exists so it can be saved to a phone's camera roll for offline use.

Regenerate both if the URL changes:

```sh
qrencode -o static/qr.svg -t SVG -m 4 -l H "https://n8.gay/"
qrencode -o static/qr.png -t PNG -m 4 -l H -s 32 "https://n8.gay/"
```

`-m 4` adds the four-module quiet zone required by the spec, and `-l H` uses the highest error correction for glare and odd screen angles. Verify both files with `rsvg-convert` and `zbarimg` (above), then rebuild `public/`.

## Debugging

- **`localhost:1313` or `livereload.js` showing up in `git diff public/`:** `hugo server` wrote dev output into `public/`. Run `hugo --cleanDestinationDir --minify` (or `git checkout -- public` if you made no source edits) to restore production files.
- **New files invisible to `nix flake check`:** flakes only see tracked files. Stage new files with `git add` before running `nix flake check`.
- **Stale `.hugo_build.lock`:** safe to delete when no `hugo` process is running (it is gitignored).

## Getting help

Open an issue on [nateinaction/n8.gay](https://github.com/nateinaction/n8.gay/issues).
