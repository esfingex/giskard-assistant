#!/usr/bin/env python3
"""
Cursor fantasma para el harness (X11/XWayland).

Dibuja una flecha brillante en una ventana override-redirect, sin bordes y
click-through (shape input vacío), que se mueve por socket Unix. El cursor real
del operador no se toca: este es un segundo puntero VISUAL.

    python3 scripts/uitest/ghost-cursor.py /tmp/giskard-ghost.sock &
    node scripts/uitest/ghost.mjs move 800 400
    node scripts/uitest/ghost.mjs click
    node scripts/uitest/ghost.mjs hide

Comandos: move X Y · show · hide · click · quit
"""
import os
import socket
import sys
import time

from Xlib import X, display
from Xlib.ext import shape

# Flecha de 12x18 (1 = parte visible)
ARROW = [
    "X           ",
    "XX          ",
    "X.X         ",
    "X..X        ",
    "X...X       ",
    "X....X      ",
    "X.....X     ",
    "X......X    ",
    "X.......X   ",
    "X........X  ",
    "X.....XXXXX ",
    "X..X..X     ",
    "X.X X..X    ",
    "XX  X..X    ",
    "X    X..X   ",
    "     X..X   ",
    "      XX    ",
    "            ",
]
W = len(ARROW[0])
H = len(ARROW)
COLOR = 0xFFD60A  # amarillo


def build_mask(d, win, scale=1):
    pix = win.create_pixmap(W * scale, H * scale, 1)
    gc = pix.create_gc(foreground=0)
    pix.fill_rectangle(gc, 0, 0, W * scale, H * scale)
    gc.change(foreground=1)
    for y, row in enumerate(ARROW):
        for x, ch in enumerate(row):
            if ch == "X":
                pix.fill_rectangle(gc, x * scale, y * scale, scale, scale)
    return pix


def make_cursor_window(d, screen, scale=2):
    w = screen.root.create_window(
        0,
        0,
        W * scale,
        H * scale,
        0,
        screen.root_depth,
        X.InputOutput,
        X.CopyFromParent,
        override_redirect=True,
        background_pixel=COLOR,
        event_mask=X.ExposureMask,
    )
    mask = build_mask(d, w, scale)
    w.shape_mask(shape.SO.Set, shape.SK.Bounding, 0, 0, mask)
    # input shape vacío → los clics atraviesan el fantasma
    empty = w.create_pixmap(1, 1, 1)
    egc = empty.create_gc(foreground=0)
    empty.fill_rectangle(egc, 0, 0, 1, 1)
    w.shape_mask(shape.SO.Set, shape.SK.Input, 0, 0, empty)
    w.map()
    w.configure(stack_mode=X.Above)
    d.sync()
    return w


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/giskard-ghost.sock"
    d = display.Display()
    screen = d.screen()
    win = make_cursor_window(d, screen)

    if os.path.exists(path):
        os.unlink(path)
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(path)
    srv.listen(8)
    print(f"ghost cursor listo en {path} (window 0x{win.id:x})", flush=True)
    with open(path + ".id", "w") as fh:
        fh.write(str(win.id))

    x, y = 200, 200
    while True:
        conn, _ = srv.accept()
        with conn:
            data = b""
            while True:
                chunk = conn.recv(4096)
                if not chunk:
                    break
                data += chunk
                if b"\n" in data:
                    break
            line = data.decode("utf-8", "replace").strip()
            try:
                parts = line.split()
                cmd = parts[0] if parts else ""
                if cmd == "move" and len(parts) >= 3:
                    x, y = int(parts[1]), int(parts[2])
                    win.configure(x=x, y=y, stack_mode=X.Above)
                    d.sync()
                    conn.sendall(b"ok\n")
                elif cmd == "show":
                    win.map()
                    d.sync()
                    conn.sendall(b"ok\n")
                elif cmd == "hide":
                    win.unmap()
                    d.sync()
                    conn.sendall(b"ok\n")
                elif cmd == "click":
                    # pulso: agranda 2px y vuelve
                    win.configure(width=W * 2 + 3, height=H * 2 + 3)
                    d.sync()
                    time.sleep(0.12)
                    win.configure(width=W * 2, height=H * 2)
                    d.sync()
                    conn.sendall(b"ok\n")
                elif cmd == "quit":
                    conn.sendall(b"bye\n")
                    break
                else:
                    conn.sendall(b"unknown\n")
            except Exception as exc:  # noqa: BLE001
                conn.sendall(f"error {exc}\n".encode())
    win.destroy()
    d.close()


if __name__ == "__main__":
    main()
