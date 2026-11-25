#!/bin/bash
# Input virtual REAL en Wayland (ratón + teclado) para pruebas de caja negra.
#
# Requiere sudo (una sola vez). Instala ydotool y habilita /dev/uinput para tu
# usuario mediante una regla udev; después `ydotoold` corre como usuario.
#
# El harness principal (CDP) NO necesita esto: los eventos Input.* entran por
# DevTools. ydotool es para manejar OTRAS apps del escritorio (diálogos nativos,
# un navegador, etc.).
set -euo pipefail

echo "== 1/4 instalando ydotool =="
sudo pacman -S --needed --noconfirm ydotool

echo "== 2/4 regla udev para /dev/uinput =="
sudo tee /etc/udev/rules.d/60-uinput.rules >/dev/null <<'EOF'
KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"
EOF

echo "== 3/4 grupo input =="
sudo usermod -aG input "$USER"

echo "== 4/4 cargar módulo y aplicar =="
sudo modprobe uinput
sudo udevadm control --reload-rules && sudo udevadm trigger

cat <<'EOF'

Listo. Cerrá sesión y volvé a entrar (para tomar el grupo 'input').

Después:
  systemctl --user enable --now ydotool.service   # si el paquete trae la unit
  # o:  ydotoold &
  ydotool mousemove 400 300
  ydotool click 0xC0        # click izquierdo
  ydotool type "hola"

El runner del repo lo detecta solo:
  node scripts/uitest/os-input.mjs click 400 300
  node scripts/uitest/os-input.mjs type "hola"
  node scripts/uitest/os-input.mjs key ctrl+shift+p
EOF
