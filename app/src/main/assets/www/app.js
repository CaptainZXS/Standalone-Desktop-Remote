/* Media Remote — WebView remote UI logic.
 *
 * The UI is deliberately framework-free: it opens one WebSocket to the Windows
 * key-injection receiver, authenticates with the pairing PIN, sends whitelisted
 * command IDs and renders the receiver's result. The actual key bindings live in
 * receiver/src/commands.js; the receiver sends their display names on connect so
 * the hints here follow any future remapping automatically.
 */
(function () {
    'use strict';

    var STORAGE_KEY = 'mediaRemote.connection.v1';
    var DEFAULT_PORT = 8765;
    var DEFAULT_PIN = '1234';
    var CONNECT_TIMEOUT_MS = 7500;
    var COMMAND_TIMEOUT_MS = 5000;
    var REPEAT_DELAY_MS = 420;
    var REPEAT_INTERVAL_MS = 150;
    var MAX_PENDING = 24;
    var RETRY_BASE_MS = 750;
    var RETRY_MAX_MS = 8000;

    // UI-side metadata only (labels, fallback hints, toast text). No key codes here.
    // The receiver is the single source of truth for actual keyboard shortcuts.
    var COMMAND_META = {
        'nav.back': { label: 'Back', hint: 'Alt+Left' },
        'nav.home': { label: 'Home', hint: 'Home' },
        'nav.forward': { label: 'Forward', hint: 'Alt+Right' },
        'play.previous': { label: 'Previous', hint: 'Ctrl+B' },
        'play.toggle': { label: 'Play / Pause', hint: 'Space' },
        'play.next': { label: 'Next', hint: 'Ctrl+F' },
        'play.rewind': { label: 'Rewind', hint: 'Shift+Left' },
        'play.stop': { label: 'Stop', hint: 'Ctrl+Shift+S' },
        'play.fastForward': { label: 'Fast-forward', hint: 'Shift+Right' },
        'volume.down': { label: 'Volume down', hint: 'F9' },
        'volume.mute': { label: 'Mute', hint: 'F8' },
        'volume.up': { label: 'Volume up', hint: 'F10' },
        'play.audio': { label: 'Audio track', hint: 'Ctrl+Shift+A' },
        'play.subtitle': { label: 'Subtitle track', hint: 'Ctrl+U' },
        'play.fullscreen': { label: 'Fullscreen', hint: 'F' },
        'play.selected': { label: 'Play selected', hint: 'Ctrl+Shift+P' },
        'nav.scrollUp': { label: 'Scroll up', hint: 'PageUp' },
        'nav.scrollDown': { label: 'Scroll down', hint: 'PageDown' },
        'nav.end': { label: 'End of list', hint: 'End' }
    };

    var ERROR_TEXT = {
        TARGET_NOT_FOUND: 'Emby window not found — open Emby on your PC.',
        FOCUS_FAILED: 'Could not focus Emby — click its window once on the PC, then retry.',
        INJECTION_FAILED: 'Windows rejected the key input. Try again.',
        QUEUE_BUSY: 'Too many commands at once — slow down.',
        RATE_LIMITED: 'Too many commands — wait a moment.',
        AUTH_REQUIRED: 'Pairing required — reconnect from connection settings.',
        AUTH_FAILED: 'PIN rejected — open connection settings.',
        UNKNOWN_COMMAND: 'That control is not enabled on the receiver.',
        BAD_REQUEST: 'The receiver could not read that command.'
    };

    var state = {
        config: loadConfig(),
        ws: null,
        wsState: 'offline', // offline | connecting | connected
        authenticated: false,
        manualDisconnect: false,
        authFailed: false,
        formConnecting: false,
        reconnectTimer: null,
        reconnectAttempt: 0,
        connectTimeout: null,
        pending: new Map(),
        sequence: 0,
        target: null,
        receiverCommands: null,
        receiverVersion: '',
        lastConnectError: '',
        sheetOpen: false,
        sheetHideTimer: null,
        overlayOpen: false,
        toastTimer: null,
        testTimer: null,
        statusSpinnerTimer: null,
        statusRequested: false,
        lastErrorCode: '',
        lastErrorAt: 0
    };

    var el = {};

    // ---------------------------------------------------------------------
    // Config + address parsing
    // ---------------------------------------------------------------------

    function loadConfig() {
        var fallback = { host: '', port: DEFAULT_PORT, pin: DEFAULT_PIN };
        try {
            var raw = window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return fallback;
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return fallback;
            var host = typeof parsed.host === 'string' ? parsed.host.trim() : '';
            var port = Number(parsed.port);
            var pin = typeof parsed.pin === 'string' && parsed.pin.length > 0 ? parsed.pin : DEFAULT_PIN;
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

    function parseConnectionInput(rawHost, rawPort, rawPin) {
        var host = String(rawHost == null ? '' : rawHost).trim();
        var portText = String(rawPort == null ? '' : rawPort).trim();
        var pin = String(rawPin == null ? '' : rawPin).trim();

        if (!host) {
            return { ok: false, field: 'host', message: 'Enter your PC\'s LAN address, for example 192.168.0.110.' };
        }

        // Accept a pasted full URL such as http://192.168.0.110:8765 as well as host:port.
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) {
            var parsedUrl;
            try {
                parsedUrl = new URL(host);
            } catch (e) {
                return { ok: false, field: 'host', message: 'That address is not valid. Use an address like 192.168.0.110.' };
            }
            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:' &&
                parsedUrl.protocol !== 'ws:' && parsedUrl.protocol !== 'wss:') {
                return { ok: false, field: 'host', message: 'Use the receiver\'s http:// LAN address, not another link type.' };
            }
            if (!parsedUrl.hostname) {
                return { ok: false, field: 'host', message: 'The address is missing a PC name or IP.' };
            }
            host = parsedUrl.hostname;
            if (parsedUrl.port) portText = parsedUrl.port;
        } else {
            // Allow pasted "host:port", keeping bare IPv6 addresses intact.
            host = host.replace(/\/.*$/, '');
            if (host.charAt(0) === '[') {
                var bracketMatch = host.match(/^\[([^\]]+)\](?::(\d{1,5}))?$/);
                if (!bracketMatch) {
                    return { ok: false, field: 'host', message: 'That IPv6 address is not valid.' };
                }
                host = bracketMatch[1];
                if (bracketMatch[2]) portText = bracketMatch[2];
            } else if ((host.match(/:/g) || []).length === 1) {
                var colon = host.lastIndexOf(':');
                var afterColon = host.slice(colon + 1);
                if (/^\d{1,5}$/.test(afterColon)) {
                    host = host.slice(0, colon);
                    portText = afterColon;
                } else {
                    return { ok: false, field: 'host', message: 'Use only the PC address here; put the port in the Port field.' };
                }
            }
        }

        host = host.replace(/^\[|\]$/g, '').trim();

        if (!host || /[\s/@?#[\]\\]/.test(host)) {
            return { ok: false, field: 'host', message: 'Enter a LAN IP or hostname, for example 192.168.0.110.' };
        }
        if (!/^[A-Za-z0-9.:_-]+$/.test(host) || /^[.:-]+$/.test(host)) {
            return { ok: false, field: 'host', message: 'That PC address contains unsupported characters.' };
        }

        var port = Number(portText || DEFAULT_PORT);
        if (!isFinite(port) || Math.floor(port) !== port || port < 1 || port > 65535) {
            return { ok: false, field: 'port', message: 'Enter a port between 1 and 65535 (default 8765).' };
        }

        if (!pin) {
            return { ok: false, field: 'pin', message: 'Enter the pairing PIN shown by the receiver. The default is 1234.' };
        }
        if (pin.length > 64) {
            return { ok: false, field: 'pin', message: 'The PIN is too long.' };
        }

        return { ok: true, config: { host: host, port: port, pin: pin } };
    }

    // ---------------------------------------------------------------------
    // Connection lifecycle
    // ---------------------------------------------------------------------

    function socketUrl(cfg) {
        return 'ws://' + formatHostForUrl(cfg.host) + ':' + cfg.port + '/ws';
    }

    function healthUrl(cfg) {
        return 'http://' + formatHostForUrl(cfg.host) + ':' + cfg.port + '/api/health';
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

    function connect(options) {
        options = options || {};
        var cfg = state.config;

        if (!cfg || !cfg.host) {
            updateUI();
            return;
        }

        if (state.reconnectTimer) {
            state.reconnectTimer = clearTimer(state.reconnectTimer);
        }
        clearConnectTimeout();

        if (options.reset) {
            state.authFailed = false;
            state.manualDisconnect = false;
            state.reconnectAttempt = 0;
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
            state.lastConnectError = 'Invalid PC address';
            if (state.formConnecting) {
                setFormBusy(false);
                showTestResult('error', 'The receiver address is not valid. Check the PC address and port.');
            }
            updateUI();
            scheduleReconnect();
            return;
        }

        state.ws = ws;

        state.connectTimeout = window.setTimeout(function () {
            if (state.ws !== ws || state.authenticated) return;
            state.lastConnectError = 'Connection timed out';
            if (state.formConnecting) {
                setFormBusy(false);
                showTestResult('error', 'Connection timed out. Check that the receiver is running and both devices are on the same Wi-Fi.');
            }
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
                    version: '1.0.0'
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
            state.manualDisconnect = true;
            state.lastConnectError = 'PIN rejected';
        } else {
            state.wsState = 'offline';
            if (!state.lastConnectError) state.lastConnectError = 'PC unreachable';
        }

        if (state.formConnecting) {
            setFormBusy(false);
            if (!state.authFailed) {
                showTestResult('error', 'Could not connect. Check the PC address, port, and that the receiver is running.');
            }
        }

        if (!state.manualDisconnect && !state.authFailed) {
            scheduleReconnect();
        }
        updateUI();
    }

    function scheduleReconnect() {
        if (state.manualDisconnect || state.authFailed || !state.config.host) return;
        if (state.reconnectTimer) return;

        var exponent = Math.min(state.reconnectAttempt, 4);
        var base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * Math.pow(2, exponent));
        var delay = Math.round(base + Math.random() * 250);
        state.reconnectAttempt = Math.min(state.reconnectAttempt + 1, 6);
        state.reconnectTimer = window.setTimeout(function () {
            state.reconnectTimer = null;
            connect();
        }, delay);
        updateUI();
    }

    function reconnectNow() {
        if (!state.config.host) {
            openSheet();
            return;
        }
        if (state.authFailed) {
            openSheet();
            return;
        }
        state.manualDisconnect = false;
        state.lastConnectError = '';
        state.reconnectAttempt = 0;
        if (state.reconnectTimer) state.reconnectTimer = clearTimer(state.reconnectTimer);
        connect({ reset: true });
    }

    function disconnect(showFeedback) {
        state.manualDisconnect = true;
        state.authFailed = false;
        state.formConnecting = false;
        state.reconnectAttempt = 0;
        state.lastConnectError = '';
        if (state.reconnectTimer) state.reconnectTimer = clearTimer(state.reconnectTimer);
        clearConnectTimeout();
        clearPending();

        var ws = state.ws;
        if (ws) {
            state.ws = null;
            ws.onopen = null;
            ws.onmessage = null;
            ws.onerror = null;
            ws.onclose = null;
            try {
                ws.close(1000, 'client disconnect');
            } catch (e) {
                // Already closed.
            }
        }

        state.authenticated = false;
        state.wsState = 'offline';
        state.target = null;
        setFormBusy(false);
        stopStatusSpinner();
        updateUI();

        if (showFeedback) {
            showToast('Disconnected from PC', 'info', 1300);
        }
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
            state.authenticated = true;
            state.wsState = 'connected';
            state.authFailed = false;
            state.manualDisconnect = false;
            state.reconnectAttempt = 0;
            state.lastConnectError = '';
            state.receiverVersion = typeof message.version === 'string' ? message.version : '';
            state.target = normalizeTarget(message.target);
            if (message.commands && typeof message.commands === 'object') {
                applyReceiverCommands(message.commands);
            }

            if (state.formConnecting) {
                setFormBusy(false);
                hideTestResult();
                closeSheet();
            }
            updateUI();
            showToast('Connected to PC', 'ok', 1000);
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
                state.manualDisconnect = true;
                state.authenticated = false;
                state.wsState = 'error';
                state.lastConnectError = 'PIN rejected';
                if (state.formConnecting) {
                    setFormBusy(false);
                    showTestResult('error', 'PIN rejected. Check the PIN in receiver/config.json on your PC.');
                }
                updateUI();
                showToast('PIN rejected — open connection settings.', 'error', 2200);
                return;
            }
            if (message.code === 'AUTH_REQUIRED') {
                reconnectNow();
                return;
            }
            showToast(typeof message.message === 'string' ? message.message : 'Receiver error.', 'error', 2200);
            return;
        }
    }

    function applyReceiverCommands(commands) {
        state.receiverCommands = commands;

        var hints = document.querySelectorAll('[data-hint]');
        for (var i = 0; i < hints.length; i++) {
            var hintEl = hints[i];
            var id = hintEl.getAttribute('data-hint');
            var info = commands[id];
            if (info && typeof info.shortcut === 'string' && info.shortcut) {
                hintEl.textContent = info.shortcut;
            }
        }

        var playInfo = commands['play.toggle'];
        if (el.playNote && playInfo && typeof playInfo.shortcut === 'string') {
            el.playNote.textContent = playInfo.shortcut + ' to play / pause';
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

    function sendCommand(command, button, options) {
        options = options || {};
        var meta = COMMAND_META[command];
        if (!meta) return;

        if (!isConnected()) {
            if (!state.config.host) {
                openSheet();
            } else if (state.authFailed) {
                openSheet();
            } else {
                showToast('Not connected to PC — tap the status pill to reconnect.', 'error', 1900);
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
            command: command,
            label: meta.label,
            quiet: quiet,
            timeout: timeout
        });

        try {
            state.ws.send(JSON.stringify({ type: 'command', id: id, command: command }));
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
            reconnectNow();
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
            pillAria = 'Connection status: Connected to PC. Tap for connection settings.';

            if (state.target && state.target.detected) {
                targetState = 'ready';
                if (state.target.minimized) {
                    targetText = 'Emby window minimized — commands will restore it';
                } else if (state.target.process) {
                    targetText = 'Emby window detected · ' + state.target.process;
                } else {
                    targetText = 'Emby window detected';
                }
                targetTitle = [state.target.title, state.target.process].filter(Boolean).join(' — ');
            } else if (state.target) {
                targetState = 'warning';
                targetText = 'Emby window not found — open it on your PC';
                targetTitle = 'The receiver could not find the configured Emby browser window.';
            } else {
                targetState = 'warning';
                targetText = 'Checking for the Emby window…';
            }
        } else if (state.authFailed || state.wsState === 'error') {
            pillState = 'error';
            pillLabel = 'PIN error';
            pillAria = 'Connection status: PIN rejected. Tap to open connection settings.';
            targetState = 'error';
            targetText = 'PIN rejected — open connection settings';
            targetTitle = 'The receiver rejected the saved pairing PIN.';
        } else if (state.wsState === 'connecting') {
            pillState = 'connecting';
            pillLabel = 'Linking';
            pillAria = 'Connection status: Connecting to PC.';
            targetState = 'connecting';
            targetText = address ? 'Connecting to ' + address + '…' : 'Connecting…';
            targetTitle = targetText;
        } else {
            pillState = 'offline';
            pillLabel = 'Offline';
            pillAria = 'Connection status: Offline. Tap to reconnect.';
            targetState = 'offline';
            if (!state.config.host) {
                targetText = 'Set up your PC connection';
            } else if (state.manualDisconnect) {
                targetText = 'Disconnected · tap the status pill to reconnect';
            } else if (state.reconnectTimer) {
                targetText = 'PC unreachable — retrying ' + address;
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

        if (el.disconnectBtn) {
            el.disconnectBtn.disabled = !state.config.host;
        }
        if (el.receiverMeta) {
            if (state.wsState === 'connected') {
                el.receiverMeta.textContent = state.receiverVersion ? 'Receiver v' + state.receiverVersion : 'Receiver connected';
            } else if (state.config.host) {
                el.receiverMeta.textContent = 'Saved ' + address;
            } else {
                el.receiverMeta.textContent = '';
            }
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
    // Sheet + form
    // ---------------------------------------------------------------------

    function setOverlayBridge(open) {
        state.overlayOpen = open;
        try {
            if (window.AndroidRemote && typeof window.AndroidRemote.setOverlayOpen === 'function') {
                window.AndroidRemote.setOverlayOpen(open);
            }
        } catch (e) {
            // Running in a plain browser rather than the Android shell.
        }
    }

    function openSheet() {
        if (state.sheetOpen) return;
        if (state.sheetHideTimer) {
            state.sheetHideTimer = clearTimer(state.sheetHideTimer);
        }

        el.hostInput.value = state.config.host || '';
        el.portInput.value = String(state.config.port || DEFAULT_PORT);
        el.pinInput.value = state.config.pin || DEFAULT_PIN;
        hideTestResult();
        if (!state.formConnecting) setFormBusy(false);

        el.sheetBackdrop.hidden = false;
        state.sheetOpen = true;
        document.body.classList.add('sheet-open');
        setOverlayBridge(true);

        // Add the transition class on the next frame so the slide-in is visible.
        window.requestAnimationFrame(function () {
            if (state.sheetOpen) el.sheetBackdrop.classList.add('is-open');
        });
    }

    function closeSheet() {
        if (!state.sheetOpen) return;
        state.sheetOpen = false;
        el.sheetBackdrop.classList.remove('is-open');
        document.body.classList.remove('sheet-open');
        setOverlayBridge(false);

        state.sheetHideTimer = window.setTimeout(function () {
            state.sheetHideTimer = null;
            if (!state.sheetOpen) el.sheetBackdrop.hidden = true;
        }, 230);
    }

    function setFormBusy(busy, label) {
        state.formConnecting = busy === true;
        if (!el.connectBtn) return;
        el.connectBtn.disabled = state.formConnecting;
        el.testBtn.disabled = state.formConnecting;
        el.connectBtn.textContent = state.formConnecting ? (label || 'Connecting…') : 'Save & connect';
    }

    function showTestResult(kind, text) {
        if (!el.testResult) return;
        el.testResult.hidden = false;
        el.testResult.setAttribute('data-state', kind);
        el.testResult.textContent = text;
    }

    function hideTestResult() {
        if (!el.testResult) return;
        el.testResult.hidden = true;
        el.testResult.textContent = '';
        el.testResult.removeAttribute('data-state');
    }

    function readForm() {
        var parsed = parseConnectionInput(el.hostInput.value, el.portInput.value, el.pinInput.value);
        if (parsed.ok) {
            // Normalize visible fields so a pasted URL clearly maps to host + port.
            el.hostInput.value = parsed.config.host;
            el.portInput.value = String(parsed.config.port);
        }
        return parsed;
    }

    function onSubmitConnect(event) {
        if (event) event.preventDefault();
        var parsed = readForm();
        if (!parsed.ok) {
            showTestResult('error', parsed.message);
            focusField(parsed.field);
            return;
        }

        state.config = parsed.config;
        persistConfig();
        state.manualDisconnect = false;
        state.authFailed = false;
        state.lastConnectError = '';
        state.reconnectAttempt = 0;
        hideTestResult();
        setFormBusy(true, 'Connecting…');
        connect({ reset: true });
    }

    function focusField(field) {
        var target = field === 'host' ? el.hostInput : field === 'port' ? el.portInput : el.pinInput;
        if (target) {
            try { target.focus(); } catch (e) { /* ignore */ }
        }
    }

    function fetchJsonWithTimeout(url, timeoutMs) {
        var controller = null;
        if (typeof AbortController !== 'undefined') {
            controller = new AbortController();
        }
        var timer = null;
        var timeoutPromise = new Promise(function (resolve, reject) {
            timer = window.setTimeout(function () {
                if (controller) {
                    try { controller.abort(); } catch (e) { /* ignore */ }
                }
                reject(new Error('timeout'));
            }, timeoutMs);
        });

        var fetchPromise = fetch(url, {
            method: 'GET',
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
        });

        return Promise.race([fetchPromise, timeoutPromise]).then(function (response) {
            return { response: response };
        }, function (error) {
            throw error;
        }).then(function (result) {
            if (timer) window.clearTimeout(timer);
            return result.response;
        }, function (error) {
            if (timer) window.clearTimeout(timer);
            throw error;
        });
    }

    function testConnection() {
        var parsed = readForm();
        if (!parsed.ok) {
            showTestResult('error', parsed.message);
            focusField(parsed.field);
            return;
        }

        if (state.testTimer) state.testTimer = clearTimer(state.testTimer);
        hideTestResult();
        el.testBtn.disabled = true;
        el.testBtn.textContent = 'Testing…';
        showTestResult('pending', 'Contacting the receiver at ' + formatAddress(parsed.config) + '…');

        var cfg = parsed.config;

        fetchJsonWithTimeout(healthUrl(cfg), 4000).then(function (response) {
            if (!response.ok) {
                if (response.status === 403) {
                    throw new Error('forbidden');
                }
                throw new Error('http_' + response.status);
            }
            return response.json();
        }).then(function (data) {
            if (!data || data.ok !== true || data.service !== 'media-remote-receiver') {
                throw new Error('not_receiver');
            }
            if (data.dryRun === true) {
                showTestResult('error', 'Receiver reachable (v' + (data.version || '?') + '), but it is running in DRY-RUN mode. Keys will not reach Windows. Start it without --dry-run on the PC.');
                return;
            }
            var targetLine = data.targetDetected === true ?
                'Emby window detected.' :
                'Receiver is up, but the Emby window is not open yet.';
            showTestResult('ok', 'Receiver reachable' + (data.version ? ' (v' + data.version + ')' : '') + '. ' + targetLine + ' Tap Save & connect to pair.');
        }).catch(function (error) {
            var message;
            if (error && error.message === 'timeout') {
                message = 'No response from ' + formatAddress(cfg) + '. Check the receiver window and Wi-Fi.';
            } else if (error && error.message === 'forbidden') {
                message = 'The receiver refused this connection. Make sure the phone is on the same local network.';
            } else if (error && error.message === 'not_receiver') {
                message = 'That address answered, but it is not a Media Remote receiver.';
            } else {
                message = 'Could not reach ' + formatAddress(cfg) + '. Check the PC address, port, and that the receiver is running.';
            }
            showTestResult('error', message);
        }).then(function () {
            if (state.formConnecting) return;
            el.testBtn.disabled = false;
            el.testBtn.textContent = 'Test connection';
        });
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
                var command = button.getAttribute('data-command');
                if (!command || !COMMAND_META[command]) return;

                if (button.getAttribute('data-repeat') === 'true') {
                    bindRepeatButton(button, command);
                } else {
                    button.addEventListener('click', function () {
                        sendCommand(command, button, { quiet: false });
                    });
                }
            })(buttons[i]);
        }
    }

    function bindUi() {
        el.settingsBtn.addEventListener('click', openSheet);
        el.statusPill.addEventListener('click', function () {
            if (state.wsState === 'connected' || state.authFailed || !state.config.host) {
                openSheet();
            } else {
                reconnectNow();
            }
        });
        el.closeSheetBtn.addEventListener('click', closeSheet);
        el.sheetBackdrop.addEventListener('click', function (event) {
            if (event.target === el.sheetBackdrop) closeSheet();
        });
        el.connectForm.addEventListener('submit', onSubmitConnect);
        el.testBtn.addEventListener('click', testConnection);
        el.disconnectBtn.addEventListener('click', function () {
            disconnect(true);
            closeSheet();
        });
        el.targetRefresh.addEventListener('click', requestStatus);

        // Hide stale test feedback while editing the form.
        [el.hostInput, el.portInput, el.pinInput].forEach(function (input) {
            input.addEventListener('input', function () {
                if (!el.testResult.hidden) hideTestResult();
            });
        });

        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && state.sheetOpen) {
                closeSheet();
            }
        });

        window.addEventListener('online', function () {
            if (!state.manualDisconnect && !state.authFailed && state.config.host && !isConnected()) {
                state.reconnectAttempt = 0;
                if (state.reconnectTimer) state.reconnectTimer = clearTimer(state.reconnectTimer);
                connect();
            }
        });

        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible' && !state.manualDisconnect && !state.authFailed &&
                state.config.host && !isConnected() && state.wsState !== 'connecting') {
                state.reconnectAttempt = 0;
                if (state.reconnectTimer) state.reconnectTimer = clearTimer(state.reconnectTimer);
                connect();
            }
        });

        window.addEventListener('beforeunload', function () {
            if (state.ws) {
                try { state.ws.close(); } catch (e) { /* ignore */ }
            }
        });

        // Called by MainActivity when Android's back button is pressed while the sheet is open.
        window.__remoteCloseOverlay = closeSheet;
    }

    function cacheElements() {
        el.statusPill = document.getElementById('statusPill');
        el.statusLabel = document.getElementById('statusLabel');
        el.settingsBtn = document.getElementById('settingsBtn');
        el.targetBar = document.getElementById('targetBar');
        el.targetText = document.getElementById('targetText');
        el.targetRefresh = document.getElementById('targetRefresh');
        el.playNote = document.getElementById('playNote');
        el.toast = document.getElementById('toast');
        el.sheetBackdrop = document.getElementById('sheetBackdrop');
        el.settingsSheet = document.getElementById('settingsSheet');
        el.closeSheetBtn = document.getElementById('closeSheetBtn');
        el.connectForm = document.getElementById('connectForm');
        el.hostInput = document.getElementById('hostInput');
        el.portInput = document.getElementById('portInput');
        el.pinInput = document.getElementById('pinInput');
        el.testResult = document.getElementById('testResult');
        el.testBtn = document.getElementById('testBtn');
        el.connectBtn = document.getElementById('connectBtn');
        el.disconnectBtn = document.getElementById('disconnectBtn');
        el.receiverMeta = document.getElementById('receiverMeta');
    }

    function init() {
        cacheElements();
        bindButtons();
        bindUi();
        updateUI();

        if (state.config.host) {
            connect();
        } else {
            openSheet();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
