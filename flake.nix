{
  description = "Toolchain for n8.gay, a Hugo site";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    git-hooks = {
      url = "github:cachix/git-hooks.nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      nixpkgs,
      git-hooks,
      ...
    }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      # One definition: the dev shell installs these as git hooks, and
      # `checks.pre-commit` runs them over the whole tree. `withGit` adds the
      # hooks that need a real repository, which the check sandbox lacks.
      hooksFor =
        pkgs:
        { withGit }:
        let
          # `public/` holds Hugo's committed minified build output, so text
          # fixers and spellcheck skip it.
          publicExclude = [ "^public/" ];
          shared = {
            # The default stages include pre-push, where a fixer would rewrite
            # files mid-push.
            trim-trailing-whitespace = {
              enable = true;
              stages = [ "pre-commit" ];
              excludes = publicExclude;
            };
            end-of-file-fixer = {
              enable = true;
              excludes = publicExclude;
            };
            mixed-line-endings = {
              enable = true;
              excludes = publicExclude;
            };
            check-yaml.enable = true;
            check-json.enable = true;
            check-toml.enable = true;
            check-merge-conflicts.enable = true;
            check-case-conflicts.enable = true;
            check-symlinks.enable = true;
            detect-private-keys.enable = true;
            check-added-large-files = {
              enable = true;
              stages = [ "pre-commit" ];
            };
            destroyed-symlinks = {
              enable = true;
              name = "detect destroyed symlinks";
              entry = "${pkgs.python3Packages.pre-commit-hooks}/bin/destroyed-symlinks";
              types = [ "file" ];
            };
            shellcheck = {
              enable = true;
              excludes = [ "^\\.envrc$" ]; # direnv syntax
            };
            actionlint.enable = true;
            zizmor = {
              enable = true;
              args = [ "--offline" ];
            };
            nixfmt.enable = true;
            statix.enable = true;
            deadnix.enable = true;
            typos = {
              enable = true;
              excludes = publicExclude;
            };
            taplo.enable = true;
            oxfmt = {
              enable = true;
              stages = [ "pre-commit" ];
              excludes = publicExclude;
            };
            oxlint = {
              enable = true;
              excludes = publicExclude;
              extraPackages = [ pkgs.tsgolint ];
              settings = {
                typeAware = true;
                typeCheck = true;
                denyWarnings = true;
                reportUnusedDisableDirectivesSeverity = "error";
                tsconfig = "tsconfig.json";
                configPath = ".oxlintrc.json";
              };
            };
            rumdl = {
              enable = true;
              name = "rumdl";
              entry = "${pkgs.rumdl}/bin/rumdl check --no-cache";
              types = [ "markdown" ];
              excludes = publicExclude;
            };
          };
          gitOnly = {
            no-commit-to-branch = {
              enable = true;
              settings.branch = [ "main" ];
            };
            gitleaks.enable = true;
            # The release job reads conventional commit subjects.
            conventional-commit = {
              enable = true;
              name = "conventional commit";
              entry = "${pkgs.cocogitto}/bin/cog verify --ignore-merge-commits --ignore-fixup-commits --file";
              stages = [ "commit-msg" ];
              always_run = true;
            };
          };
        in
        git-hooks.lib.${pkgs.stdenv.hostPlatform.system}.run {
          src = ./.;
          default_stages = [ "pre-commit" ];
          hooks = shared // nixpkgs.lib.optionalAttrs withGit gitOnly;
        };
    in
    {
      checks = forAll (pkgs: {
        pre-commit = hooksFor pkgs { withGit = false; };

        satellite =
          let
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./assets/satellite
                ./tests/imports.test.ts
                ./tests/node.d.ts
                ./tests/site.test.ts
                ./tests/sky.test.ts
                ./tsconfig.app.json
                ./tsconfig.core.json
                ./tsconfig.json
              ];
            };
          in
          pkgs.runCommand "satellite-tests"
            {
              nativeBuildInputs = [
                pkgs.nodejs
                pkgs.typescript
              ];
            }
            ''
              cd ${src}
              # Hugo and Node.js strip the types without checking them.
              # Check pure core without DOM/Node, production without Node, then tests too.
              tsc --project tsconfig.core.json
              tsc --project tsconfig.app.json
              tsc --project tsconfig.json
              node --test "assets/satellite/**/*.test.ts" tests/imports.test.ts
              touch $out
            '';

        sky =
          let
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./static/sky.js
                ./tests/sky.test.ts
              ];
            };
          in
          pkgs.runCommand "sky-tests" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
            node --test ${src}/tests/sky.test.ts
            touch $out
          '';

        site =
          let
            isTestFile = file: file.hasExt "test.ts" || file.hasExt "fixtures.json";
            siteAssets = pkgs.lib.fileset.difference ./assets (pkgs.lib.fileset.fileFilter isTestFile ./assets);
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./config.toml
                siteAssets
                ./content
                ./data
                ./layouts
                ./public
                ./static
                ./tests/site.test.ts
                ./tsconfig.json # Hugo's js.Build reads it, and it changes the output
              ];
            };
          in
          pkgs.runCommand "site-tests"
            {
              nativeBuildInputs = [
                pkgs.hugo
                pkgs.nodejs
              ];
            }
            ''
              cp -r ${src} "$TMPDIR/src"
              chmod -R u+w "$TMPDIR/src"
              hugo --source "$TMPDIR/src" --destination "$TMPDIR/site" --cacheDir "$TMPDIR/hugo-cache" --noBuildLock --minify
              SITE_DIR="$TMPDIR/site" node --test "$TMPDIR/src/tests/site.test.ts"

              # Cloudflare serves the committed public/, so it has to match this
              # build. Resized images are compared by name only: the name hashes
              # their source and settings, and the bytes may vary by platform.
              cd "$TMPDIR"
              (cd site && find . -type f | sort) > built-files
              (cd src/public && find . -type f | sort) > committed-files
              if ! diff committed-files built-files || ! diff -r -x '*_hu_*' src/public site; then
                echo "public/ is out of date. Run: hugo --cleanDestinationDir --minify" >&2
                exit 1
              fi
              touch $out
            '';
      });

      formatter = forAll (pkgs: pkgs.nixfmt);

      devShells = forAll (
        pkgs:
        let
          hooks = hooksFor pkgs { withGit = true; };
        in
        {
          default = pkgs.mkShell {
            packages = hooks.enabledPackages ++ [
              pkgs.cocogitto
              pkgs.gitleaks
              pkgs.hugo
              pkgs.nodejs # runs the satellite, sky, and site tests
              pkgs.oxfmt # formats JS and TS
              pkgs.oxlint # lints JS and TS
              pkgs.rumdl # lints Markdown
              pkgs.tsgolint # type-aware backend for oxlint
              pkgs.typescript # checks the satellite's types

              # QR code for the site, plus the tools to prove it decodes to what
              # we think it does. See docs/contributing.md: a QR nobody can scan
              # is worse than no QR, and you cannot tell by looking at it.
              pkgs.qrencode
              pkgs.librsvg # rsvg-convert, to rasterize the SVG for decoding
              pkgs.zbar # zbarimg, to read the code back
            ];
            # CI runs the checks itself; don't write hooks into its checkout.
            shellHook = ''
              if [ -z "''${CI:-}" ]; then
                ${hooks.shellHook}
                echo "$(hugo version | cut -d'+' -f1): n8.gay"
                echo "  hugo server                           live preview at http://localhost:1313"
                echo "  hugo --cleanDestinationDir --minify   build into public/"
                echo ""
                echo "Cloudflare Pages serves the committed public/ directory and does"
                echo "NOT run Hugo, so public/ must be rebuilt and committed to deploy."
              fi
            '';
          };
        }
      );
    };
}
