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

        # Copies only the satellite's scripts, so other edits don't rerun this.
        simulation = pkgs.runCommand "simulation-tests" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
          cp ${./assets/satellite}/*.js .
          node --test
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
              pkgs.nodejs # runs the satellite simulation's tests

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
