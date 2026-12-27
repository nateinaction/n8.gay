# Deployment

## Where it runs

Cloudflare Pages hosts `https://n8.gay/` directly from the committed `public/` directory on the `main` branch. Cloudflare Pages does not run Hugo.

## Credentials

- **Cloudflare Pages GitHub integration:** watches `main` and publishes `public/` on every push. Managed in the Cloudflare Pages dashboard.
- **`GITHUB_TOKEN` (GitHub Actions):** used by the `release` job in `.github/workflows/ci.yaml` (with `contents: write`) to push semantic version tags and create GitHub Releases.

## State

- All site source and rendered static assets live in this git repository. There is no server-side database.
- The only client-side state is the visitor's star-brightness setting, stored in browser `localStorage` by `static/sky.js`.

## Rollout

1. Make source changes on a feature branch.
2. Rebuild `public/` cleanly so removed pages do not linger and livereload output from `hugo server` is replaced:

   ```sh
   hugo --cleanDestinationDir --minify
   ```

3. Run `nix flake check` to verify formatting, lints, and config checks.
4. Commit the source changes and `public/` together using a conventional commit message, open a pull request with a conventional title, and squash merge to `main` once CI passes.
5. Cloudflare Pages automatically publishes `public/` from `main`, and the `release` job tags any releasable commits (`feat`, `fix`, `revert`).

## Rollback

- **Git rollback (preferred):** revert the squash-merge commit on `main` via a pull request (using `revert: ...`), which restores the prior `public/` tree and redeploys automatically.
- **Immediate rollback:** promote a previous deployment in the Cloudflare Pages dashboard while preparing the git revert.

## CI configuration

- `.github/workflows/ci.yaml`: `lint` (`gitleaks` commit scan + `checks.x86_64-linux.pre-commit`), `check` (`nix flake check`), and `release` (`semantic-release` on `main`).
- `.github/workflows/pr-title.yaml`: validates PR titles with `cocogitto` (`cog verify`).
- `.releaserc.json`: `semantic-release` configuration.
- `flake.nix`: single source of truth for dev-shell packages, git hooks, and `checks` (`pre-commit`, `simulation`, `frontend`, `site`).
