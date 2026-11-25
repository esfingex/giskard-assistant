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

echo "== 1/5 ydotool =="
if command -v ydotool >/dev/null 2>&1; then
    echo "   ya instalado: $(command -v ydotool)"
else
    if command -v pacman >/dev/null 2>&1; then
        $SUDO pacman -S --needed --noconfirm ydotool
    elif command -v apt-get >/dev/null 2>&1; then
        $SUDO apt-get update -qq
        $SUDO apt-get install -y ydotool
    else
        echo "✖ no reconozco el gestor de paquetes; instalá ydotool a mano" >&2
        exit 1
    fi
fi

echo "== 2/5 regla udev (uaccess) =="
$SUDO tee /etc/udev/rules.d/60-uinput.rules >/dev/null <<'EOF'
# Giskard harness: permite al usuario de la sesión activa usar /dev/uinput
# vía ACL (uaccess). Evita depender del grupo 'input' y de re-login.
KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput", GROUP="input", MODE="0660"
EOF

echo "== 3/5 módulo + aplicar =="
$SUDO modprobe uinput || true
$SUDO udevadm control --reload-rules
$SUDO udevadm trigger --subsystem-match=misc || $SUDO udevadm trigger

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
