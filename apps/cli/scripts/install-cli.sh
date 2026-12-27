#!/bin/sh
# Installs the `noticas` CLI from this repository into ~/.cargo/bin, which is what the Noticas MCP connector and the
# terminal run. With two commits (FROM TO) it only installs when that range changed Rust code or embedded assets, and
# does so in the background, as the git hooks in .githooks call it; with none it installs now, in the foreground.
set -eu
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$root"

if [ $# -eq 2 ]; then
  [ "$(git symbolic-ref --quiet --short HEAD || true)" = main ] || exit 0
  git rev-parse --quiet --verify "$1^{commit}" >/dev/null || exit 0
  git diff --quiet "$1" "$2" -- crates Cargo.toml Cargo.lock VERSION packages/core/src/starter.json packages/core/src/starter-daisies.jpg packages/board/tests/sample-board.json && exit 0
  log="$(git rev-parse --git-dir)/noticas-cli-install.log"
  echo "noticas: Rust code changed, reinstalling the CLI in the background (log: $log)"
  # flock makes a second install wait for the first instead of racing it.
  nohup flock "$log.lock" cargo install --path crates/noticas-cli --locked --quiet >"$log" 2>&1 </dev/null &
  exit 0
fi

cargo install --path crates/noticas-cli --locked
