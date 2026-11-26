{
  den.aspects.opencode.homeManager =
    { pkgs, ... }:
    {
      programs.opencode = {
        enable = true;
        # nixpkgs' pinned node_modules FOD hash is stale for 2.2.5; drop this
        # override once nixpkgs is bumped past it
        package = pkgs.opencode.overrideAttrs (old: {
          node_modules = old.node_modules.overrideAttrs {
            outputHash = "sha256-prx9dX7kUvs/E3zopkaPk5LXh3xJAy5sZeum/W8L7cA=";
          };
        });
      };
    };
}
