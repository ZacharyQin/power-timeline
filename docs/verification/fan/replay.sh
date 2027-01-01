#!/usr/bin/env bash
# Compile an owned copy and replay only the native fan takeover regression.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)
if [[ $EUID == 0 || $(uname -s) != Linux ]]; then
    echo 'The fan replay requires unprivileged Linux with bubblewrap.' >&2
    exit 2
fi
sqlite_lib=$(python3 "$root/scripts/system_sqlite.py")
sqlite_dir=$(dirname -- "$sqlite_lib")
work=$(mktemp -d -t power-fan-replay.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/core" "$work/fixture"
cp "$root/backend-rs/Cargo.toml" "$root/backend-rs/Cargo.lock" "$root/backend-rs/build.rs" "$work/core/"
cp -R "$root/backend-rs/src" "$work/core/"
mkdir -p "$work/tests/fixtures"
cp -R "$root/tests/fixtures/devices" "$work/tests/fixtures/"
(
    cd "$work/core"
    export CARGO_TARGET_DIR="$work/target"
    export SQLITE3_LIB_DIR="$sqlite_dir"
    export SQLITE3_STATIC=0
    export PKG_CONFIG_LIBDIR="$sqlite_dir/no-host-pkgconfig"
    if [[ -n "${POWER_RUSTC:-}" ]]; then
        export RUSTC="$POWER_RUSTC"
    fi
    cargo test --lib --features fixture --locked --no-run --message-format=json
) > "$work/build.jsonl"
binary=$(python3 - "$work/build.jsonl" <<'PYEOF'
import json
import sys
with open(sys.argv[1]) as messages:
    binaries = [m['executable'] for m in map(json.loads, messages)
                if m['reason'] == 'compiler-artifact' and m['profile']['test'] and m.get('executable')]
if len(binaries) != 1:
    raise SystemExit('Expected exactly one native test executable')
print(binaries[0])
PYEOF
)
mounts=(--ro-bind /usr /usr)
for dir in /bin /lib /lib64; do
    if [[ -L $dir ]]; then
        mounts+=(--symlink "$(readlink "$dir")" "$dir")
    elif [[ -d $dir ]]; then
        mounts+=(--ro-bind "$dir" "$dir")
    fi
done
for cand in /usr/lib/libsqlite3.so.0 /usr/lib/x86_64-linux-gnu/libsqlite3.so.0 /usr/lib64/libsqlite3.so.0; do
    if [[ -e $cand ]]; then
        mounts+=(--ro-bind "$sqlite_lib" "$(readlink -f "$cand")")
        break
    fi
done
bwrap --unshare-user --unshare-pid --unshare-net --unshare-ipc --unshare-uts \
      --die-with-parent --new-session "${mounts[@]}" --proc /proc --remount-ro /proc \
      --dev /dev --remount-ro /dev --bind "$work/fixture" /fixture --ro-bind "$binary" /replay \
      --chdir /fixture --remount-ro / --clearenv --setenv LANG C.UTF-8 \
      /replay --exact controller_native_tests::fan_late_manual_target_wins_even_if_it_equals_maximum --nocapture
