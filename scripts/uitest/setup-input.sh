#!/bin/bash
# Instala y configura el input virtual (mouse + teclado) para el harness.
#
#   bash scripts/uitest/setup-input.sh
#
# Pide la contraseña de sudo UNA vez y hace todo:
#   1. instala ydotool (si falta)
#   2. regla udev con uaccess → tu usuario recibe ACL sobre /dev/uinput
#      (sin grupo, sin cerrar sesión)
#   3. carga el módulo uinput y aplica la regla
#   4. habilita y arranca ydotool como servicio de usuario
#   5. verifica con el doctor y prueba un movimiento de mouse
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SUDO=""
if [ "$(id -u)" -ne 0 ]; then
    if ! command -v sudo >/dev/null 2>&1; then
        echo "✖ necesitás sudo (o correr el script como root)" >&2
        exit 1
    fi
    echo "== pidiendo sudo (una vez) =="
    sudo -v
    SUDO="sudo"
fi

echo "== 1-3/5 pasos privilegiados (una sola contraseña) =="
if [ -z "$SUDO" ]; then
    # ya somos root
    PACMAN_PREFIX=""
else
    PACMAN_PREFIX="$SUDO"
fi

# Todo el trabajo con privilegios va en UNA invocación: un solo prompt.
CDIR="$ROOT/scripts/uitest"
$SUDO bash -s -- "$(command -v ydotool >/dev/null 2>&1 && echo installed || echo missing)" <<'EOS'
set -euo pipefail
STATE="$1"
if [ "$STATE" = "missing" ]; then
    if command -v pacman >/dev/null 2>&1; then
        pacman -S --needed --noconfirm ydotool
    elif command -v apt-get >/dev/null 2>&1; then
        apt-get update -qq
        apt-get install -y ydotool
    else
        echo "✖ no reconozco el gestor de paquetes; instalá ydotool a mano" >&2
        exit 1
    fi
else
    echo "   ydotool ya instalado"
fi

cat > /etc/udev/rules.d/60-uinput.rules <<'EOF'
# Giskard harness: permite al usuario de la sesión activa usar /dev/uinput
# vía ACL (uaccess). Evita depender del grupo 'input' y de re-login.
KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput", GROUP="input", MODE="0660"
EOF

modprobe uinput 2>/dev/null || echo "   (uinput ya cargado o sin módulo; /dev/uinput existe igual)"
udevadm control --reload-rules
udevadm trigger --subsystem-match=misc 2>/dev/null || udevadm trigger
EOS

echo "== 4/5 servicio de usuario =="
systemctl --user reset-failed ydotool 2>/dev/null || true
systemctl --user enable --now ydotool 2>/dev/null || true
sleep 1
if [ ! -S "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/.ydotool_socket" ]; then
    echo "   el servicio no dejó socket; probando arranque directo…"
    systemctl --user stop ydotool 2>/dev/null || true
    nohup ydotoold >/tmp/ydotoold.log 2>&1 &
    sleep 1
fi

echo "== 5/5 verificación =="
node "$ROOT/scripts/uitest/input-doctor.mjs" || true
if command -v ydotool >/dev/null 2>&1; then
    if ydotool mousemove 400 400 2>/dev/null; then
        echo "✔ ydotool responde (mouse movido a 400,400)"
    else
        echo "✖ ydotool no pudo conectar al socket"
        echo "  probá:  systemctl --user status ydotool"
        echo "  o:      sudo modprobe uinput && sudo udevadm trigger"
    fi
fi
