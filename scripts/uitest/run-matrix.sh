#!/bin/bash
# Matriz: N lenguajes × M modelos, una pasada por celda.
#
#   bash scripts/uitest/run-matrix.sh "rust node" \
#     "nvidia/nemotron-3-ultra-550b-a55b:free google/gemma-4-31b-it:free nvidia/nemotron-3-super-120b-a12b"
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1

LANGS="${1:-rust node}"
MODELS="${2:-nvidia/nemotron-3-ultra-550b-a55b:free google/gemma-4-31b-it:free nvidia/nemotron-3-super-120b-a12b}"
OUT=/tmp/opencode/matrix.txt
: > "$OUT"

for LANG in $LANGS; do
    case "$LANG" in
        real) SCENARIO=scripts/uitest/scenarios/real-venv.json; WS=/tmp/opencode/real-demo; PORT=9231 ;;
        node) SCENARIO=scripts/uitest/scenarios/node-stats.json; WS=/tmp/opencode/node-demo; PORT=9232 ;;
        rust) SCENARIO=scripts/uitest/scenarios/rust-stats.json; WS=/tmp/opencode/rust-demo; PORT=9233 ;;
        go)   SCENARIO=scripts/uitest/scenarios/go-stats.json;   WS=/tmp/opencode/go-demo;   PORT=9234 ;;
        *) echo "lenguaje desconocido: $LANG"; continue ;;
    esac
    echo "=== $LANG ($SCENARIO) ===" | tee -a "$OUT"
    PROFILE_DIR=/tmp/opencode/vscode-real
    EXT_DIR=/tmp/opencode/vscode-real/ext
    WORKSPACE=$WS
    CDP_PORT=$PORT
    export PROFILE_DIR EXT_DIR WORKSPACE CDP_PORT
    export SKIP_PROVIDER=1 GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs SEED_TXT=1
    timeout 120 bash scripts/uitest/env.sh up >/dev/null 2>&1 || {
        echo "  entorno FALLÓ" | tee -a "$OUT"
        continue
    }
    for M in $MODELS; do
        echo "--- $LANG × $M" | tee -a "$OUT"
        node scripts/uitest/verify-run.mjs --scenario "$SCENARIO" --runs 1 --port "$PORT" --model "$M" 2>&1 |
            grep -E "^RUN|^   ↳|PASS|FAIL" | tee -a "$OUT"
    done
done
echo "=== FIN MATRIZ ===" | tee -a "$OUT"
