#!/bin/bash
# Demo de punta a punta: levanta el entorno y corre una verificación.
#
#   npm run ui:demo                 # escenario fake (determinista)
#   npm run ui:demo -- real         # escenario con modelo real (tu perfil)
#
# Deja el reporte en .planning/uitest-reports/ y devuelve el veredicto.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1

MODE="${1:-fake}"

if [ "$MODE" = "real" ]; then
    SCENARIO=scripts/uitest/scenarios/real-venv.json
    PROFILE_DIR=/tmp/opencode/vscode-real
    EXT_DIR=/tmp/opencode/vscode-real/ext
    WORKSPACE=/tmp/opencode/real-demo
    CDP_PORT=9231
    # conexión real: no arrancamos proveedor falso
    export SKIP_PROVIDER=1
    export GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs
elif [ "$MODE" = "node" ]; then
    SCENARIO=scripts/uitest/scenarios/node-stats.json
    PROFILE_DIR=/tmp/opencode/vscode-real
    EXT_DIR=/tmp/opencode/vscode-real/ext
    WORKSPACE=/tmp/opencode/node-demo
    CDP_PORT=9232
    export SKIP_PROVIDER=1
    export GISKARD_LOG_ROOT=/tmp/opencode/vscode-real/logs
    export SEED_TXT=1
else
    SCENARIO=scripts/uitest/scenarios/venv-full-flow.json
fi

export PROFILE_DIR EXT_DIR WORKSPACE CDP_PORT

echo "== entorno ($MODE) =="
timeout 120 bash scripts/uitest/env.sh up | tail -4
echo
echo "== verificación =="
node scripts/uitest/verify-run.mjs --scenario "$SCENARIO" --runs 1 --port "${CDP_PORT:-9224}" | tail -6
