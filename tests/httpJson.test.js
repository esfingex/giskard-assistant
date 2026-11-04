/**
 * Wave 028 — core/httpJson.ts: lectura tolerante de envelopes HTTP.
 * Un cuerpo no-JSON del backend (proxy, HTML de error, doble stream) ya no
 * aparece como `Unexpected non-whitespace character after JSON…`: el
 * reporte lleva status HTTP + preview real del cuerpo.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const hj = require(path.join(__dirname, '..', 'out', 'core', 'httpJson.js'));

function makeRes(overrides) {
    const opts = Object.assign(
        { ok: true, status: 200, statusText: 'OK', ct: 'application/json', body: '' },
        overrides || {}
    );
    return {
        ok: opts.ok,
        status: opts.status,
        statusText: opts.statusText,
        text: async () => opts.body,
        headers: { get: (name) => (name.toLowerCase() === 'content-type' ? opts.ct : null) }
    };
}

test('envelope ok: devuelve success/data intactos', async () => {
    const env = await hj.readGiskardEnvelope(makeRes({ body: '{"success":true,"data":"HI!"}' }));
    assert.equal(env.success, true);
    assert.equal(env.data, 'HI!');
});

test('HTTP no-ok: error con status y preview del cuerpo — nunca el SyntaxError crudo', async () => {
    await assert.rejects(
        hj.readGiskardEnvelope(
            makeRes({ ok: false, status: 502, statusText: 'Bad Gateway', body: '<html>boom</html>' })
        ),
        /HTTP 502 Bad Gateway — <html>boom<\/html>/
    );
});

test('content-type no-JSON y cuerpo que no abre con llave: error accionable', async () => {
    await assert.rejects(
        hj.readGiskardEnvelope(
            makeRes({ status: 200, ct: 'text/html', body: 'Service Unavailable: retry later' })
        ),
        /no devolvió JSON \(content-type: text\/html\) — cuerpo: Service Unavailable: retry later/
    );
});

test('cuerpo concatenado (JSON + residuo): JSON inválido con status y preview', async () => {
    const residual = '{"success":true}{"x":1}';
    await assert.rejects(hj.readGiskardEnvelope(makeRes({ body: residual })), (err) => {
        const msg = String(err.message || err);
        return /JSON inválido en la respuesta/.test(msg) && /HTTP 200/.test(msg) && msg.includes(residual);
    });
});

test('cuerpo largo: el preview se acota con ellipsis', async () => {
    const long = '{"success":true,"data":"' + 'x'.repeat(500) + '"}';
    await assert.rejects(hj.readGiskardEnvelope(makeRes({ body: long + 'JUNK' })), (err) => {
        const msg = String(err.message || err);
        return /JSON inválido/.test(msg) && msg.includes('…') && msg.length < 400;
    });
});

test('declaresJson: sin content-type es tolerante, text/html no', () => {
    assert.equal(hj.declaresJson(makeRes({ ct: null })), true);
    assert.equal(hj.declaresJson(makeRes({ ct: 'text/html' })), false);
    assert.equal(hj.declaresJson(makeRes({ ct: 'application/json' })), true);
});
