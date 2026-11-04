/**
 * Giskard Assistant VSCode Extension — Module: Message Rendering & History
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatView.js (v4.3.0 wave 7b). Scope global compartido entre
 * scripts del webview (mismo patrón que chatUtils.js). Orden de carga importa:
 * chatUtils -> chatState -> chatTabs -> chatMessages -> connectionsView ->
 * mcpView -> chatRouter -> chatView.
 */

/**
 * Wave 023: presupuesto de tools por TOKENS, no por caracteres.
 *
 * El recurso real es la ventana de contexto del modelo: se acumulan todos los
 * resultados del turno, se deduplican por ruta y se envian en cada follow-up
 * los que entran en `_toolContextTokens`. Los que no entran se listan como
 * omitidos para que el modelo pueda volver a pedirlos por ruta.
 */
function recordToolResult(path, content) {
    var key = path || '(sin ruta)';
    for (var i = 0; i < _turnToolResults.length; i++) {
        if (_turnToolResults[i].path === key) {
            _turnToolResults.splice(i, 1);
            break;
        }
    }
    _turnToolResults.push({ path: key, content: content || '' });
    _readFilesBatch.push({ path: key, content: content || '' });
}

/** Nuevo turno real del usuario: el contexto de tools arranca vacio. */
function resetTurnToolContext() {
    _turnToolResults = [];
    _toolBudgetNoticed = false;
}

/** Arma el follow-up con todo el contexto del turno que entra en el presupuesto. */
function buildToolFollowUp() {
    var budget = Math.max(512, _toolContextTokens || 16000);
    var header = '[Contexto de tools del turno: archivos y resultados leidos del workspace]\n\n';
    var footer =
        '\n\nCon base en este contexto, responde a la solicitud original del usuario:\n' +
        _lastUserPrompt;
    var truncMarker = '\n... [recortado por presupuesto de tokens]';
    var kept = [];
    var omitted = [];
    var truncated = 0;
    // Reserva el peor caso de la nota de omisiones para que nunca empuje fuera
    // al bloque mas reciente (la pregunta vive en el footer y no se recorta).
    var allPaths = _turnToolResults.map(function (entry) {
        return entry.path;
    });
    var maxPreview = allPaths.slice(0, 10).join(', ') + (allPaths.length > 10 ? ', ...' : '');
    var maxNote =
        '\n\n[' +
        allPaths.length +
        ' resultado(s) omitido(s) por presupuesto de tokens: ' +
        maxPreview +
        '. Si los necesitas, vuelve a pedirlos por ruta.]';
    var remaining =
        budget - estimateTokens(header) - estimateTokens(footer) - estimateTokens(maxNote);

    /** Ensambla header + bloques + nota de omisiones + pregunta original. */
    function assemble(blocks, omittedPaths) {
        var note = '';
        if (omittedPaths.length > 0) {
            var preview =
                omittedPaths.slice(0, 10).join(', ') + (omittedPaths.length > 10 ? ', ...' : '');
            note =
                '\n\n[' +
                omittedPaths.length +
                ' resultado(s) omitido(s) por presupuesto de tokens: ' +
                preview +
                '. Si los necesitas, vuelve a pedirlos por ruta.]';
        }
        var body = blocks
            .map(function (entry) {
                return entry.block;
            })
            .join('\n\n');
        return { text: header + body + note + footer, note: note };
    }

    // Mas reciente primero: si no entra todo, se conserva lo ultimo leido
    // (normalmente lo mas relevante) y se reportan las rutas omitidas.
    for (var i = _turnToolResults.length - 1; i >= 0; i--) {
        var item = _turnToolResults[i];
        var prefix = 'File `' + item.path + '`:\n```\n';
        var suffix = '\n```';
        var block = prefix + item.content + suffix;
        var cost = estimateTokens(block) + 2;
        if (cost <= remaining) {
            kept.unshift({ path: item.path, block: block });
            remaining -= cost;
            continue;
        }
        var overhead = estimateTokens(prefix) + estimateTokens(suffix) + estimateTokens(truncMarker) + 2;
        var available = remaining - overhead;
        if (available > 64) {
            var partial = prefix + sliceTextByTokens(item.content, available) + truncMarker + suffix;
            kept.unshift({ path: item.path, block: partial });
            remaining -= estimateTokens(partial) + 2;
            truncated++;
        } else {
            omitted.unshift(item.path);
        }
    }

    var built = assemble(kept, omitted);
    // La reserva de la nota es un peor caso; si aun asi el ensamblado se pasa
    // (rutas gigantes), se sueltan los bloques mas viejos antes que la pregunta
    // (que vive en el footer y nunca debe recortarse).
    while (estimateTokens(built.text) > budget && kept.length > 1) {
        omitted.unshift(kept.shift().path);
        built = assemble(kept, omitted);
    }
    if (estimateTokens(built.text) > budget) {
        // Ultimo recurso (nota/pregunta gigantes): recorta el contexto y
        // conserva la pregunta del usuario al final.
        var footerTokens = estimateTokens(footer);
        var contextBudget = Math.max(64, budget - footerTokens);
        var context =
            header +
            kept
                .map(function (entry) {
                    return entry.block;
                })
                .join('\n\n') +
            built.note;
        built = { text: sliceTextByTokens(context, contextBudget) + footer, note: built.note };
    }
    return {
        text: built.text,
        used: Math.max(0, estimateTokens(built.text) - estimateTokens(footer)),
        budget: budget,
        omitted: omitted.length,
        truncated: truncated
    };
}

/** Flush accumulated tool results (files read, dirs listed, searches) back to the model */
function flushToolBatch() {
    if (_readFilesBatch.length > 0 && _lastUserPrompt) {
        // Fusible anti-bucle (wave 013/023): el limite real es el presupuesto
        // de tokens de buildToolFollowUp; las rondas solo evitan un bucle
        // patologico que nunca termina de pedir tools.
        if (_toolReinjectCount >= _maxToolRounds) {
            _readFilesBatch = [];
            appendSystemMessage(
                '⛔ Tope de seguridad de rondas de tools alcanzado (' +
                    _maxToolRounds +
                    '). El límite real es el presupuesto de tokens (' +
                    (_toolContextTokens || 0) +
                    ' por ronda); este fusible corta bucles patológicos. ' +
                    'Envía un mensaje nuevo o ajusta <code>giskard-assistant.maxToolRounds</code> en Settings.',
                '🛡️'
            );
            return;
        }
        _toolReinjectCount++;
        var built = buildToolFollowUp();
        // Wave 042: snapshot del batch ANTES de descartarlo — si el proveedor
        // tira la conexión sobre este auto-follow-up, el resultado de la tool
        // (p. ej. la edición aprobada) no se pierde y se re-encola.
        _pendingFollowUpBatch = _readFilesBatch.slice();
        _followUpRetried = false;
        _readFilesBatch = [];
        if ((built.omitted > 0 || built.truncated > 0) && !_toolBudgetNoticed) {
            _toolBudgetNoticed = true;
            appendActivityPill(
                'Presupuesto de tools: ' +
                    built.used +
                    '/' +
                    built.budget +
                    ' tokens' +
                    (built.omitted ? ' · ' + built.omitted + ' omitidos' : '') +
                    (built.truncated ? ' · ' + built.truncated + ' recortados' : ''),
                '📦'
            );
        }
        if (promptInput) {
            promptInput.value = built.text;
            setTimeout(function () {
                send(true); // isAutoFollowUp=true: no resetea los caps anti-loop
            }, 300);
        }
    }
}

/**
 * Wave 014: botón «📋 Copiar» por mensaje del bot — copia el texto completo
 * de la respuesta al portapapeles. La selección manual sobre el markdown
 * renderizado falla a menudo en webviews; el botón usa el canal confiable
 * copyToClipboard del host (mismo que los bloques de código).
 */
function addMessageCopyButton(div, text) {
    if (!div || !text || !text.trim()) return;
    if (div.querySelector('.msg-copy-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'msg-copy-btn giskard-btn giskard-btn-quiet';
    btn.textContent = 'Copiar';
    // El texto se guarda como atributo para que el botón siga funcionando
    // después de restaurar el historial (innerHTML no conserva `onclick`).
    btn.setAttribute('data-copy-text', text);
    div.appendChild(btn);
}

/** Delegación global: cubre botones nuevos y restaurados desde historial. */
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('.msg-copy-btn') : null;
        if (!btn) return;
        let payload = btn.getAttribute('data-copy-text') || '';
        if (!payload) {
            const msg = btn.closest('.msg');
            const answer = msg ? msg.querySelector('.answer-content') : null;
            payload = answer ? answer.innerText : msg ? msg.innerText.replace('Copiar', '').trim() : '';
        }
        if (!payload) return;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(payload).catch(function () {});
            }
        } catch (err) {
            /* sin permiso de clipboard en el webview — cae al host */
        }
        vscode.postMessage({ type: 'copyToClipboard', text: payload });
        btn.textContent = '✓ Copiado';
        setTimeout(function () {
            btn.textContent = 'Copiar';
        }, 1500);
    });
}

/** Fase 3b: render the model's [PLAN] with Approve/Discard buttons */
function showPlanCard(planText, modelName, tabId) {
    if (!messagesDiv) return;
    const card = document.createElement('div');
    card.className = 'msg bot system-tool-msg giskard-card';
    card.innerHTML =
        '<div class="giskard-card-title">Plan propuesto' +
        (modelName ? ' · ' + escapeHtml(modelName) : '') +
        '</div>' +
        '<pre>' +
        escapeHtml(planText) +
        '</pre>' +
        '<div class="giskard-btn-row">' +
        '<button id="plan-approve-btn" class="giskard-btn giskard-btn-primary">Aprobar y ejecutar</button>' +
        '<button id="plan-discard-btn" class="giskard-btn giskard-btn-secondary">Descartar</button>' +
        '</div>';
    messagesDiv.appendChild(card);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;

    const approveBtn = card.querySelector('#plan-approve-btn');
    const discardBtn = card.querySelector('#plan-discard-btn');
    let decided = false;
    if (approveBtn) {
        approveBtn.addEventListener('click', function () {
            if (decided) return;
            decided = true;
            approveBtn.disabled = true;
            if (discardBtn) discardBtn.disabled = true;
            approveBtn.textContent = 'Ejecutando…';
            // Feedback inmediato + burbuja propia: el host inicia un stream
            // nuevo y no debe reutilizar la respuesta que contenía el plan.
            if (typeof beginPlanExecution === 'function') {
                beginPlanExecution(modelName, tabId);
            }
            vscode.postMessage({
                type: 'approvePlan',
                plan: planText,
                model: modelName,
                tabId: tabId
            });
            card.remove();
        });
    }
    if (discardBtn) {
        discardBtn.addEventListener('click', function () {
            if (decided) return;
            decided = true;
            card.remove();
        });
    }
}

/** Fase 4a: serialize current tabs and persist them in the extension host */
function persistChatHistory() {
    try {
        // La pestaña activa vive en el DOM: sin este snapshot se persistía el
        // HTML viejo (la respuesta recién terminada se perdía al recargar).
        if (typeof saveCurrentTabState === 'function') saveCurrentTabState();
        const serializable = _subTabs.map(function (t) {
            return {
                id: t.id,
                title: t.title || '',
                model: t.model || '',
                messagesHtml: t.messagesHtml || '',
                rawText: t.rawText || ''
            };
        });
        vscode.postMessage({ type: 'saveChatHistory', tabs: serializable });
    } catch (e) {}
}

/** Fase 4a: restore persisted tabs from the extension host */
function restoreChatHistory(tabs) {
    if (!Array.isArray(tabs) || tabs.length === 0) return;
    try {
        const restored = tabs
            .filter(function (t) {
                return t && t.id && t.messagesHtml;
            })
            .map(function (t) {
                return {
                    id: String(t.id),
                    title: t.title || 'Chat',
                    model: t.model || '',
                    messagesHtml: String(t.messagesHtml),
                    rawText: t.rawText || '',
                    isGenerating: false
                };
            });
        if (restored.length === 0) return;
        _subTabs = restored;
        _subTabCounter = restored.length;
        _activeTabId = restored[0].id;

        const firstTab = restored[0];
        if (messagesDiv) {
            messagesDiv.innerHTML = firstTab.messagesHtml;
            // Un cierre durante el stream pudo persistir data-streaming="true".
            messagesDiv.querySelectorAll('.msg.bot[data-streaming]').forEach(function (el) {
                el.removeAttribute('data-streaming');
            });
        }
        // Wave 019: una pestaña persistida puede apuntar a un modelo que ya no
        // está habilitado (p. ej. bloqueado tras un 404). Si el catálogo ya
        // llegó, se reconcilia antes de restaurar para no reactivar el id muerto.
        const availableModels = _enabledModelsCache.map(cleanModelName).filter(Boolean);
        const preferredModel = firstTab.model || '';
        currentActiveModel =
            availableModels.length === 0
                ? preferredModel
                : availableModels.indexOf(preferredModel) >= 0
                  ? preferredModel
                  : availableModels[0];
        _subTabs.forEach(function (t) {
            if (availableModels.length > 0 && availableModels.indexOf(t.model) === -1) {
                t.model = currentActiveModel;
            }
        });
        refreshModelProviderBadge(); // wave 014: badge sigue al modelo restaurado
        currentBotRawText = firstTab.rawText || '';
        currentBotMsgDiv = null;

        if (activeModelName) {
            activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
        }
        // innerHTML no conserva los listeners: re-enganchar copiar, rutas y
        // bloques de código para que el historial restaurado sea interactivo.
        if (messagesDiv) {
            if (typeof attachCodeBlockActions === 'function') attachCodeBlockActions(messagesDiv);
            if (typeof attachFileClickHandlers === 'function') attachFileClickHandlers(messagesDiv);
        }
        renderSubTabs();
        renderPopoverLists();
        updateTokenCounter();
    } catch (e) {}
}

function getActiveBotMsgDiv(tabId) {
    const targetTabId = tabId || _activeTabId;
    if (targetTabId === _activeTabId) {
        if (currentBotMsgDiv && document.body.contains(currentBotMsgDiv)) {
            return currentBotMsgDiv;
        }
        const msgDiv = document.getElementById('messages');
        if (msgDiv) {
            let found = msgDiv.querySelector('.msg.bot[data-streaming="true"]');
            if (!found) {
                const botMsgs = msgDiv.querySelectorAll('.msg.bot');
                if (botMsgs.length > 0) found = botMsgs[botMsgs.length - 1];
            }
            if (found) {
                currentBotMsgDiv = found;
                return found;
            }
        }
    }
    return null;
}

function updateBotMessageDisplay(div, fullText, modelName, isStreaming, syncGlobal) {
    if (!div) return;
    // Los renders de pestañas en segundo plano NO deben pisar el acumulador
    // global de la pestaña activa.
    if (syncGlobal !== false) currentBotRawText = fullText;

    const activeModel = modelName || (modelSelect ? modelSelect.value : 'model');
    const modelTagHtml = '<div class="model-tag">🏷️ ' + escapeHtml(activeModel) + '</div>';

    // Wave 015: razonamiento y respuesta son burbujas distintas. El host
    // envuelve reasoning_content/thinking en <think>…</think>; aquí se extrae
    // a un bloque colapsable y el resto queda como respuesta visible.
    const split = splitThinkingBlocks(fullText);
    const thinking = split.thinking;
    const answer = split.answer;

    if (!split.hasThinking) {
        div.innerHTML =
            modelTagHtml + '<div class="answer-content">' + formatMarkdown(fullText) + '</div>';
        attachCodeBlockActions(div);
        attachFileClickHandlers(div);
        return;
    }

    // Conserva el estado del toggle y el scroll entre re-renderizados del stream
    const prevDetails = div.querySelector('details.think-box');
    const wasOpen = Boolean(prevDetails && prevDetails.open);
    const prevScroll = prevDetails
        ? (prevDetails.querySelector('.think-content') || {}).scrollTop || 0
        : 0;
    const openAttr = wasOpen ? ' open' : '';
    const label = isStreaming
        ? '💭 Pensamiento (razonando…)'
        : '💭 Pensamiento · ' + thinking.length.toLocaleString() + ' caracteres';

    div.innerHTML =
        modelTagHtml +
        '<details class="think-box"' +
        openAttr +
        '>' +
        '<summary><span class="think-label">' +
        label +
        '</span><span class="think-toggle">' +
        (wasOpen ? 'Ocultar' : 'Mostrar') +
        '</span></summary>' +
        '<div class="think-content">' +
        formatMarkdown(thinking) +
        '</div>' +
        '</details>' +
        (answer ? '<div class="answer-content">' + formatMarkdown(answer) + '</div>' : '');

    const details = div.querySelector('details.think-box');
    if (details) {
        const thinkContent = details.querySelector('.think-content');
        if (thinkContent && prevScroll) thinkContent.scrollTop = prevScroll;
        details.addEventListener('toggle', function () {
            const toggle = details.querySelector('.think-toggle');
            if (toggle) toggle.textContent = details.open ? 'Ocultar' : 'Mostrar';
        });
    }
    attachCodeBlockActions(div);
    attachFileClickHandlers(div);
}

/**
 * Coalesce de renders durante el stream: sin esto cada token re-parsea todo
 * el markdown acumulado (O(n²) en respuestas largas). 50ms mantiene la
 * sensación de streaming sin bloquear el webview.
 */
let _pendingStreamRender = null;
let _pendingStreamRenderTimer = null;

function scheduleStreamRender(div, text, modelName) {
    _pendingStreamRender = { div, text, modelName };
    if (_pendingStreamRenderTimer) return;
    _pendingStreamRenderTimer = setTimeout(function () {
        _pendingStreamRenderTimer = null;
        const pending = _pendingStreamRender;
        _pendingStreamRender = null;
        if (!pending || !pending.div) return;
        if (!document.body.contains(pending.div)) return;
        if (!pending.div.hasAttribute('data-streaming')) return;
        updateBotMessageDisplay(pending.div, pending.text, pending.modelName, true);
    }, 50);
}

/**
 * Coalesce de renders para pestañas EN SEGUNDO PLANO: el tab activo no está
 * en el DOM, así que se re-renderiza su HTML guardado cada 50ms en vez de
 * parsear markdown en cada token.
 */
const _pendingTabRenders = {};

function scheduleTabStreamRender(tab, modelName) {
    if (!tab || !tab.id || !tab.isGenerating) return;
    if (_pendingTabRenders[tab.id]) return;
    _pendingTabRenders[tab.id] = setTimeout(function () {
        delete _pendingTabRenders[tab.id];
        if (!tab.isGenerating) return;
        const tempContainer = document.createElement('div');
        tempContainer.innerHTML = tab.messagesHtml || '';
        let botDiv = tempContainer.querySelector('.msg.bot[data-streaming="true"]');
        if (!botDiv) {
            const botMsgs = tempContainer.querySelectorAll('.msg.bot');
            if (botMsgs.length > 0) botDiv = botMsgs[botMsgs.length - 1];
        }
        if (!botDiv) return;
        updateBotMessageDisplay(botDiv, tab.rawText, modelName || tab.model, true, false);
        tab.messagesHtml = tempContainer.innerHTML;
    }, 50);
}

function updateTokenCounter() {
    if (!messagesDiv || !tokenCounter) return;
    let totalChars = 0;
    messagesDiv.querySelectorAll('.msg').forEach((m) => (totalChars += m.textContent.length));
    const totalEstTokens = Math.ceil(totalChars / 4);

    const currentModel = currentActiveModel || '';
    const maxTokens = getModelMaxContext(currentModel);

    tokenCounter.textContent =
        '🔢 Tokens: ' + totalEstTokens.toLocaleString() + ' / ' + maxTokens.toLocaleString();
    tokenCounter.style.color = totalEstTokens > maxTokens * 0.8 ? '#ff6b6b' : 'inherit';
}
