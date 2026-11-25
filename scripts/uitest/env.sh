#!/bin/bash
# Entorno de prueba para las tareas de la extensión (ventana real + proveedor).
#
#   bash scripts/uitest/env.sh up        # levanta todo y deja el chat abierto
#   bash scripts/uitest/env.sh down      # cierra ventana y proveedor
#   bash scripts/uitest/env.sh status    # qué está corriendo
#
# Variables:
#   PROFILE_DIR   (default /tmp/opencode/vscode-x11)
#   EXT_DIR       (default /tmp/opencode/vscode-x11-ext)
#   WORKSPACE     (default /tmp/opencode/cassette-demo)
#   CDP_PORT      (default 9224)
#   PROVIDER_PORT (default 4010)
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROFILE_DIR="${PROFILE_DIR:-/tmp/opencode/vscode-x11}"
EXT_DIR="${EXT_DIR:-/tmp/opencode/vscode-x11-ext}"
WORKSPACE="${WORKSPACE:-/tmp/opencode/cassette-demo}"
CDP_PORT="${CDP_PORT:-9224}"
PROVIDER_PORT="${PROVIDER_PORT:-4010}"
CASSETTE_DIR="${CASSETTE_DIR:-/tmp/opencode/tmpcass}"
LOG=/tmp/opencode/uitest-env.log
: > "$LOG"

say() { echo "[env] $*" | tee -a "$LOG"; }

down() {
    # cierra SOLO la instancia del harness (perfil propio)
    pkill -f "user-data-dir=${PROFILE_DIR}" 2>/dev/null
    pkill -f "fake-provider[.]mjs" 2>/dev/null
    sleep 2
    say "ventana y proveedor cerrados"
}

status() {
    local win cdp prov
    win=$(export DISPLAY=:0; xdotool search --onlyvisible --name "cassette-demo" 2>/dev/null | head -1)
    cdp=$(curl -s -m 2 "http://127.0.0.1:${CDP_PORT}/json/version" >/dev/null 2>&1 && echo ok || echo no)
    prov=$(curl -s -m 2 "http://127.0.0.1:${PROVIDER_PORT}/v1/models" >/dev/null 2>&1 && echo ok || echo no)
    say "ventana=${win:-no} cdp=${cdp} proveedor=${prov} workspace=${WORKSPACE}"
}

up() {
    down
    say "preparando workspace ${WORKSPACE}"
    mkdir -p "$WORKSPACE"
    if [ ! -f "$WORKSPACE/vademecum_2013.pdf" ]; then
        python3 - "$WORKSPACE/vademecum_2013.pdf" <<'PY'
import sys
# PDF mínimo de 2 páginas con texto (sin dependencias)
def build(path):
    pages = ["VADEMECUM 2013\nParacetamol 500 mg", "Capitulo 2\nAmoxicilina 500 mg"]
    objs, page_ids, content_ids = {}, [], []
    for i in range(len(pages)):
        page_ids.append(4 + i * 2)
        content_ids.append(5 + i * 2)
    objs[1] = b"<< /Type /Catalog /Pages 2 0 R >>"
    objs[2] = b"<< /Type /Pages /Kids [" + b" ".join(b"%d 0 R" % p for p in page_ids) + b"] /Count %d >>" % len(pages)
    objs[3] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    for i, text in enumerate(pages):
        objs[page_ids[i]] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
                             b"/Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>" % content_ids[i])
        lines, y = [], 780
        for line in text.split("\n"):
            safe = line.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")
            lines.append(b"BT /F1 12 Tf 56 %d Td (%s) Tj ET" % (y, safe.encode("latin-1", "replace")))
            y -= 18
        stream = b"\n".join(lines)
        objs[content_ids[i]] = b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"
    out, offs = bytearray(b"%PDF-1.4\n"), {}
    for n in sorted(objs):
        offs[n] = len(out)
        out += b"%d 0 obj\n" % n + objs[n] + b"\nendobj\n"
    xref = len(out)
    mx = max(objs)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (mx + 1)
    for n in range(1, mx + 1):
        out += (b"%010d 00000 n \n" % offs[n]) if n in offs else b"0000000000 65535 f \n"
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (mx + 1, xref)
    open(path, "wb").write(bytes(out))
build(sys.argv[1])
PY
    fi
    say "limpiando artefactos"
    rm -rf "$WORKSPACE/.venv" "$WORKSPACE/venv"
    rm -f "$WORKSPACE"/*.txt "$WORKSPACE"/pdf_to_*.py

    say "arrancando proveedor falso (full-flow) en :${PROVIDER_PORT}"
    mkdir -p "$CASSETTE_DIR"
    setsid node "$ROOT/scripts/uitest/fake-provider.mjs" --record --full-flow \
        --dir "$CASSETTE_DIR" --port "$PROVIDER_PORT" \
        < /dev/null > /tmp/opencode/uitest-provider.log 2>&1 &
    disown || true
    sleep 2
    if ! curl -s -m 3 "http://127.0.0.1:${PROVIDER_PORT}/v1/models" >/dev/null; then
        say "ERROR: el proveedor no respondió"
        return 1
    fi

    say "lanzando VS Code (perfil del harness)"
    export DISPLAY=:0
    # lock viejo tras un kill -9: VS Code se queda esperando el Singleton
    rm -f "$PROFILE_DIR"/Singleton* 2>/dev/null
    setsid code \
        --user-data-dir="$PROFILE_DIR" \
        --extensions-dir="$EXT_DIR" \
        --ozone-platform=x11 \
        --disable-workspace-trust \
        --remote-debugging-port="$CDP_PORT" \
        --new-window "$WORKSPACE" \
        < /dev/null > /tmp/opencode/uitest-vscode.log 2>&1 &
    disown || true
    sleep 24

    local W
    W=$(xdotool search --onlyvisible --name "cassette-demo" 2>/dev/null | head -1)
    [ -z "$W" ] && W=$(xdotool search --onlyvisible --class "Code" 2>/dev/null | head -1)
    if [ -z "$W" ]; then
        say "ERROR: no encontré la ventana"
        return 1
    fi
    echo "$W" > /tmp/opencode/uitest-wid
    xdotool windowsize "$W" 1400 900 2>/dev/null
    xdotool windowmove "$W" 4000 700 2>/dev/null
    xdotool windowraise "$W" 2>/dev/null
    say "ventana=$W (1400x900 en 4000,700)"

    say "abriendo el chat por CDP (sin tocar el foco del operador)"
    (cd "$ROOT" && CDP_PORT="$CDP_PORT" node scripts/uitest/keys.mjs palette \
        "Giskard Assistant: Focus on Giskard Assistant Chat View" >/dev/null 2>&1)
    sleep 4

    if CDP_PORT="$CDP_PORT" node -e '
        const r = await fetch(`http://127.0.0.1:${process.env.CDP_PORT}/json/list`);
        const t = await r.json();
        const f = t.filter((x) => x.type === "iframe");
        if (!f.length) process.exit(1);
        for (const x of f) {
            const ws = new WebSocket(x.webSocketDebuggerUrl);
            const ok = await new Promise((res) => {
                ws.addEventListener("open", () => ws.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{expression:`!!document.querySelector("#active-frame")`,returnByValue:true}})));
                ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id===1) res(Boolean(m.result?.result?.value)); });
                setTimeout(() => res(false), 2000);
            });
            ws.close();
            if (ok) process.exit(0);
        }
        process.exit(1);
    ' 2>/dev/null; then
        say "chat listo"
    else
        say "aviso: no pude confirmar el webview del chat"
    fi

    status
    say "listo. Corré:  npm run ui:verify -- --scenario scripts/uitest/scenarios/venv-full-flow.json --runs 1 --port ${CDP_PORT}"
}

case "${1:-}" in
    up) up ;;
    down) down ;;
    status) status ;;
    *) echo "uso: $0 up|down|status"; exit 2 ;;
esac
