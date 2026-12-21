{
  description = "Interleaf — plain-text Bible study format (.leaf), offline CLI, Bubbletea TUI, and stdio MCP server";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      releaseVersion = "0.6.0";

      # Prebuilt static (CGO_ENABLED=0) leaf binaries from GitHub Releases, kept in
      # sync with release checksums.txt via `mise run sync:flake` and verified by
      # `mise run check:registries`.
      sources = {
        aarch64-darwin = {
          asset = "leaf_darwin_arm64.tar.gz";
          hash = "sha256-WoXTCY7ueFUzipg8YIXmjCV92mOi7JQqfe5rWth0IHE=";
        };
        x86_64-darwin = {
          asset = "leaf_darwin_amd64.tar.gz";
          hash = "sha256-PlXT/VjFtj3V8ynopS2mqx6yrnCNFjptAoqcK7DxqpA=";
        };
        aarch64-linux = {
          asset = "leaf_linux_arm64.tar.gz";
          hash = "sha256-62aMogHMo6RdxHihN1MDACrsg8f89eaX5PwROtlo0EU=";
        };
        x86_64-linux = {
          asset = "leaf_linux_amd64.tar.gz";
          hash = "sha256-UBPzfczOYGPPWK9mqyF/dC24G6Y1A/K7tH3OY7p1QsE=";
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

      mkLeaf =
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
            install -m 755 leaf "$out/bin/leaf"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Interleaf offline CLI, Bubbletea TUI, and stdio MCP server for plain-text .leaf Bible study files";
            homepage = "https://interleaf.bible";
            changelog = "https://github.com/dpshde/interleaf/releases/tag/v${releaseVersion}";
            license = licenses.mit;
            mainProgram = "leaf";
            platforms = builtins.attrNames sources;
          };
        };
    in
    {
      packages = forAllSystems (
        pkgs:
        let
          leaf = mkLeaf pkgs;
        in
        {
          inherit leaf;
          default = leaf;
        }
      );

      apps = forAllSystems (pkgs: {
        default = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.leaf}/bin/leaf";
          meta.description = "Run the Interleaf leaf CLI/TUI/MCP binary";
        };
      });

      overlays.default = final: _prev: {
        interleaf = mkLeaf final;
      };
    };
}
