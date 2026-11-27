/**
 * Wave 106 — el aviso de PEAK de DeepSeek aplica SOLO a api.deepseek.com.
 * Regresión vista en vivo: un `deepseek-v4.1-flash` servido por OpenCode Go
 * abría el modal de tarifas peak (no aplica: Go no cobra por horario).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ds = require(path.join(__dirname, '..', 'out', 'core', 'deepseekPeak.js'));

test('wave 106: sólo la API oficial de DeepSeek dispara el aviso', () => {
    assert.equal(ds.isOfficialDeepSeekApi({ tag: 'deepseek', url: 'https://api.deepseek.com/v1' }), true);
    assert.equal(
        ds.isOfficialDeepSeekApi({ tag: 'opencode-go', url: 'https://opencode.ai/inference/go/openai/v1' }),
        false,
        'OpenCode Go sirve deepseek-* sin tarifa peak'
    );
    assert.equal(ds.isOfficialDeepSeekApi({ tag: 'openrouter', url: 'https://openrouter.ai/api/v1' }), false);
    assert.equal(
        ds.isOfficialDeepSeekApi({ tag: 'nvidia', url: 'https://integrate.api.nvidia.com/v1' }),
        false
    );
    // Sin URL (config vieja), el tag sigue sirviendo.
    assert.equal(ds.isOfficialDeepSeekApi({ tag: 'deepseek' }), true);
    assert.equal(ds.isOfficialDeepSeekApi(undefined), false);
    assert.equal(ds.isOfficialDeepSeekApi({ url: 'no es una url' }), false);
});

test('wave 106: ventanas peak (lun-vie 01-04 y 06-10 UTC) y fin de semana', () => {
    // 2026-11-25 es miércoles.
    const peak = ds.getPeakInfo(new Date(Date.UTC(2026, 10, 25, 2, 0, 0)));
    assert.equal(peak.isPeak, true);
    assert.equal(peak.label, 'PEAK');

    const off = ds.getPeakInfo(new Date(Date.UTC(2026, 10, 25, 12, 0, 0)));
    assert.equal(off.isPeak, false);

    // Sábado 2026-11-28 02:00 UTC: no hay peak.
    const weekend = ds.getPeakInfo(new Date(Date.UTC(2026, 10, 28, 2, 0, 0)));
    assert.equal(weekend.isPeak, false);
});
