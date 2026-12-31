#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
suite=${1:?Give an integration or Playground scenario file}
proof=$(mktemp -d "${TMPDIR:-/tmp}/verify-atlas.XXXXXXXX")
echo "Evidence in $proof"
for file in core/dist/index.js gateway/dist/cli/index.js interface/dist/index.html; do
  if [[ ! -r "$file" ]]; then
    echo "Missing $file. Run npm run build:integration or npm run playground:setup." >&2
    exit 1
  fi
done
export ATLAS_EVIDENCE="$proof"
node --test --test-isolation=none --test-reporter=tap --test-timeout=300000 \
  --test-name-pattern="${2:-.*}" "$suite" 2>&1 | tee "$proof/run.log"
if ! grep -qE '^# pass [1-9]' "$proof/run.log"; then
  echo "No scenario passed. Check the file and name pattern." >&2
  exit 1
fi
