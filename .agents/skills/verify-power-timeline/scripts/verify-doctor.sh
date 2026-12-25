#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
SDDEV="${DECK_DEV_BIN:-/home/Zachary/Documents/Code/Decky/deck-dev/scripts/deck-dev}"

if ! command -v node >/dev/null 2>&1; then
  for dir in "$HOME/.local/share/mise/shims" "$HOME/.local/share/fnm/aliases/default/bin" "$HOME/.nvm/versions/node"/*/bin "$HOME/.local/bin" "/usr/local/bin"; do
    if [ -x "$dir/node" ]; then
      export PATH="$dir:$PATH"
      break
    fi
  done
fi

echo "=== 1. Static UI Invariants ==="
node "$ROOT/.agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs"

echo "=== 1b. Formal Hardware & QAM Geometry Verification (P1-P11) ==="
python3 "$ROOT/.agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py"

echo "=== 2. Decky Plugin State ==="
"$SDDEV" plugin state --folder power-timeline --plugin "Power Timeline"

echo "=== 3. QAM State ==="
"$SDDEV" qam state

echo "=== 4. Fullpage Mounted Check ==="
if "$SDDEV" ui snapshot --surface steam --root-selector ".pt-fullpage" --limit 5 >/dev/null 2>&1; then
  echo "fullpage: mounted"
else
  echo "fullpage: not-mounted"
fi
