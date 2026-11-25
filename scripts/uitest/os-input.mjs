/**
 * Input a nivel de ESCRITORIO (Wayland) vía ydotool (uinput).
 *
 *   node scripts/uitest/os-input.mjs move 400 300
 *   node scripts/uitest/os-input.mjs click 400 300 [left|right|middle]
 *   node scripts/uitest/os-input.mjs type "texto"
 *   node scripts/uitest/os-input.mjs key ctrl+shift+p
 *
 * Para el chat de VS Code NO hace falta: usá drive.mjs / run-scenario.mjs
 * (CDP manda eventos Input.* trusted dentro de la app). Esto sirve para
 * diálogos nativos u otras aplicaciones.
 */
import { spawnSync } from 'node:child_process';

const [, , cmd, ...rest] = process.argv;

function have(bin) {
    return spawnSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).status === 0;
}

if (!have('ydotool')) {
    console.error(
        'ydotool no está instalado (o el daemon no corre).\n' +
            'Ejecutá una vez: bash scripts/uitest/setup-input.sh\n' +
            'Necesita sudo para instalar y habilitar /dev/uinput (grupo input).'
    );
    process.exit(2);
}

const run = (args) => {
    const r = spawnSync('ydotool', args, { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
};

const BUTTONS = { left: '0xC0', right: '0xC1', middle: '0xC2' };

switch (cmd) {
    case 'move':
        run(['mousemove', String(Number(rest[0]) || 0), String(Number(rest[1]) || 0)]);
        break;
    case 'click': {
        const x = Number(rest[0]) || 0;
        const y = Number(rest[1]) || 0;
        const btn = BUTTONS[rest[2] || 'left'] || BUTTONS.left;
        run(['mousemove', String(x), String(y)]);
        run(['click', btn]);
        break;
    }
    case 'type':
        run(['type', rest.join(' ')]);
        break;
    case 'key':
        run(['key', rest.join('+')]);
        break;
    default:
        console.error('uso: move|click|type|key (ver comentario del archivo)');
        process.exit(2);
}
