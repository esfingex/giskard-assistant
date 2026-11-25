/**
 * Giskard Assistant — Webview: invocación de tools MCP (wave 088)
 *
 * Si la acción de una tool call no es built-in pero coincide con una tool de un
 * servidor MCP activo, se pide aprobación y se delega al host (`toolMcpCall`).
 * El resultado vuelve como `toolMcpResult` (chatToolResults).
 */

function tryMcpToolCall(action, call, rawCall) {
    const servers = typeof _mcpServersCache !== 'undefined' ? _mcpServersCache : [];
    const mcpTool = servers
        .filter(function (s) {
            return !s || s.isActive !== false;
        })
        .reduce(function (acc, s) {
            (s.tools || []).forEach(function (t) {
                if (t && t.enabled) {
                    acc.push({ server: s.name, name: t.name, desc: t.description });
                }
            });
            return acc;
        }, [])
        .filter(function (t) {
            return String(t.name) === String(action);
        })[0];
    if (!mcpTool) return false;

    const mcpArgs =
        (call && call.argsObject) ||
        (rawCall && rawCall.args && typeof rawCall.args === 'object' && !Array.isArray(rawCall.args)
            ? rawCall.args
            : {});

    const runMcp = function () {
        appendSystemMessage('🧩 Ejecutando tool MCP <code>' + escapeHtml(action) + '</code>…', '🧩');
        vscode.postMessage({ type: 'toolMcpCall', tool: action, args: mcpArgs, id: Date.now() });
    };
    if (typeof _toolPermissionMode !== 'undefined' && _toolPermissionMode === 'auto') {
        runMcp();
        return true;
    }
    showToolApprovalCard(
        'Ejecutar tool MCP: <code>' + escapeHtml(action) + '</code>',
        'Servidor: <code>' + escapeHtml(mcpTool.server) + '</code><br>' + escapeHtml(mcpTool.desc || ''),
        runMcp,
        function () {
            if (typeof queueToolFeedback === 'function') {
                queueToolFeedback('mcp ' + action, 'ERROR: el usuario descartó la tool MCP ' + action);
            }
        }
    );
    return true;
}
