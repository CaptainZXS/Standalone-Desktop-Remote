/* Media Remote — WebView remote UI logic.
 *
 * The UI is deliberately framework-free. The Android shell scans the local
 * network for the receiver (UDP discovery exposed through the AndroidRemote
 * bridge), the app connects to the discovered WebSocket, sends whitelisted
 * command IDs and renders the receiver's result. The receiver remains the
 * single source of truth for keyboard shortcuts; the built-in presets in
 * keybindings.js (Default Remote and Emby Media Server) map remote actions to
 * whitelisted receiver command IDs and persist per-preset overrides without
 * touching other presets.
 */
(function () {
    'use strict';

    var STORAGE_KEY = 'mediaRemote.connection.v1';
    var keybindings = window.MediaRemoteKeybindings;
    var COMMAND_META = keybindings.COMMAND_META;
    var ACTIONS = keybindings.ACTIONS;
    var PRESETS = keybindings.PRESETS;
    var PRESET_ORDER = keybindings.PRESET_ORDER;
    var DEFAULT_PORT = 8765;
    var CONNECT_TIMEOUT_MS = 7500;
    var COMMAND_TIMEOUT_MS = 5000;
    var REPEAT_DELAY_MS = 420;
    var REPEAT_INTERVAL_MS = 150;
    var MAX_PENDING = 24;
    var DISCOVERY_FALLBACK_MS = 4500;
    var DISCOVERY_RETRY_MS = 1600;

    var ERROR_TEXT = {
        INJECTION_FAILED: 'Windows rejected the key input. Try again.',
        QUEUE_BUSY: 'Too many commands at once — slow down.',
        RATE_LIMITED: 'Too many commands — wait a moment.',
        AUTH_REQUIRED: 'Pairing required — scanning for the receiver again.',
        AUTH_FAILED: 'Receiver rejected pairing — scanning again.',
        UNKNOWN_COMMAND: 'That control is not enabled on the receiver.',
        BAD_REQUEST: 'The receiver could not read that command.'
    };

    var state = {
        config: loadConfig(),
        presetStore: keybindings.loadStore(window.localStorage),
        ws: null,
        wsState: 'offline', // offline | connecting | connected
        authenticated: false,
        authFailed: false,
        connectTimeout: null,
        pending: new Map(),
        sequence: 0,
        target: null,
        receiverCommands: null,
        receiverVersion: '',
        receiverDryRun: false,
        lastConnectError: '',
        toastTimer: null,
        statusSpinnerTimer: null,
        statusRequested: false,
        lastErrorCode: '',
        lastErrorAt: 0,
        scanning: false,
        scanFallbackTimer: null,
        scanRetryTimer: null
    };

    var el = {};

    // ---------------------------------------------------------------------
    // Config + address parsing
    // ---------------------------------------------------------------------

    function loadConfig() {
        var fallback = { host: '', port: DEFAULT_PORT, pin: '' };
        try {
            var raw = window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return fallback;
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return fallback;
            var host = typeof parsed.host === 'string' ? parsed.host.trim() : '';
            var port = Number(parsed.port);
            var pin = typeof parsed.pin === 'string' ? parsed.pin : '';
            if (!host) return fallback;
            if (!isFinite(port) || port < 1 || port > 65535) port = DEFAULT_PORT;
            return { host: host, port: Math.floor(port), pin: pin };
        } catch (e) {
            return fallback;
        }
    }

    function persistConfig() {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
        } catch (e) {
            // Storage may be unavailable in a locked-down WebView; the session still works.
        }
    }

    function formatHostForUrl(host) {
        if (!host) return '';
        if (host.indexOf(':') !== -1 && host.charAt(0) !== '[') {
            return '[' + host + ']';
        }
        return host;
    }

    function formatAddress(cfg) {
        if (!cfg || !cfg.host) return '';
        return formatHostForUrl(cfg.host) + ':' + cfg.port;
    }

    // ---------------------------------------------------------------------
    // Presets and custom keybinds
    // ---------------------------------------------------------------------

    function activePreset() {
        return keybindings.getPreset(state.presetStore.activePreset);
    }

    function persistPresetStore() {
        keybindings.saveStore(window.localStorage, state.presetStore);
    }

    function activeBinding(actionId) {
        return keybindings.getBinding(state.presetStore, actionId);
    }

    function updateBindingHints() {
        var hints = document.querySelectorAll('[data-hint]');
        for (var i = 0; i < hints.length; i++) {
            var hintEl = hints[i];
            var actionId = hintEl.getAttribute('data-hint');
            var binding = activeBinding(actionId);
            var info = binding ? COMMAND_META[binding] : null;
            if (info && typeof info.shortcut === 'string' && info.shortcut) {
                hintEl.textContent = info.shortcut;
            }
        }
    }

    function updatePlayNote() {
        var binding = activeBinding('play.toggle');
        var info = binding ? COMMAND_META[binding] : null;
        if (el.playNote && info && typeof info.shortcut === 'string') {
            el.playNote.textContent = info.shortcut + ' to play / pause';
        }
    }

    function updatePresetUi() {
        var preset = activePreset();
        if (el.presetExtras) el.presetExtras.hidden = preset.showExtras !== true;
        if (el.presetBtn) {
            el.presetBtn.setAttribute('aria-label', 'Presets and custom keybinds. Active preset: ' + preset.name);
            el.presetBtn.setAttribute('title', 'Presets & keybinds — ' + preset.name);
        }
        updateBindingHints();
        updatePlayNote();
    }

    function buildPresetOptions(select) {
        while (select.firstChild) select.removeChild(select.firstChild);
        PRESET_ORDER.forEach(function (id) {
            var preset = PRESETS[id];
            if (!preset) return;
            var option = document.createElement('option');
            option.value = id;
            option.textContent = preset.name;
            select.appendChild(option);
        });
    }

    function renderPresetBindings() {
        if (!el.presetBindings) return;
        while (el.presetBindings.firstChild) el.presetBindings.removeChild(el.presetBindings.firstChild);

        var preset = activePreset();
        ACTIONS.forEach(function (action) {
            var row = document.createElement('div');
            row.className = 'binding-row';
            var current = activeBinding(action.id);
            var builtin = preset.bindings[action.id];
            row.setAttribute('data-custom', current !== builtin ? 'true' : 'false');

            var label = document.createElement('span');
            label.className = 'binding-label';
            label.textContent = action.label;

            var select = document.createElement('select');
            select.className = 'binding-select';
            select.setAttribute('data-action', action.id);
            select.setAttribute('aria-label', 'Shortcut for ' + action.label);
            Object.keys(COMMAND_META).forEach(function (commandId) {
                var info = COMMAND_META[commandId];
                var option = document.createElement('option');
                option.value = commandId;
                option.textContent = info.label + ' — ' + info.shortcut;
                select.appendChild(option);
            });
            select.value = current;
            select.addEventListener('change', function () {
                if (!keybindings.setBinding(state.presetStore, action.id, select.value)) return;
                persistPresetStore();
                updateBindingHints();
                updatePlayNote();
                row.setAttribute('data-custom', select.value !== preset.bindings[action.id] ? 'true' : 'false');
                showToast(action.label + ' saved', 'ok', 900);
            });

            row.appendChild(label);
            row.appendChild(select);
            el.presetBindings.appendChild(row);
        });
    }

    function renderPresetSheet() {
        if (!el.presetSheet) return;
        if (el.presetSelect) {
            buildPresetOptions(el.presetSelect);
            el.presetSelect.value = state.presetStore.activePreset;
        }
        var preset = activePreset();
        if (el.presetNote) el.presetNote.textContent = preset.description || '';
        renderPresetBindings();
    }

    function openPresetSheet() {
        if (!el.presetSheet) return;
        renderPresetSheet();
        el.presetSheet.hidden = false;
        document.body.classList.add('sheet-open');
        if (el.presetCloseBtn) {
            try { el.presetCloseBtn.focus(); } catch (e) { /* ignore */ }
        }
    }

    function closePresetSheet() {
        if (!el.presetSheet) return;
        el.presetSheet.hidden = true;
        document.body.classList.remove('sheet-open');
    }

    // ---------------------------------------------------------------------
    // Connection lifecycle
    // ---------------------------------------------------------------------

    function socketUrl(cfg) {
        return 'ws://' + formatHostForUrl(cfg.host) + ':' + cfg.port + '/ws';
    }

    function isConnected() {
        return state.wsState === 'connected' && state.authenticated === true &&
            state.ws !== null && state.ws.readyState === 1;
    }

    function clearTimer(timer) {
        if (timer !== null && timer !== undefined) {
            window.clearTimeout(timer);
        }
        return null;
    }

    function clearConnectTimeout() {
        state.connectTimeout = clearTimer(state.connectTimeout);
    }

    function clearPending() {
        state.pending.forEach(function (pending) {
            window.clearTimeout(pending.timeout);
        });
        state.pending.clear();
    }

    function clearScanTimers() {
        state.scanFallbackTimer = clearTimer(state.scanFallbackTimer);
        state.scanRetryTimer = clearTimer(state.scanRetryTimer);
    }

    function connect(options) {
        options = options || {};
        var cfg = state.config;

        if (!cfg || !cfg.host || !cfg.pin) {
            startDiscovery();
            updateUI();
            return;
        }

        clearConnectTimeout();
        clearScanTimers();
        state.scanning = false;

        if (options.reset) {
            state.authFailed = false;
            state.lastConnectError = '';
        }

        // Detach any previous socket so its callbacks cannot affect this attempt.
        var previous = state.ws;
        if (previous) {
            state.ws = null;
            previous.onopen = null;
            previous.onmessage = null;
            previous.onerror = null;
            previous.onclose = null;
            try {
                previous.close();
            } catch (e) {
                // Already closed.
            }
        }

        clearPending();
        state.authenticated = false;
        state.target = null;
        state.wsState = 'connecting';
        state.statusRequested = false;
        state.lastErrorCode = '';
        updateUI();

        var ws;
        try {
            ws = new WebSocket(socketUrl(cfg));
        } catch (e) {
            state.wsState = 'offline';
            state.lastConnectError = 'Invalid receiver address';
            updateUI();
            scheduleScan(DISCOVERY_RETRY_MS);
            return;
        }

        state.ws = ws;

        state.connectTimeout = window.setTimeout(function () {
            if (state.ws !== ws || state.authenticated) return;
            state.lastConnectError = 'Connection timed out';
            try {
                ws.close();
            } catch (e) {
                // Already closed.
            }
        }, CONNECT_TIMEOUT_MS);

        ws.onopen = function () {
            if (state.ws !== ws) return;
            try {
                ws.send(JSON.stringify({
                    type: 'auth',
                    pin: cfg.pin,
                    client: 'android-webview',
                    version: '1.2.0'
                }));
            } catch (e) {
                try { ws.close(); } catch (closeError) { /* ignore */ }
            }
        };

        ws.onmessage = function (event) {
            if (state.ws !== ws) return;
            var message;
            try {
                message = JSON.parse(String(event.data));
            } catch (e) {
                return;
            }
            if (!message || typeof message !== 'object') return;
            handleMessage(message, ws);
        };

        ws.onerror = function () {
            if (state.ws !== ws) return;
            state.lastConnectError = 'PC unreachable';
        };

        ws.onclose = function (event) {
            if (state.ws !== ws) return;
            handleSocketClose(event);
        };
    }

    function handleSocketClose(event) {
        clearConnectTimeout();
        state.ws = null;
        state.authenticated = false;
        state.target = null;
        clearPending();
        stopStatusSpinner();

        if (state.authFailed) {
            state.wsState = 'error';
            state.lastConnectError = 'Pairing rejected';
            scheduleScan(500);
        } else {
            state.wsState = 'offline';
            if (!state.lastConnectError) state.lastConnectError = 'PC unreachable';
            scheduleScan(900);
        }
        updateUI();
    }

    // ---------------------------------------------------------------------
    // LAN discovery (performed by the native Android shell)
    // ---------------------------------------------------------------------

    function startDiscovery() {
        if (state.scanning || isConnected() || state.wsState === 'connecting') return;

        var bridge = window.AndroidRemote;
        if (!bridge || typeof bridge.startDiscovery !== 'function') {
            state.lastConnectError = 'LAN scan unavailable';
            updateUI();
            return;
        }

        state.scanRetryTimer = clearTimer(state.scanRetryTimer);
        state.scanFallbackTimer = clearTimer(state.scanFallbackTimer);
        state.scanning = true;
        state.lastConnectError = '';
        updateUI();

        try {
            bridge.startDiscovery();
        } catch (e) {
            state.scanning = false;
            state.lastConnectError = 'LAN scan failed';
            updateUI();
            scheduleScan(DISCOVERY_RETRY_MS);
            return;
        }

        // If the native shell never answers, retry instead of staying "Scanning" forever.
        state.scanFallbackTimer = window.setTimeout(function () {
            state.scanFallbackTimer = null;
            if (!state.scanning) return;
            state.scanning = false;
            state.lastConnectError = 'No receiver found';
            updateUI();
            scheduleScan(DISCOVERY_RETRY_MS);
        }, DISCOVERY_FALLBACK_MS);
    }

    function scheduleScan(delay) {
        if (state.scanRetryTimer || state.scanFallbackTimer || state.scanning || isConnected()) return;
        if (state.wsState === 'connecting') return;
        state.scanRetryTimer = window.setTimeout(function () {
            state.scanRetryTimer = null;
            startDiscovery();
        }, delay == null ? DISCOVERY_RETRY_MS : delay);
        updateUI();
    }

    function rescanNow() {
        state.authFailed = false;
        state.lastConnectError = '';
        clearScanTimers();
        state.scanning = false;

        var ws = state.ws;
        if (ws) {
            state.ws = null;
            ws.onopen = null;
            ws.onmessage = null;
            ws.onerror = null;
            ws.onclose = null;
            try {
                ws.close(1000, 'rescan');
            } catch (e) {
                // Already closed.
            }
        }

        clearConnectTimeout();
        clearPending();
        state.authenticated = false;
        state.target = null;
        state.wsState = 'offline';
        startDiscovery();
    }

    function pickReceiver(list) {
        var valid = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            var host = typeof item.host === 'string' ? item.host.trim() : '';
            var port = Number(item.port);
            if (!host || !isFinite(port) || port < 1 || port > 65535) continue;
            valid.push(item);
        }
        if (valid.length === 0) return null;

        // Prefer the receiver this app was last connected to.
        if (state.config && state.config.host) {
            for (var j = 0; j < valid.length; j++) {
                if (valid[j].host === state.config.host &&
                    Number(valid[j].port) === state.config.port) {
                    return valid[j];
                }
            }
        }
        // Otherwise prefer a real (non dry-run) receiver.
        for (var k = 0; k < valid.length; k++) {
            if (valid[k].dryRun !== true) return valid[k];
        }
        return valid[0];
    }

    function finishDiscovery(raw) {
        state.scanFallbackTimer = clearTimer(state.scanFallbackTimer);
        state.scanning = false;

        var list = [];
        try {
            var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (Array.isArray(parsed)) list = parsed;
        } catch (e) {
            list = [];
        }

        var chosen = pickReceiver(list);
        if (!chosen) {
            state.lastConnectError = 'No receiver found';
            updateUI();
            scheduleScan(DISCOVERY_RETRY_MS);
            return;
        }

        var host = typeof chosen.host === 'string' ? chosen.host.trim() : '';
        var port = Number(chosen.port);
        var pin = typeof chosen.pin === 'string' ? chosen.pin : '';
        if (!host || !isFinite(port) || port < 1 || port > 65535 || !pin) {
            state.lastConnectError = 'No receiver found';
            updateUI();
            scheduleScan(DISCOVERY_RETRY_MS);
            return;
        }

        var previous = state.config || {};
        var same = previous.host === host && previous.port === Math.floor(port) && previous.pin === pin;

        state.config = { host: host, port: Math.floor(port), pin: pin };
        state.receiverDryRun = chosen.dryRun === true;
        persistConfig();
        state.authFailed = false;
        state.lastConnectError = '';

        if (same && (state.wsState === 'connecting' || isConnected())) {
            updateUI();
            return;
        }
        connect({ reset: true });
    }

    // ---------------------------------------------------------------------
    // Receiver messages
    // ---------------------------------------------------------------------

    function normalizeTarget(target) {
        if (!target || typeof target !== 'object') return null;
        return {
            detected: target.detected === true,
            title: typeof target.title === 'string' ? target.title : '',
            process: typeof target.process === 'string' ? target.process : '',
            minimized: target.minimized === true
        };
    }

    function handleMessage(message, ws) {
        if (message.type === 'ready') {
            clearConnectTimeout();
            clearScanTimers();
            state.scanning = false;
            state.authenticated = true;
            state.wsState = 'connected';
            state.authFailed = false;
            state.lastConnectError = '';
            state.receiverVersion = typeof message.version === 'string' ? message.version : '';
            state.receiverDryRun = message.dryRun === true;
            state.target = normalizeTarget(message.target);
            if (message.commands && typeof message.commands === 'object') {
                applyReceiverCommands(message.commands);
            }

            updateUI();
            if (state.receiverDryRun) {
                showToast('Receiver is in DRY-RUN mode — keys will not reach Windows.', 'error', 2600);
            } else {
                showToast('Connected to PC', 'ok', 1000);
            }
            return;
        }

        if (message.type === 'status') {
            state.target = normalizeTarget(message.target);
            state.statusRequested = false;
            stopStatusSpinner();
            updateUI();
            return;
        }

        if (message.type === 'result') {
            handleCommandResult(message);
            return;
        }

        if (message.type === 'error') {
            if (message.code === 'AUTH_FAILED') {
                clearConnectTimeout();
                state.authFailed = true;
                state.authenticated = false;
                state.wsState = 'error';
                state.lastConnectError = 'Pairing rejected';
                updateUI();
                showToast('Receiver rejected pairing — scanning again.', 'error', 2200);
                try { ws.close(); } catch (e) { /* ignore */ }
                return;
            }
            if (message.code === 'AUTH_REQUIRED') {
                try { ws.close(); } catch (e) { /* ignore */ }
                scheduleScan(500);
                return;
            }
            showToast(typeof message.message === 'string' ? message.message : 'Receiver error.', 'error', 2200);
            return;
        }
    }

    function applyReceiverCommands(commands) {
        state.receiverCommands = commands;
        keybindings.mergeReceiverCommands(commands);
        updateBindingHints();
        updatePlayNote();
        if (el.presetSheet && !el.presetSheet.hidden) {
            renderPresetSheet();
        }
    }

    function handleCommandResult(message) {
        if (message.target) {
            state.target = normalizeTarget(message.target);
            updateUI();
        }

        var pending = state.pending.get(message.id);
        if (!pending) return;
        window.clearTimeout(pending.timeout);
        state.pending.delete(message.id);

        if (message.ok === true) {
            if (!pending.quiet) {
                showToast(pending.label + ' sent', 'ok', 850);
            }
            return;
        }

        var code = typeof message.code === 'string' ? message.code : 'ERROR';
        var now = Date.now();
        if (pending.quiet && state.lastErrorCode === code && now - state.lastErrorAt < 1300) {
            return;
        }
        state.lastErrorCode = code;
        state.lastErrorAt = now;

        var text = ERROR_TEXT[code] || (typeof message.message === 'string' && message.message) || 'Command failed.';
        showToast(text, 'error', 2500);
    }

    // ---------------------------------------------------------------------
    // Sending commands
    // ---------------------------------------------------------------------

    function pulse(button, duration) {
        if (!button) return;
        if (button._pulseTimer) window.clearTimeout(button._pulseTimer);
        button.classList.add('is-pressed');
        button._pulseTimer = window.setTimeout(function () {
            button.classList.remove('is-pressed');
            button._pulseTimer = null;
        }, duration || 120);
    }

    function sendCommand(actionId, button, options) {
        options = options || {};
        var action = keybindings.getAction(actionId);
        if (!action) return;
        var commandId = activeBinding(actionId);
        if (!commandId || !COMMAND_META[commandId]) {
            showToast('That shortcut is not available on the receiver.', 'error', 2200);
            return;
        }

        if (!isConnected()) {
            if (state.wsState === 'connecting') {
                showToast('Connecting to PC…', 'info', 1200);
            } else if (state.scanning) {
                showToast('Scanning for receiver on your PC…', 'info', 1400);
            } else {
                startDiscovery();
                showToast('Scanning for receiver on your PC…', 'info', 1400);
            }
            return;
        }

        if (state.pending.size >= MAX_PENDING) {
            showToast('Slow down — still sending to the PC.', 'error', 1400);
            return;
        }

        var id = 'c' + (++state.sequence) + '_' + Date.now().toString(36);
        var quiet = options.quiet === true;
        var timeout = window.setTimeout(function () {
            if (!state.pending.has(id)) return;
            state.pending.delete(id);
            if (!quiet) {
                showToast('No response from the receiver — check the PC.', 'error', 2200);
            }
        }, COMMAND_TIMEOUT_MS);

        state.pending.set(id, {
            command: commandId,
            action: actionId,
            label: action.label,
            quiet: quiet,
            timeout: timeout
        });

        try {
            state.ws.send(JSON.stringify({ type: 'command', id: id, command: commandId }));
        } catch (e) {
            window.clearTimeout(timeout);
            state.pending.delete(id);
            showToast('Could not send the command — reconnecting.', 'error', 1900);
            try { state.ws.close(); } catch (closeError) { /* ignore */ }
            return;
        }

        if (navigator.vibrate) {
            try { navigator.vibrate(quiet ? 4 : 8); } catch (e) { /* ignore */ }
        }
        if (!quiet && !options.skipPulse) pulse(button, 120);
    }

    function requestStatus() {
        if (!isConnected()) {
            rescanNow();
            return;
        }
        if (state.statusRequested) return;
        state.statusRequested = true;
        startStatusSpinner();
        try {
            state.ws.send(JSON.stringify({ type: 'status' }));
        } catch (e) {
            state.statusRequested = false;
            stopStatusSpinner();
            return;
        }
        state.statusSpinnerTimer = window.setTimeout(function () {
            state.statusRequested = false;
            stopStatusSpinner();
        }, 2500);
    }

    function startStatusSpinner() {
        if (el.targetRefresh) el.targetRefresh.classList.add('is-spinning');
    }

    function stopStatusSpinner() {
        state.statusSpinnerTimer = clearTimer(state.statusSpinnerTimer);
        state.statusRequested = false;
        if (el.targetRefresh) el.targetRefresh.classList.remove('is-spinning');
    }

    // ---------------------------------------------------------------------
    // Rendering
    // ---------------------------------------------------------------------

    function updateUI() {
        if (!el.statusPill) return;

        var pillState;
        var pillLabel;
        var pillAria;
        var targetState;
        var targetText = '';
        var targetTitle = '';
        var address = formatAddress(state.config);

        if (state.wsState === 'connected') {
            pillState = 'connected';
            pillLabel = 'Connected';
            pillAria = 'Connection status: Connected to PC. Tap to refresh status.';

            if (state.target && state.target.detected) {
                targetState = 'ready';
                if (state.target.minimized) {
                    targetText = 'Active PC window minimized';
                } else if (state.target.process) {
                    targetText = 'Active PC window · ' + state.target.process;
                } else {
                    targetText = 'Active PC window detected';
                }
                targetTitle = [state.target.title, state.target.process].filter(Boolean).join(' — ');
            } else if (state.target) {
                targetState = 'warning';
                targetText = 'No active PC window reported — commands still work';
                targetTitle = 'The receiver did not report a foreground window.';
            } else {
                targetState = 'warning';
                targetText = 'Checking the active PC window…';
            }

            if (state.receiverDryRun) {
                targetState = 'warning';
                targetText = 'Receiver is in DRY-RUN mode — keys will not reach Windows';
                targetTitle = 'Restart the receiver without --dry-run on the PC.';
            }
        } else if (state.wsState === 'connecting') {
            pillState = 'connecting';
            pillLabel = 'Linking';
            pillAria = 'Connection status: Connecting to PC.';
            targetState = 'connecting';
            targetText = address ? 'Connecting to ' + address + '…' : 'Connecting…';
            targetTitle = targetText;
        } else if (state.scanning) {
            pillState = 'connecting';
            pillLabel = 'Scanning';
            pillAria = 'Connection status: Scanning for the receiver on the local network.';
            targetState = 'connecting';
            targetText = 'Scanning for receiver on your PC…';
            targetTitle = targetText;
        } else if (state.authFailed) {
            pillState = 'error';
            pillLabel = 'Pairing';
            pillAria = 'Connection status: Pairing rejected. Tap to scan again.';
            targetState = 'error';
            targetText = 'Receiver rejected pairing — scanning again…';
            targetTitle = 'The receiver rejected the pairing PIN. The app will rescan.';
        } else {
            pillState = 'offline';
            pillLabel = 'Offline';
            pillAria = 'Connection status: Offline. Tap to scan for the receiver.';
            targetState = 'offline';
            if (!state.config.host) {
                targetText = 'Looking for the receiver on your PC…';
            } else if (state.lastConnectError) {
                targetText = 'Receiver not found — tap to scan again';
            } else {
                targetText = 'Not connected · ' + address;
            }
            targetTitle = targetText;
        }

        el.statusPill.setAttribute('data-state', pillState);
        el.statusLabel.textContent = pillLabel;
        el.statusPill.setAttribute('aria-label', pillAria);

        el.targetBar.setAttribute('data-state', targetState);
        el.targetText.textContent = targetText;
        if (targetTitle) {
            el.targetBar.setAttribute('title', targetTitle);
        } else {
            el.targetBar.removeAttribute('title');
        }
    }

    function showToast(text, kind, duration) {
        if (!el.toast) return;
        el.toast.textContent = text;
        el.toast.setAttribute('data-kind', kind || 'ok');
        el.toast.classList.add('is-visible');
        if (state.toastTimer) window.clearTimeout(state.toastTimer);
        state.toastTimer = window.setTimeout(function () {
            el.toast.classList.remove('is-visible');
            state.toastTimer = null;
        }, duration || 1400);
    }

    // ---------------------------------------------------------------------
    // Event binding + boot
    // ---------------------------------------------------------------------

    function bindRepeatButton(button, command) {
        var active = false;
        var delayTimer = null;
        var intervalTimer = null;

        function stop() {
            if (!active) return;
            active = false;
            if (delayTimer) window.clearTimeout(delayTimer);
            if (intervalTimer) window.clearInterval(intervalTimer);
            delayTimer = null;
            intervalTimer = null;
            button.classList.remove('is-pressed');
        }

        function begin(event) {
            if (active) return;
            if (event && typeof event.button === 'number' && event.button !== 0) return;
            active = true;
            if (event && typeof event.pointerId === 'number' && button.setPointerCapture) {
                try { button.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
            }
            button.classList.add('is-pressed');
            sendCommand(command, button, { quiet: false, skipPulse: true });

            delayTimer = window.setTimeout(function () {
                if (!active) return;
                intervalTimer = window.setInterval(function () {
                    if (!active) return;
                    if (!isConnected()) {
                        stop();
                        return;
                    }
                    sendCommand(command, button, { quiet: true });
                }, REPEAT_INTERVAL_MS);
            }, REPEAT_DELAY_MS);
        }

        button.addEventListener('pointerdown', function (event) {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            event.preventDefault();
            begin(event);
        });
        button.addEventListener('pointerup', stop);
        button.addEventListener('pointercancel', stop);
        button.addEventListener('lostpointercapture', stop);
        button.addEventListener('click', function (event) {
            event.preventDefault();
        });
        button.addEventListener('keydown', function (event) {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (event.repeat) return;
            sendCommand(command, button, { quiet: false, skipPulse: true });
            pulse(button, 140);
        });
        button.addEventListener('contextmenu', function (event) {
            event.preventDefault();
        });
    }

    function bindButtons() {
        var buttons = document.querySelectorAll('[data-command]');
        for (var i = 0; i < buttons.length; i++) {
            (function (button) {
                var actionId = button.getAttribute('data-command');
                if (!actionId || !keybindings.getAction(actionId)) return;

                if (button.getAttribute('data-repeat') === 'true') {
                    bindRepeatButton(button, actionId);
                } else {
                    button.addEventListener('click', function () {
                        sendCommand(actionId, button, { quiet: false });
                    });
                }
            })(buttons[i]);
        }
    }

    function bindUi() {
        el.scanBtn.addEventListener('click', rescanNow);
        el.statusPill.addEventListener('click', function () {
            if (isConnected()) {
                requestStatus();
            } else {
                rescanNow();
            }
        });
        el.targetRefresh.addEventListener('click', function () {
            if (isConnected()) {
                requestStatus();
            } else {
                rescanNow();
            }
        });

        if (el.presetBtn) el.presetBtn.addEventListener('click', openPresetSheet);
        if (el.presetCloseBtn) el.presetCloseBtn.addEventListener('click', closePresetSheet);
        if (el.presetSheet) {
            el.presetSheet.addEventListener('click', function (event) {
                if (event.target === el.presetSheet) closePresetSheet();
            });
        }
        if (el.presetSelect) {
            el.presetSelect.addEventListener('change', function () {
                if (!keybindings.selectPreset(state.presetStore, el.presetSelect.value)) return;
                persistPresetStore();
                updatePresetUi();
                renderPresetSheet();
                showToast(activePreset().name + ' selected', 'ok', 1000);
            });
        }
        if (el.presetSaveBtn) {
            el.presetSaveBtn.addEventListener('click', function () {
                persistPresetStore();
                updatePresetUi();
                showToast('Keybinds saved', 'ok', 1100);
            });
        }
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && el.presetSheet && !el.presetSheet.hidden) {
                closePresetSheet();
            }
        });

        // Called by MainActivity after a native UDP discovery scan completes.
        window.__remoteOnDiscovery = finishDiscovery;

        window.addEventListener('online', function () {
            if (!isConnected() && state.wsState !== 'connecting') {
                rescanNow();
            }
        });

        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible' && !isConnected() &&
                state.wsState !== 'connecting' && !state.scanning) {
                rescanNow();
            }
        });

        window.addEventListener('beforeunload', function () {
            if (state.ws) {
                try { state.ws.close(); } catch (e) { /* ignore */ }
            }
        });
    }

    function cacheElements() {
        el.statusPill = document.getElementById('statusPill');
        el.statusLabel = document.getElementById('statusLabel');
        el.scanBtn = document.getElementById('scanBtn');
        el.presetBtn = document.getElementById('presetBtn');
        el.targetBar = document.getElementById('targetBar');
        el.targetText = document.getElementById('targetText');
        el.targetRefresh = document.getElementById('targetRefresh');
        el.playNote = document.getElementById('playNote');
        el.presetExtras = document.getElementById('presetExtras');
        el.presetSheet = document.getElementById('presetSheet');
        el.presetCloseBtn = document.getElementById('presetCloseBtn');
        el.presetSelect = document.getElementById('presetSelect');
        el.presetNote = document.getElementById('presetNote');
        el.presetBindings = document.getElementById('presetBindings');
        el.presetSaveBtn = document.getElementById('presetSaveBtn');
        el.toast = document.getElementById('toast');
    }

    function init() {
        cacheElements();
        bindButtons();
        bindUi();
        updatePresetUi();
        updateUI();

        if (state.config.host && state.config.pin) {
            connect();
        } else {
            startDiscovery();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
