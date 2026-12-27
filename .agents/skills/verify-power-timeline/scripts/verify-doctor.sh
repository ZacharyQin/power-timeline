#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"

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

echo "=== 2. Formal Effect Session & Edit-Hold Model Check (P1-P4) ==="
python3 "$ROOT/.agents/skills/verify-formal-effect-session/scripts/check_effect_session.py" --prove-ability-to-fail

echo "=== 3. Formal ViewState Navigation & Live-State Isolation Check (V1-V2) ==="
python3 "$ROOT/.agents/skills/verify-formal-effect-session/scripts/check_view_state.py" --prove-ability-to-fail

echo "=== 4. Formal Third-Party Hardware & QAM Geometry Verification (P1-P13) ==="
python3 "$ROOT/.agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py" --prove-ability-to-fail

if [ -n "${STEAM_CEF_URL:-}" ]; then
  echo "=== 5. Optional Live Steam CEF Target Check (${STEAM_CEF_URL}) ==="
  python3 - "${STEAM_CEF_URL%/}/json/list" << 'CEF_PY'
import json, sys, urllib.request
with urllib.request.urlopen(sys.argv[1], timeout=3) as resp:
    targets = json.loads(resp.read().decode("utf-8"))
for t in targets:
    if t.get("type") == "page":
        print(f"  - {t.get('title', '')} ({t.get('url', '')})")
CEF_PY
fi
