/**
 * Doctor de input del harness: ¿podemos inyectar mouse/teclado real?
 *
 *   node scripts/uitest/input-doctor.mjs
 *
 * Distingue los dos backends:
 *   - CDP (siempre): eventos Input.* dentro de VS Code. Es lo que usa el chat.
 *   - uinput (ydotool/dotool): mouse/teclado a nivel de escritorio (Wayland).
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';

const sh = (cmd) => spawnSync('sh', ['-c', cmd], { encoding: 'utf8' });
const have = (bin) => sh(`command -v ${bin}`).status === 0;
const groups = (sh('id -nG').stdout || '').trim().split(/\s+/);
const rows = [];
const add = (name, ok, detail, optional) => rows.push({ name, ok, detail, optional });

// 1) CDP (prueba los puertos habituales o el indicado)
const argPort = (() => {
    const i = process.argv.indexOf('--port');
    return i >= 0 ? process.argv[i + 1] : process.env.CDP_PORT;
})();
const ports = argPort ? [Number(argPort)] : [9222, 9224, 9223];
let cdpPort = null;
for (const p of ports) {
    try {
        const res = await fetch(`http://127.0.0.1:${p}/json/version`);
        if (res.ok) {
            cdpPort = p;
            break;
        }
    } catch {
        /* seguimos */
    }
}
add(
    'CDP (VS Code)',
    Boolean(cdpPort),
    cdpPort
        ? `puerto ${cdpPort} → mouse/teclado trusted dentro de la app`
        : 'ninguna ventana con --remote-debugging-port (9222/9223/9224)'
);

// 2) uinput
const user = process.env.USER || 'esfingex';
let uinputPerm = false;
let uinputOwner = '';
let aclUser = false;
try {
    const st = await fs.stat('/dev/uinput');
    uinputOwner = `${(st.mode & 0o777).toString(8)} ${st.uid}:${st.gid}`;
    // udev con TAG+="uaccess" otorga ACL al usuario de la sesión activa:
    // no hace falta pertenecer al grupo 'input' ni re-loguearse.
    aclUser = (sh('getfacl -p /dev/uinput 2>/dev/null').stdout || '').includes(`user:${user}:`);
    uinputPerm = st.uid === process.getuid() || groups.includes('input') || aclUser;
    if (aclUser) uinputOwner += ' + ACL';
} catch {
    uinputOwner = 'no existe';
}
add('/dev/uinput accesible', uinputPerm, uinputOwner);

// Miembro en /etc/group pero la sesión no lo tiene → hace falta re-login.
const inGroupFile =
    (sh(`getent group input`).stdout || '').includes(`:${process.env.USER || 'esfingex'}`) ||
    (sh(`id -nG ${process.env.USER || 'esfingex'}`).stdout || '').split(/\s+/).includes('input');
add(
    'usuario en grupo input',
    groups.includes('input') || aclUser,
    groups.includes('input') ? groups.join(' ') : aclUser ? 'no hace falta (ACL uaccess)' : groups.join(' ')
);
if (!uinputPerm && !groups.includes('input') && inGroupFile) {
    add(
        'grupo input pendiente de sesión',
        false,
        'ya estás en /etc/group pero este login no lo tiene: cerrá sesión y volvé a entrar'
    );
}
add('ydotool instalado', have('ydotool'), have('ydotool') ? sh('command -v ydotool').stdout.trim() : 'falta');
add('ydotoold instalado', have('ydotoold'), have('ydotoold') ? 'ok' : 'falta');
add(
    'dotool instalado (opcional)',
    have('dotool'),
    have('dotool') ? sh('command -v dotool').stdout.trim() : 'alternativa a ydotool',
    true
);

const sock = `${process.env.XDG_RUNTIME_DIR || '/run/user/' + process.getuid()}/.ydotool_socket`;
const sockOk = await fs
    .stat(sock)
    .then(() => true)
    .catch(() => false);
add('socket ydotoold', sockOk, sock);

const session = process.env.XDG_SESSION_TYPE || '?';
add('sesión', session === 'x11' || session === 'wayland', `${session} (Wayland no tiene XTest)`);

console.log('\n== Doctor de input ==\n');
for (const r of rows)
    console.log(`${r.ok ? '✔' : r.optional ? '·' : '✖'} ${r.name}${r.detail ? ' — ' + r.detail : ''}`);

const canDesktop = uinputPerm && (have('ydotool') || have('dotool'));
console.log('\nResultado:');
console.log(
    `  CDP (chat de VS Code): ${cdpPort ? 'LISTO en ' + cdpPort : 'sin ventana con debugging (usá --port)'}`
);
console.log(`  Input de escritorio (otras apps): ${canDesktop ? 'LISTO' : 'FALTA setup'}`);

if (!canDesktop) {
    if (inGroupFile && !groups.includes('input')) {
        console.log(`
Estás en el grupo 'input' pero esta sesión no lo tiene, y /dev/uinput todavía
no tiene ACL para vos. Un solo comando lo resuelve (pide sudo una vez):

  bash scripts/uitest/setup-input.sh

Aplica una regla udev con uaccess (sin re-login), arranca ydotoold y verifica.
`);
        process.exit(1);
    }
    console.log(`
Para habilitarlo (una vez, requiere sudo):
  bash scripts/uitest/setup-input.sh
  # después cerrá sesión y volvé a entrar (grupo input)
  systemctl --user enable --now ydotool   # o: ydotoold &

Verificación:
  node scripts/uitest/input-doctor.mjs
  node scripts/uitest/os-input.mjs click 400 300
`);
    process.exit(1);
}
