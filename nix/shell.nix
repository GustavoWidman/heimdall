{ fenix, bun2nix, ... }:
{
  perSystem =
    { pkgs, system, ... }:
    let
      toolchain = import ./toolchain.nix { inherit fenix pkgs; };
    in
    {
      devshells.default = {
        motd = "";
        packages = with pkgs; [
          toolchain
          bun
          sqlite
          watchexec
        ];
        commands = [
          {
            name = "demo";
            help = "serve heimdall over a made-up life at http://127.0.0.1:7979";
            command = ''
              set -eu
              cd "$PRJ_ROOT"
              cargo build --release
              cd web
              bun install --frozen-lockfile
              bun run build
              exec bun scripts/demo.ts "$@"
            '';
          }
          {
            name = "pictures";
            help = "build the server and the web app, then take the readme's pictures again";
            command = ''
              set -eu
              cd "$PRJ_ROOT"
              cargo build --release
              cd web
              bun install --frozen-lockfile
              bun run build
              bunx playwright install chromium
              bun scripts/pictures.ts
            '';
          }
          {
            name = "perf";
            help = "build the release server and the web app, then run web/scripts/perf.ts with the given flags";
            command = ''
              set -eu
              cd "$PRJ_ROOT"
              cargo build --release
              cd web
              bun run build
              bun scripts/perf.ts "$@"
            '';
          }
          {
            name = "lock-web";
            help = "regenerate web/.bun.nix from web/bun.lock";
            # bun2nix 2.1.2 refuses lockfileVersion 2, although the package layout it reads
            # is the same as in version 1.
            command = ''
              set -eu
              cd "$PRJ_ROOT/web"
              lock=$(mktemp)
              trap 'rm -f "$lock"' EXIT
              sed 's/"lockfileVersion": 2,/"lockfileVersion": 1,/' bun.lock > "$lock"
              ${bun2nix.packages.${system}.default}/bin/bun2nix --lock-file "$lock" --output-file .bun.nix
            '';
          }
          {
            name = "e2e";
            help = "build the server and the web app, then run the end-to-end suite on a phone and a desktop";
            # Playwright downloads its own browsers on first use, so this also runs where
            # nixpkgs has none. checks.heimdall-web-e2e is the same suite on Linux.
            command = ''
              set -eu
              cd "$PRJ_ROOT"
              cargo build --release
              cd web
              bun install --frozen-lockfile
              bun run build
              bunx playwright install chromium webkit
              bunx playwright test "$@"
            '';
          }
        ];
      };
    };
}
