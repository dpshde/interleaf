{
  description = "Interleaf — plain-text Bible study format (.leaf), offline CLI, Bubbletea TUI, and stdio MCP server";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      releaseVersion = "0.6.1";

      # Prebuilt static (CGO_ENABLED=0) interleaf binaries from GitHub Releases, kept in
      # sync with release checksums.txt via `mise run sync:flake` and verified by
      # `mise run check:registries`.
      sources = {
        aarch64-darwin = {
          asset = "interleaf_darwin_arm64.tar.gz";
          hash = "sha256-BMXwxMzwZC0hjBBElrvOqHWEaP0sSV+M1lXQWw47keM=";
        };
        x86_64-darwin = {
          asset = "interleaf_darwin_amd64.tar.gz";
          hash = "sha256-gl6Eh6UnYMHxQiNDYRval87mrwXVYGMes0vSpEkwhdE=";
        };
        aarch64-linux = {
          asset = "interleaf_linux_arm64.tar.gz";
          hash = "sha256-qJcxmkblkuPn5segkN7OozHYaOgtGVL9YB6FOKnQECg=";
        };
        x86_64-linux = {
          asset = "interleaf_linux_amd64.tar.gz";
          hash = "sha256-bfGxg4D/m/ziCJMLelfFGmXHjrsO5bC2O3wWwmAj4gI=";
        };
      };

      # nixpkgs-unstable (26.11+) dropped x86_64-darwin; keep x86_64-darwin in
      # `sources` so overlays on older nixpkgs (e.g. 26.05-darwin) still work.
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      mkInterleaf =
        pkgs:
        let
          system = pkgs.stdenv.hostPlatform.system;
          source =
            sources.${system}
              or (throw "interleaf: unsupported Nix system '${system}' (supported: ${builtins.concatStringsSep ", " systems})");
        in
        pkgs.stdenvNoCC.mkDerivation {
          pname = "interleaf";
          version = releaseVersion;

          src = pkgs.fetchurl {
            url = "https://github.com/dpshde/interleaf/releases/download/v${releaseVersion}/${source.asset}";
            inherit (source) hash;
          };

          dontConfigure = true;
          dontBuild = true;
          dontFixup = true;

          unpackPhase = ''
            runHook preUnpack
            tar -xzf "$src"
            runHook postUnpack
          '';

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/bin"
            install -m 755 interleaf "$out/bin/interleaf"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Interleaf offline CLI, Bubbletea TUI, and stdio MCP server for plain-text .leaf Bible study files";
            homepage = "https://interleaf.bible";
            changelog = "https://github.com/dpshde/interleaf/releases/tag/v${releaseVersion}";
            license = licenses.mit;
            mainProgram = "interleaf";
            platforms = builtins.attrNames sources;
          };
        };
    in
    {
      packages = forAllSystems (
        pkgs:
        let
          interleaf = mkInterleaf pkgs;
        in
        {
          inherit interleaf;
          default = interleaf;
        }
      );

      apps = forAllSystems (pkgs: {
        default = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.interleaf}/bin/interleaf";
          meta.description = "Run the Interleaf CLI/TUI/MCP binary";
        };
      });

      overlays.default = final: _prev: {
        interleaf = mkInterleaf final;
      };
    };
}
