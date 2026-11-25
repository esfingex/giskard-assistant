#!/bin/bash
# Corre N pasadas de un modo (fake|real|node|rust|go) sobre el perfil que toque.
#
#   bash scripts/uitest/run-many.sh rust 3
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1

MODE="${1:-fake}"
RUNS="${2:-1}"

case "$MODE" in
    fake)
        SCENARIO=scripts/uitest/scenarios/venv-full-flow.json
        PROFILE_DIR=/tmp/opencode/vscode-x11
        EXT_DIR=/tmp/opencode/vscode-x11-ext
        WORKSPACE=/tmp/opencode/cassette-demo
        CDP_PORT=9224
        ;;
    real)
        SCENARIO=scripts/uitest/scenarios/real-venv.json
        PROFILE_DIR=/tmp/opencode/vscode-real
        EXT_DIR=/tmp/opencode/vscode-real/ext
        WORKSPACE=/tmp/opencode/real-demo
        CDP_PORT=9231
        export SKIP_PROVIDER=1 GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs
        ;;
    node)
        SCENARIO=scripts/uitest/scenarios/node-stats.json
        PROFILE_DIR=/tmp/opencode/vscode-real
        EXT_DIR=/tmp/opencode/vscode-real/ext
        WORKSPACE=/tmp/opencode/node-demo
        CDP_PORT=9232
        export SKIP_PROVIDER=1 GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs SEED_TXT=1
        ;;
    rust)
        SCENARIO=scripts/uitest/scenarios/rust-stats.json
        PROFILE_DIR=/tmp/opencode/vscode-real
        EXT_DIR=/tmp/opencode/vscode-real/ext
        WORKSPACE=/tmp/opencode/rust-demo
        CDP_PORT=9233
        export SKIP_PROVIDER=1 GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs SEED_TXT=1
        ;;
    go)
        SCENARIO=scripts/uitest/scenarios/go-stats.json
        PROFILE_DIR=/tmp/opencode/vscode-real
        EXT_DIR=/tmp/opencode/vscode-real/ext
        WORKSPACE=/tmp/opencode/go-demo
        CDP_PORT=9234
        export SKIP_PROVIDER=1 GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs SEED_TXT=1
        ;;
    fix)
        SCENARIO=scripts/uitest/scenarios/fix-broken-test.json
        PROFILE_DIR=/tmp/opencode/vscode-real
        EXT_DIR=/tmp/opencode/vscode-real/ext
        WORKSPACE=/tmp/opencode/fix-demo
        CDP_PORT=9235
        export SKIP_PROVIDER=1 GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs
        ;;
    diag)
        SCENARIO=scripts/uitest/scenarios/fix-static-error.json
        PROFILE_DIR=/tmp/opencode/vscode-real
        EXT_DIR=/tmp/opencode/vscode-real/ext
        WORKSPACE=/tmp/opencode/diag-demo
        CDP_PORT=9236
        export SKIP_PROVIDER=1 GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs
        ;;
    *)
        echo "modo desconocido: $MODE (fake|real|node|rust|go|fix|diag)"
        exit 2
        ;;
esac

export PROFILE_DIR EXT_DIR WORKSPACE CDP_PORT
echo "== entorno ($MODE, $RUNS pasada/s) =="
timeout 120 bash scripts/uitest/env.sh up | tail -3 || exit 1
echo "== verificación =="
node scripts/uitest/verify-run.mjs --scenario "$SCENARIO" --runs "$RUNS" --port "$CDP_PORT"
