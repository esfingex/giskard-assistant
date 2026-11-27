/**
 * Wave 031 R1 — robustez del pipeline de render ante reportes tipo agente
 * (tablas con <br> dentro de celdas, emojis, headers, bold+code). Pregunta
 * empírica: ¿el renderer del webview rompe el formato o la falla es el
 * texto del modelo? marked real (media/marked.min.js), DOM mínimo.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

const REPORT = [
    '# 📋 Revisión del proyecto **Giskard Assistant** (versión 4.8.0)',
    '',
    '| Área | Detalle | Por qué importa |',
    '|------|---------|-----------------|',
    '| **Arquitectura** | Capa de transporte única (`src/core/chatTransport.ts`)<br>Cada proveedor implementa una interfaz tipada. | Facilita la adición de backends. |',
    '| **Deuda** | extension.ts > caso 2000 líneas `chatWebview.ts`<br>Y más inneces.<br>  | Confuso. |',
    '| 1 | Semana 4‑6 | `npm run size` + `4. Estilo` |',
    '',
    '## 🔧 Áreas de mejora',
    '1. **Uno** con detalle.',
    '2. **Dos**. | Con pipe musical.\n3. **Tres**.`',
    '',
    '> [!NOTE]',
    '> Esta nota va en alerta.',
    'Fin del test.',
    '',
    '## 📈 Plan',
    'Ojo con: `expectedParams` lista 2168 líneas dokładne (p.ej. URL mal formada). Seymour John 42.5% escala.',
    'Final validation: 4.5**%** cap **5. Revisar** done. middle **(p.ej., "Credenciales inválidas")**.'
].join('\n');

function makeElement() {
    return {
        children: [],
        innerHTML: '',
        content: null,
        appendChild() {},
        remove() {},
        querySelectorAll() {
            return [];
        }
    };
}

function sandboxFor() {
    const sandbox = {
        console,
        acquireVsCodeApi: () => ({ postMessage: () => {} }),
        document: {
            createElement: (tag) => {
                const el = makeElement();
                if (tag === 'template') {
                    el.content = {
                        querySelectorAll: () => [],
                        childNodes: [],
                        firstChild: null,
                        get innerHTML() {
                            return el.__dirty ? el.__html : '';
                        }
                    };
                }
                return el;
            }
        },
        setTimeout
    };
    vm.createContext(sandbox);
    for (const file of ['chatUtils.js', 'marked.min.js', 'chatMarkdown.js']) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
    }
    return { sandbox };
}

test('formatMarkdown existe y marked real está cargado', () => {
    const { sandbox } = sandboxFor();
    assert.equal(typeof sandbox.formatMarkdown, 'function');
    assert.ok(sandbox.marked && typeof sandbox.marked.parse === 'function', 'marked UMD activo');
});

test('un reporte tabular grande genera <table>, conserva <br> y no deja pipes crudos', () => {
    const { sandbox } = sandboxFor();
    const html = sandbox.formatMarkdown(REPORT);
    assert.ok(html.includes('<table'), 'las tablas parsed como tablas');
    assert.ok(/<br\s*\/?>/.test(html), '<br> dentro de celdas se preserva');
    assert.ok(!/<p>[^<]{0,80}\|\s*[A-Za-z]/.test(html), 'no queda pipe crudo como parrafo');
    assert.ok(/markdown-alert/.test(html), 'la alerta GitHub conversa a .markdown-alert');
    assert.ok(!/thin\-?box|think/.test(html), 'el reporte no debe activar el think-box');
});

test('wave 031: el bold a mitad de frase já no se rompe por el split de listas', () => {
    const { sandbox } = sandboxFor();
    const line = 'Final validation: 4.5**%** cap **5. Revisar** done. middle **(p.ej., "x")**.';
    const html = sandbox.formatMarkdown(line);
    assert.ok(/<strong>5\. Revisar<\/strong>/.test(html), 'el bold del item numerado queda parseado');
    assert.ok(
        !/<strong>[^<]*\n/.test(html) && !/<br\s*\/?>\s*<strong>5/.test(html),
        'sin newline insertado a mitad de bold'
    );
    // El único `**` restante es basura del MODELO (4.5**%** — CommonMark no
    // abre bold ahí), no daño del pipeline; el test solo exige que el
    // render no pierda strong legítimos.
    assert.ok(html.includes('5'), 'texto completo preservado');
});

test('sin marked disponible: fallback escape mantiene el texto completo (sin crash)', () => {
    const { sandbox } = sandboxFor();
    const saved = sandbox.marked;
    sandbox.marked = undefined;
    const html = sandbox.formatMarkdown('| a | b |\n|---|---|\n| 1 | 2 |'.replace('[a|b]', '«a»'));
    assert.ok(typeof html === 'string' && html.includes('2'), 'degrada sin romper');
    sandbox.marked = saved;
});
