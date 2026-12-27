# Contributing

## Local setup

Install [Nix](https://nixos.org/download) and [direnv](https://direnv.net). Hugo, git hooks, and the QR tooling all come from `flake.nix`.

```sh
git clone git@github.com:nateinaction/n8.gay.git
cd n8.gay
direnv allow          # enters the dev shell and installs git hooks
hugo server           # live preview at http://localhost:1313
```

Without direnv, run `nix develop` to enter the same shell manually.

## Testing and verification

Run the full check suite (formatting, config checks, workflow lints, spellcheck, satellite simulation):

```sh
nix flake check
```

To run only the satellite simulation's tests:

```sh
node --test "assets/satellite/*.test.js"
```

They cover `simulation.js`, not the page. One of them compares a whole flight with a recording, so it fails on any change to how the satellite flies.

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
