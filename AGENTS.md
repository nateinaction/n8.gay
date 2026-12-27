# n8.gay

Personal site built with Hugo (custom templates, no theme) and served by Cloudflare Pages directly from the committed `public/` directory.

## Commands

- `nix develop` (or `direnv allow`): enter the dev shell and install git hooks.
- `hugo server`: live preview at `http://localhost:1313`.
- `hugo --cleanDestinationDir --minify`: rebuild `public/` for production.
- `nix flake check`: run the full check suite (pre-commit hooks, satellite types and tests, sky and site output tests) locally.

## Conventions and traps

- **Rebuild and commit `public/` with every site change.** Cloudflare Pages serves `public/` verbatim and never runs Hugo. Always run `hugo --cleanDestinationDir --minify` before committing so removed outputs do not linger and `hugo server` livereload URLs (`localhost:1313`) never enter `public/`. `nix flake check` fails when `public/` is stale.
- **Verify regenerated QR codes by decoding them.** After any URL change, regenerate `static/qr.svg` and `static/qr.png` and decode both with `rsvg-convert` and `zbarimg` before rebuilding `public/`.
- **Satellite modules have a fixed import direction.** `tests/imports.test.js` holds the rules for `assets/satellite/`. Import another module only through its `index.ts`.
- **`data/work.toml` counts are manual.** Update project and PR counts by hand when changing that section.
- **Conventional commits and PR titles.** `cog` checks commit messages locally and PR titles in CI; squash merges feed `semantic-release`. Work on a feature branch (`main` is guarded).

## Docs

- [docs/deployment.md](docs/deployment.md): read when deploying, rolling back, or changing Cloudflare Pages, release, or CI settings.
- [docs/contributing.md](docs/contributing.md): read when setting up local development, regenerating QR codes, or troubleshooting Hugo builds.
