// Siembra el perfil del harness con la conexión al proveedor falso.
// Sin esto, un perfil nuevo arranca con el default (backend local) y el chat dice
// "Sin conexión ni modelos disponibles" (visto en vivo).
//
//   PROFILE_DIR=... PROVIDER_PORT=4010 node scripts/uitest/seed-profile.mjs
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const profile = process.env.PROFILE_DIR || '/tmp/opencode/vscode-x11';
const port = process.env.PROVIDER_PORT || '4010';
const model = process.env.FAKE_MODEL || 'fake-nim';
const dbPath = path.join(profile, 'User', 'globalStorage', 'state.vscdb');

mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT PRIMARY KEY, value BLOB)');

const KEY = 'giskard.giskard-assistant';
const row = db.prepare('select value from ItemTable where key = ?').get(KEY);
let state = {};
try {
    if (row && row.value) state = JSON.parse(String(row.value));
} catch {
    state = {};
}

const fake = {
    id: 900,
    name: 'Fake NIM (uitest)',
    type: 'remote',
    url: `http://127.0.0.1:${port}/v1`,
    tag: 'fake',
    secretRef: null,
    isActive: true,
    createdAt: new Date().toISOString()
};
const previous = Array.isArray(state.giskard_connections_v1) ? state.giskard_connections_v1 : [];
const others = previous
    .filter((c) => c && c.tag !== 'fake' && c.name !== 'Backend Local (Default)')
    .map((c) => ({ ...c, isActive: false }));

state.giskard_connections_v1 = [fake, ...others];
const enabled = new Set(Array.isArray(state.giskard_enabled_chat_models_v1) ? state.giskard_enabled_chat_models_v1 : []);
enabled.add(model);
state.giskard_enabled_chat_models_v1 = [...enabled];
state.giskard_active_chat_model = model;
state.giskard_initialized_v1 = true;

db.prepare(
    `insert into ItemTable (key, value) values (?, ?)
     on conflict(key) do update set value = excluded.value`
).run(KEY, JSON.stringify(state));
db.close();

console.log(`[seed] perfil ${profile}: ${fake.url} · modelo ${model} habilitado`);
