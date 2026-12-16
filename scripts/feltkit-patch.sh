#!/usr/bin/env bash
# Installs FeltKit with network rulesets for the browser-extension target (extension/rules/*.json →
# declarativeNetRequest), which Signal's ad and tracker blocking needs, and the --version option fix.
# Published @feltdb/feltkit 0.6.8 has neither (see docs/FINDINGS.md); this applies
# docs/feltkit-network-rules.patch to the FeltKit commit it was written against, packs it and
# installs it over the published one without touching package.json.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
git clone --quiet https://github.com/rkendel1/feltkit "$work/feltkit"
git -C "$work/feltkit" checkout --quiet c118cac
git -C "$work/feltkit" apply "$here/docs/feltkit-network-rules.patch"
(cd "$work/feltkit" && npm install --silent)
(cd "$work/feltkit/packages/sdk" && npm pack --silent --pack-destination "$work")
(cd "$here" && npm install --no-save "$work"/feltdb-feltkit-*.tgz)
echo "FeltKit with network rulesets installed from $work"
