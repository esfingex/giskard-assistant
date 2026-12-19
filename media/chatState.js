/**
 * Giskard Assistant VSCode Extension — Module: Shared State & DOM Registry
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatView.js (v4.3.0 wave 7b). Scope global compartido entre
 * scripts del webview (mismo patrón que chatUtils.js). Orden de carga importa:
 * chatUtils -> chatState -> chatTabs -> chatMessages -> connectionsView ->
 * mcpView -> chatRouter -> chatView.
 */

const modelPickerBtn = document.getElementById('model-picker-btn');
const modelPopoverCard = document.getElementById('model-popover-card');
const popoverSearchInput = document.getElementById('popover-search-input');
const popoverModelList = document.getElementById('popover-model-list');
const popoverOtherToggle = document.getElementById('popover-other-toggle');
const popoverOtherList = document.getElementById('popover-other-list');
const activeModelName = document.getElementById('active-model-name');
const accordionArrow = document.getElementById('accordion-arrow');

const messagesDiv = document.getElementById('messages');
// Wave 076: seguir el stream sólo si el usuario está abajo. Scroll manual
// arriba lo desactiva; volver al fondo lo reactiva (histéresis en chatView).
let _autoFollowStream = true;
const promptInput = document.getElementById('prompt');
const sendBtn = document.getElementById('send-btn');
const incFileCheckbox = document.getElementById('include-file') || document.getElementById('inc-file');
const openSettingsBtn = document.getElementById('open-settings-btn');
const closeModalBtn = document.getElementById('close-modal-btn');
const settingsModal = document.getElementById('settings-modal');
const cfgConnectorUrl = document.getElementById('cfg-connector-url');
const modelSelect = document.getElementById('model-select');
const chatModelSelect = document.getElementById('chat-model-select');

let _enabledModelsCache = [];
let _allModelsCache = [];
let _modelProviderMap = {}; // modelo → tag de proveedor (badge del picker)
let _toolPermissionMode = 'ask'; // permisos de tools: 'ask' (tarjeta) | 'auto'
let _isolateHistory = false; // wave 038: historial aislado por (modelo, proveedor)
let _toolApprovalTimeout = 0; // wave 043: 0 = la tarjeta espera sin límite (decisión del operador)
let _autoCheckAfterWrite = false; // wave 100: correr el chequeo del proyecto tras escribir

function cleanModelName(m) {
    if (!m) return '';
    if (typeof m === 'string') return m.trim();
    if (typeof m === 'object') return (m.name || m.id || m.label || m.model || '').trim();
    return String(m).trim();
}

/**
 * Reconciliación del modelo activo: si el modelo elegido desaparece del
 * catálogo habilitado (conexión borrada, modelo deshabilitado, 404 de NIM…),
 * el chat no debe quedarse apuntando a un id inexistente. Se cae al primer
 * modelo disponible y se corrigen también los modelos de las sub-pestañas.
 */
function reconcileActiveModel() {
    const available = _enabledModelsCache.map(cleanModelName).filter(Boolean);
    if (available.length === 0) {
        currentActiveModel = '';
        return;
    }
    if (!currentActiveModel || available.indexOf(currentActiveModel) === -1) {
        currentActiveModel = available[0];
    }
    _subTabs.forEach(function (t) {
        if (!t.model || available.indexOf(t.model) === -1) t.model = currentActiveModel;
    });
    if (activeModelName) {
        activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
    }
}

/**
 * Wave 019: devuelve un modelo realmente habilitado antes de enviar. Si el
 * activo desapareció del catálogo (404 bloqueado, conexión borrada), cae al
 * primero disponible. Sin catálogo cargado todavía respeta el id actual: el
 * host lo valida y bloquea sin volver a golpear al proveedor.
 */
function ensureActiveModelSelectable() {
    const available = _enabledModelsCache.map(cleanModelName).filter(Boolean);
    if (available.length === 0) return currentActiveModel;
    if (!currentActiveModel || available.indexOf(currentActiveModel) === -1) {
        currentActiveModel = available[0];
    }
    _subTabs.forEach(function (t) {
        if (!t.model || available.indexOf(t.model) === -1) t.model = currentActiveModel;
    });
    if (activeModelName) {
        activeModelName.textContent = '🤖 ' + (currentActiveModel || 'Modelo');
    }
    return currentActiveModel;
}

// ── Internal Sub-Tabs State Management ──────────────────────────────
// Wave 086: cada chat tiene un id estable; el harness graba UNA cassette por
// chat y la borra cuando tirás el chat a la basura.
let _subTabs = [
    {
        id: 'tab-1',
        title: 'Chat 1',
        model: '',
        messagesHtml: '',
        chatId: 'chat-' + Math.random().toString(36).slice(2, 10)
    }
];
let _activeTabId = 'tab-1';
let _subTabCounter = 1;

const newChatBtn = document.getElementById('new-chat-btn');
if (newChatBtn) {
    newChatBtn.addEventListener('click', function () {
        createNewSubTab();
    });
}

const addCtxBtn = document.getElementById('add-ctx-btn');
const compressBtn = document.getElementById('compress-btn');
const tokenCounter = document.getElementById('token-counter');
const ctxMenu = document.getElementById('context-menu');
const offlineBadge = document.getElementById('offline-badge');
const clearCtxBtn = document.getElementById('clear-ctx-btn');

const tabBtnLocal = document.getElementById('tab-btn-local');
const tabBtnRemote = document.getElementById('tab-btn-remote');
const tabBtnMcp = document.getElementById('tab-btn-mcp');
const tabBtnExclusions = document.getElementById('tab-btn-exclusions');
const tabBtnPalette = document.getElementById('tab-btn-palette');

const palTextColor = document.getElementById('palette-text-color');
const palHeaderColor = document.getElementById('palette-header-color');
const palAccentColor = document.getElementById('palette-accent-color');
const palUserBg = document.getElementById('palette-user-bg');
const palBotBg = document.getElementById('palette-bot-bg');
const palThinkBg = document.getElementById('palette-think-bg');

const btnWhite = document.getElementById('preset-white');
const btnCyan = document.getElementById('preset-cyan');
const btnEmerald = document.getElementById('preset-emerald');
const btnPurple = document.getElementById('preset-purple');

let currentBotMsgDiv = null;
let currentBotRawText = '';
let currentActiveModel = '';
let selectedContextType = 'none';
let _readFilesBatch = [];
let _readFileTimer = null;
// Wave 062: el usuario apretó Stop; ningún follow-up automático debe reanudar.
let _userStoppedGeneration = false;
// Wave 042: resiliencia del follow-up post-aprobación — si el proveedor
// corta la conexión sobre el auto-envío que debería informar el resultado
// de la tool, el resultado NO se pierde: se re-encola y se re-intenta UNA
// vez (a partir de ahí queda pendiente para el próximo envío manual).
let _pendingFollowUpBatch = null;
let _followUpRetried = false;
/** Wave 042: labels de tools cuyo follow-up ya falló una vez — NO se re-autointentan (anti-loop real). */
let _failedFollowUpLabels = new Set();
let _toolReinjectCount = 0; // anti-loop (wave 013): rondas automáticas consumidas en el turno del usuario
let _maxToolRounds = 24; // fusible anti-bucle (wave 023): configurable vía giskard-assistant.maxToolRounds
let _toolContextTokens = 16000; // presupuesto real por tokens (wave 023): lo fija el host según el modelo
let _turnToolResults = []; // resultados acumulados del turno: [{path, content}] (dedupe por path)
let _toolBudgetNoticed = false; // aviso de omisión por presupuesto: solo una vez por turno
let _malformedToolRetries = 0; // wave 134: re-pedidas de un tool call mal formado (máx. 1 por turno del usuario)

var _connBadgeState = { mode: '', tag: '' }; // último connectionMode/connectionTag recibido en modelsList

/**
 * Wave 014: el badge del chat refleja el PROVEEDOR DEL MODELO ACTIVO, no la
 * conexión global — antes se clavaba en el modo de la conexión y no cambiaba
 * al cambiar de modelo en el picker. Deriva del mapa modelo→tag del
 * modelsList; sin modelo conocido, cae al modo de conexión recibido.
 */
function refreshModelProviderBadge() {
    if (!offlineBadge) return;
    const model = cleanModelName(currentActiveModel || '');
    const tag = (model && _modelProviderMap[model] ? _modelProviderMap[model] : '').toUpperCase();
    offlineBadge.style.display = 'inline-block';
    if (tag === 'GISKARD') {
        offlineBadge.textContent = '🛡️ Backend local';
        offlineBadge.title = 'Conector de backend local activo — modelo: ' + (model || 'sin modelo');
    } else if (tag === 'OLLAMA') {
        offlineBadge.textContent = '⚡ Ollama';
        offlineBadge.title = 'Modelo local Ollama: ' + model;
    } else if (tag) {
        offlineBadge.textContent = '🌐 ' + tag;
        offlineBadge.title = 'Proveedor del modelo ' + (model || '') + ': ' + tag;
    } else if (_connBadgeState.mode === 'giskardSysActive') {
        offlineBadge.textContent = '🛡️ Backend local';
        offlineBadge.title = 'Conector de backend local activo con Sandbox Jail';
    } else if (_connBadgeState.mode === 'remoteActive' && _connBadgeState.tag) {
        offlineBadge.textContent = '🌐 ' + _connBadgeState.tag.toUpperCase();
        offlineBadge.title = 'Conexión remota activa: ' + _connBadgeState.tag.toUpperCase();
    } else {
        offlineBadge.textContent = '⚡ Ollama Directo';
        offlineBadge.title = 'Modo Ollama local directo (puerto 11434)';
    }
}

function getModelMaxContext(modelName) {
    const m = (modelName || '').toLowerCase().trim();
    return m.startsWith('local:') ? 32768 : 128000;
}

const ctxMedia = document.getElementById('ctx-media');
if (ctxMedia)
    ctxMedia.addEventListener('click', () => {
        selectedContextType = 'media';
        addCtxBtn.textContent = '✓ +media';
        if (ctxMenu) ctxMenu.style.display = 'none';
    });

const ctxMentions = document.getElementById('ctx-mentions');
if (ctxMentions)
    ctxMentions.addEventListener('click', () => {
        selectedContextType = 'mentions';
        addCtxBtn.textContent = '✓ +mentions';
        if (ctxMenu) ctxMenu.style.display = 'none';
    });

const ctxGraphify = document.getElementById('ctx-graphify');

const ctxSkills = document.getElementById('ctx-skills');

const ctxCheck = document.getElementById('ctx-action-check');
if (ctxCheck)
    ctxCheck.addEventListener('click', () => {
        vscode.postMessage({ type: 'actionBtn', action: 'cargo check' });
        if (ctxMenu) ctxMenu.style.display = 'none';
    });

const ctxPython = document.getElementById('ctx-action-python');
const stopBtn = document.getElementById('stop-btn');
