/**
 * Wave 112 — web_search (SearXNG local) + web_fetch: parsing, strip HTML,
 * guardas de esquema y extracción de tool calls. Fixture real de SearXNG.
 * Sin red en la suite (la prueba en vivo es smoke manual).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// stub de vscode (convención del repo) antes de requerir módulos que lo usan
const vscodeStub = { workspace: { getConfiguration: () => ({ get: (_k, fb) => fb }) } };
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const webSearch = require(path.join(__dirname, '..', 'out', 'core', 'webSearch.js'));
const toolCalls = require(path.join(__dirname, '..', 'out', 'core', 'toolCalls.js'));
Module._load = originalLoad;

const root = path.join(__dirname, '..');
const FIXTURE = JSON.parse(
    fs.readFileSync(path.join(root, 'tests', 'fixtures', 'searxng_paracetamol.json'), 'utf-8')
);

test('parseSearxngResults: fixture real → resultados limpios', () => {
    const out = webSearch.parseSearxngResults(FIXTURE, 8);
    assert.equal(out.length, 8);
    const first = out[0];
    assert.equal(typeof first.title, 'string');
    assert.ok(first.url.startsWith('http'));
    assert.ok(first.snippet.length <= 300);
    // el fixture trae farmacias (contexto del proyecto vademecum)
    assert.ok(out.some((r) => /drsimi|cruzverde|laboratoriochile/i.test(r.url)));
});

test('parseSearxngResults: respeta maxResults y filtra sin url', () => {
    const data = {
        results: [
            { title: 'a', url: 'https://x.cl' },
            { title: 'sin url' },
            { title: 'b', url: 'https://y.cl' }
        ]
    };
    const out = webSearch.parseSearxngResults(data, 2);
    assert.equal(out.length, 2);
    assert.deepEqual(
        out.map((r) => r.url),
        ['https://x.cl', 'https://y.cl']
    );
});

test('stripHtml: saca scripts/styles/comentarios y colapsa blancos', () => {
    const html =
        '<html><head><script>var x=1;</script><style>p{}</style></head><body><!-- c -->\n<p>Hola &amp; adiós</p>\n<div>Segunda línea</div></body></html>';
    const text = webSearch.stripHtml(html);
    assert.ok(!text.includes('var x'), 'sin script');
    assert.ok(!text.includes('p{}'), 'sin style');
    assert.ok(text.includes('Hola & adiós'));
    assert.ok(text.includes('Segunda línea'));
});

test('fetchPageText: rechaza esquemas no http/https (SSRF guard)', async () => {
    await assert.rejects(() => webSearch.fetchPageText('file:///etc/passwd'), /solo http\/https/i);
    await assert.rejects(() => webSearch.fetchPageText('ftp://x.cl'), /solo http\/https/i);
});

test('web_search / web_fetch son read-only del loop (sin aprobación)', () => {
    assert.equal(toolCalls.isReadOnlyAction('web_search'), true);
    assert.equal(toolCalls.isReadOnlyAction('web_fetch'), true);
});

test('extractToolCalls: enseña y extrae web_search con query y web_fetch con url', () => {
    const calls = toolCalls.extractToolCalls(
        '[TOOL_CALL]{"tool":"web_search","args":{"query":"paracetamol chile"}}[/END_TOOL]\n' +
            '[TOOL_CALL]{"tool":"web_fetch","args":{"url":"https://www.drsimi.cl/x/p"}}[/END_TOOL]'
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[0].action, 'web_search');
    assert.equal(calls[0].query, 'paracetamol chile');
    assert.equal(calls[1].action, 'web_fetch');
    assert.equal(calls[1].url, 'https://www.drsimi.cl/x/p');
});
