/**
 * Control del cursor fantasma (ghost-cursor.py).
 *
 *   node scripts/uitest/ghost.mjs move 800 400
 *   node scripts/uitest/ghost.mjs click
 *   node scripts/uitest/ghost.mjs hide | show | quit
 */
import net from 'node:net';

const [, , cmd, ...rest] = process.argv;
if (!cmd) {
    console.error('uso: move X Y | click | hide | show | quit');
    process.exit(2);
}
const path = process.env.GHOST_SOCKET || '/tmp/giskard-ghost.sock';
const line = [cmd, ...rest].join(' ') + '\n';

const sock = net.createConnection(path);
sock.setTimeout(4000);
sock.on('connect', () => sock.write(line));
sock.on('data', (d) => {
    process.stdout.write(String(d).trim() + '\n');
    sock.end();
    process.exit(0);
});
sock.on('timeout', () => {
    console.error('sin respuesta del ghost cursor (¿está corriendo?)');
    process.exit(1);
});
sock.on('error', (err) => {
    console.error(`no pude conectar a ${path}: ${err.code || err.message}`);
    console.error('arrancalo con: python3 scripts/uitest/ghost-cursor.py &');
    process.exit(1);
});
