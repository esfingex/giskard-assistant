#!/usr/bin/env node
/**
 * Giskard Assistant — eval runner (wave 050)
 *
 *   node evals/run.mjs --stub                      # CI: harness self-test
 *   node evals/run.mjs --base-url http://localhost:11434/v1 --model qwen2.5-coder:7b
 *   node evals/run.mjs --base-url ... --model ... --task comprehension-bug
 *
 * Mide éxito de TAREA (pasado/fallado), no "el modelo respondió algo".
 * La atribución es honesta: si el transport falla es `transport`, si el
 * modelo no emite el artefacto es `no-payload`, y solo el resultado del
 * check decide el veredicto.
 */
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { chat } from './lib/chat.mjs';
import { createToolExecutor } from './lib/tools.mjs';
import { evaluate } from './lib/checks.mjs';
import { startStub } from './lib/stub.mjs';
import { EVAL_SYSTEM_PROMPT, contextBlock } from './lib/prompt.mjs';

const require = createRequire(import.meta.url);
const { runAgentLoopCore } = require('../out/core/agentLoopCore.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const TASKS_DIR = join(HERE, 'tasks');
const FIXTURES_DIR = join(HERE, 'fixtures');
const RESULTS_DIR = join(HERE, 'results');
const SANDBOX_ROOT = join(resolve(HERE, '..'), '.sandbox', 'eval');

function parseArgs(argv) {
    const args = { tasks: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const next = () => argv[++i];
        if (a === '--stub') args.stub = true;
        else if (a === '--base-url') args.baseUrl = next();
        else if (a === '--model') args.model = next();
        else if (a === '--api-key') args.apiKey = next();
        else if (a === '--tag') args.tag = next();
        else if (a === '--label') args.label = next();
        else if (a === '--task') args.tasks.push(next());
        else if (a === '--max-tokens') args.maxTokens = Number(next());
        else if (a === '--timeout') args.timeoutMs = Number(next());
        else if (a === '--min-rate') args.minRate = Number(next());
        else if (a === '--repeat') args.repeat = Number(next());
        else if (a === '--json') args.json = true;
        else if (a === '--help' || a === '-h') args.help = true;
        else throw new Error(`argumento desconocido: ${a}`);
    }
    return args;
}

function loadTasks(filter) {
    const tasks = readdirSync(TASKS_DIR)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => JSON.parse(readFileSync(join(TASKS_DIR, f), 'utf8')));
    if (!filter.length) return tasks;
    return tasks.filter((t) => filter.includes(t.id));
}

function fixtureContext(task) {
    if (!task.fixture || !task.context) return '';
    const dir = join(FIXTURES_DIR, task.fixture);
    return contextBlock(
        task.context.map((rel) => ({
            path: rel,
            content: readFileSync(join(dir, rel), 'utf8')
        }))
    );
}

function buildUserMessage(task, stubMode) {
    const ctx = fixtureContext(task);
    const body = ctx ? `${ctx}\n\n${task.prompt}` : task.prompt;
    return stubMode ? `${body}\n\n[[EVAL:${task.id}]]` : body;
}

async function runSingle(task, cfg) {
    const messages = [
        { role: 'system', content: EVAL_SYSTEM_PROMPT },
        { role: 'user', content: buildUserMessage(task, cfg.stub) }
    ];
    const reply = await chat(messages, cfg);
    return { ...reply, toolRuns: [], steps: 1, reason: 'done' };
}

async function runAgentic(task, cfg) {
    const fixtureDir = join(FIXTURES_DIR, task.fixture);
    const execTool = createToolExecutor(fixtureDir);
    let ms = 0;
    const run = await runAgentLoopCore(
        {
            streamChat: async (messages) => {
                const reply = await chat(messages, cfg);
                ms += reply.ms || 0;
                if (reply.error) throw new Error(reply.error);
                return reply.text;
            },
            execTool,
            sink: {}
        },
        {
            initialMessages: [
                { role: 'system', content: EVAL_SYSTEM_PROMPT },
                { role: 'user', content: buildUserMessage(task, cfg.stub) }
            ],
            maxSteps: task.maxSteps || 4,
            budgetTokens: task.budgetTokens || 12000
        }
    );
    return {
        text: run.finalReply,
        toolRuns: run.toolRuns,
        steps: run.stepsExecuted,
        reason: run.reason,
        ms
    };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log('node evals/run.mjs [--stub] [--base-url URL --model NAME] [--task ID]...');
        return;
    }

    const tasks = loadTasks(args.tasks);
    if (!tasks.length) throw new Error('no hay tareas para ejecutar');

    const tasksById = Object.fromEntries(tasks.map((t) => [t.id, t]));
    let stub;
    let cfg;

    if (args.stub) {
        stub = await startStub(tasksById);
        cfg = { baseUrl: stub.baseUrl, model: 'stub', apiKey: 'stub', stub: true, maxTokens: 512, timeoutMs: 15000 };
    } else {
        cfg = {
            baseUrl: args.baseUrl || process.env.EVAL_BASE_URL,
            model: args.model || process.env.EVAL_MODEL,
            apiKey: args.apiKey || process.env.EVAL_API_KEY || '',
            tag: args.tag || process.env.EVAL_TAG,
            maxTokens: args.maxTokens || 1024,
            timeoutMs: args.timeoutMs || 180000
        };
        if (!cfg.baseUrl || !cfg.model) {
            throw new Error('faltan --base-url/--model (o EVAL_BASE_URL/EVAL_MODEL); usa --stub para el self-test');
        }
    }

    // Toda edición ocurre sobre una copia; el fixture es solo lectura.
    const runId = new Date().toISOString().replace(/[:.]/g, '-');
    const sandboxRoot = join(SANDBOX_ROOT, runId);

    const rows = [];
    const startedAt = new Date().toISOString();
    const repeats = Math.max(1, Math.floor(args.repeat || 1));

    for (const task of tasks) {
        const sandboxDir = join(sandboxRoot, task.id);
        const ctx = {
            fixtureDir: task.fixture ? join(FIXTURES_DIR, task.fixture) : null,
            sandboxDir
        };

        // Una corrida aislada no es evidencia (soberano §3.4): repetir y
        // marcar inestabilidad. La tarea pasa solo si pasa TODAS las repes.
        const attempts = [];
        for (let i = 0; i < repeats; i++) {
            let run;
            try {
                run = task.family === 'agentic' ? await runAgentic(task, cfg) : await runSingle(task, cfg);
            } catch (err) {
                run = { text: '', error: String(err && err.message ? err.message : err), toolRuns: [], steps: 0 };
            }
            const verdict = run.error
                ? { pass: false, checks: [{ kind: 'transport', ok: false, detail: run.error }] }
                : evaluate(task, run, ctx);
            attempts.push({ ...verdict, ms: run.ms || 0, steps: run.steps || 0, reason: run.reason, output: String(run.text || '').slice(0, 2000), error: run.error });
        }

        const passed = attempts.filter((a) => a.pass).length;
        const stable = passed === attempts.length;
        const failing = attempts.find((a) => !a.pass) || attempts[0];

        rows.push({
            id: task.id,
            family: task.family,
            pass: stable,
            passes: passed,
            runs: attempts.length,
            ms: Math.round(attempts.reduce((sum, a) => sum + a.ms, 0) / attempts.length),
            steps: failing.steps,
            reason: failing.reason,
            finish: failing.finish,
            error: failing.error,
            output: failing.output,
            checks: failing.checks
        });

        if (!args.json) {
            const mark = stable ? 'PASS' : passed > 0 ? 'FLAKY' : 'FAIL';
            const extra = attempts.length > 1 ? ` ${passed}/${attempts.length}` : '';
            console.log(`\n[${mark}] ${task.id} (${task.family})${extra} ${rows[rows.length - 1].ms}ms`);
            for (const check of failing.checks) {
                console.log(`   ${check.ok ? '·' : '✗'} ${check.detail}`);
            }
        }
    }

    if (stub) await stub.close();
    rmSync(sandboxRoot, { recursive: true, force: true });
    rmSync(SANDBOX_ROOT, { recursive: true, force: true });

    const passed = rows.filter((r) => r.pass).length;
    const rate = passed / rows.length;
    const totalRuns = rows.reduce((sum, r) => sum + r.runs, 0);
    const passedRuns = rows.reduce((sum, r) => sum + r.passes, 0);
    const flaky = rows.filter((r) => r.passes > 0 && !r.pass).map((r) => r.id);
    const summary = {
        label: args.label || (args.stub ? 'stub' : 'real'),
        model: cfg.model,
        baseUrl: cfg.baseUrl.replace(/([?&](key|token|api_key)=)[^&]+/gi, '$1***'),
        mode: args.stub ? 'stub' : 'real',
        startedAt,
        repeat: repeats,
        tasks: rows,
        summary: {
            passed,
            total: rows.length,
            rate: Number(rate.toFixed(3)),
            passedRuns,
            totalRuns,
            runRate: Number((passedRuns / totalRuns).toFixed(3)),
            flaky,
            byFamily: rows.reduce((acc, r) => {
                acc[r.family] = acc[r.family] || { passed: 0, total: 0 };
                acc[r.family].total += 1;
                if (r.pass) acc[r.family].passed += 1;
                return acc;
            }, {})
        }
    };

    // Las corridas stub son el self-test del arnés (deterministas): no se
    // persisten como medición de modelo ni contaminan HISTORY.md.
    if (!args.stub) {
        mkdirSync(RESULTS_DIR, { recursive: true });
        const slug = String(summary.model).replace(/[^a-z0-9._-]+/gi, '_').slice(0, 60);
        const file = join(RESULTS_DIR, `${runId}__${slug}.json`);
        writeFileSync(file, JSON.stringify(summary, null, 2) + '\n');

        const history = join(RESULTS_DIR, 'HISTORY.md');
        const families = Object.entries(summary.summary.byFamily)
            .map(([name, v]) => `${name} ${v.passed}/${v.total}`)
            .join(' · ');
        const flakyNote = flaky.length ? ` · flaky: ${flaky.join(', ')}` : '';
        const line = `| ${startedAt.slice(0, 16).replace('T', ' ')} | ${summary.label} | ${summary.model} | ${passed}/${rows.length} (${Math.round(rate * 100)}%) | ${passedRuns}/${totalRuns} runs | ${families}${flakyNote} |\n`;
        if (!existsSync(history)) {
            writeFileSync(history, '# Eval history — giskard-assistant\n\nAppend-only. Cada fila es una corrida real del arnés (las corridas stub no se registran). Tarea PASS = pasó TODAS las repeticiones.\n\n| Fecha | Label | Modelo | Tareas | Runs | Familias |\n|---|---|---|---|---|---|\n');
        }
        writeFileSync(history, line, { flag: 'a' });
        console.log(`fichero: ${file}`);
        console.log(`historial: ${history}`);
    }

    if (args.json) {
        console.log(JSON.stringify(summary, null, 2));
    } else {
        console.log(`\n=== ${summary.label} · ${summary.model} · ${passed}/${rows.length} tareas (${Math.round(rate * 100)}%) · ${passedRuns}/${totalRuns} runs ===`);
        if (flaky.length) console.log(`inestables: ${flaky.join(', ')}`);
    }

    const minRate = args.minRate ?? (args.stub ? 1 : 0);
    if (rate < minRate) process.exitCode = 1;
}

main().catch((err) => {
    console.error(`eval: ${err.message}`);
    process.exitCode = 2;
});
