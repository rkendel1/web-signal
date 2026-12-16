#!/usr/bin/env bash
# Installs FeltKit with the --local browser-extension mode Signal is built with.
# Published @feltdb/feltkit 0.6.8 has no --local (see docs/FINDINGS.md, "FeltKit");
# this applies docs/feltkit-local-mode.patch to the FeltKit commit it was written
# against, packs it and installs it over the published one without touching package.json.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
git clone --quiet https://github.com/rkendel1/feltkit "$work/feltkit"
git -C "$work/feltkit" checkout --quiet c118cac
git -C "$work/feltkit" apply "$here/docs/feltkit-local-mode.patch"
(cd "$work/feltkit" && npm install --silent)
(cd "$work/feltkit/packages/sdk" && npm pack --silent --pack-destination "$work")
(cd "$here" && npm install --no-save "$work"/feltdb-feltkit-*.tgz)
echo "FeltKit with --local installed from $work"
