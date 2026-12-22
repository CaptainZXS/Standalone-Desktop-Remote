'use strict';

/**
 * Media Remote Windows key-injection receiver.
 *
 * This is NOT a desktop UI and NOT the Android frontend. It is the small
 * local-network agent that the Android WebView remote talks to over HTTP and
 * WebSocket so that real Windows keyboard input can be injected into whichever
 * application, browser, website, or media player currently has focus. The
 * remote interface lives in the Android app.
 *
 * Security model:
 *   - Bind to LAN (default 0.0.0.0) but reject non-loopback/private addresses.
 *   - Require a pairing PIN for status and commands.
 *   - Only accept command IDs from src/commands.js; never accept key codes,
 *     text, shell commands or arbitrary keyboard instructions from clients.
 *   - Restrict browser origins to the Android app's virtual origin and
 *     localhost; non-browser clients (tests/curl) send no Origin header.
 *   - Inject only whitelisted shortcuts through SendInput into the currently
 *     active foreground window. The receiver never searches for Emby, matches
 *     browser titles/processes, or force-focuses any window.
 */

const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const pkg = require('../package.json');
const { loadConfig, validateConfig, isPackagedExecutable } = require('./src/config');
const { getCommand, listCommandsForClient } = require('./src/commands');
const { createPlatform } = require('./src/platform');
const { createExecutor } = require('./src/executor');
const {
    isLocalNetworkAddress,
    isAllowedOrigin,
    getLanUrls
} = require('./src/network');
const { createDiscoveryResponder, DISCOVERY_PORT } = require('./src/discovery');

const SERVICE_NAME = 'media-remote-receiver';
const VERSION = pkg.version || '1.0.0';
const MAX_BODY_BYTES = 8 * 1024;
const MAX_WS_PAYLOAD = 4 * 1024;

function pinMatches(provided, expected) {
    if (typeof provided !== 'string' || typeof expected !== 'string') return false;
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) {
        // Perform a same-length comparison anyway so the failure path is uniform.
        crypto.timingSafeEqual(b, b);
        return false;
    }
    return crypto.timingSafeEqual(a, b);
}

function extractPin(req) {
    const headerPin = req.get('x-pairing-pin');
    if (typeof headerPin === 'string' && headerPin.trim() !== '') {
        return headerPin.trim();
    }
    const authorization = req.get('authorization');
    if (typeof authorization === 'string') {
        const match = authorization.match(/^Bearer\s+(.+)$/i);
        if (match) return match[1].trim();
    }
    return '';
}

function asyncRoute(handler) {
    return function (req, res, next) {
        Promise.resolve(handler(req, res, next)).catch(next);
    };
}

function httpStatusForCode(code) {
    switch (code) {
        case 'QUEUE_BUSY':
        case 'RATE_LIMITED':
            return 429;
        case 'UNKNOWN_COMMAND':
        case 'INVALID_COMMAND':
        case 'BAD_REQUEST':
            return 400;
        case 'INJECTION_FAILED':
        default:
            return 500;
    }
}

function createReceiver(options) {
    options = options || {};
    const log = typeof options.log === 'function' ? options.log : console.log;
    const config = options.config ? validateConfig(options.config) : loadConfig();
    const platform = options.platform || createPlatform(config);
    const version = options.version || VERSION;
    const commandsCatalog = listCommandsForClient();
    const executor = createExecutor(platform, { maxQueue: 30, log: log });

    const app = express();
    app.disable('x-powered-by');

    // Response hardening on every route, including errors.
    app.use(function (req, res, next) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        next();
    });

    // Local-network restriction (loopback + RFC1918/link-local/IPv6 ULA).
    app.use(function (req, res, next) {
        if (!isLocalNetworkAddress(req.socket.remoteAddress)) {
            res.status(403).json({
                ok: false,
                code: 'FORBIDDEN',
                message: 'Access is limited to devices on the same local network.'
            });
            return;
        }
        next();
    });

    // CORS + origin restriction for browser contexts. The Android UI is served
    // from http://appassets.local by MainActivity's request interceptor.
    app.use(function (req, res, next) {
        const origin = req.headers.origin;
        if (origin && !isAllowedOrigin(origin)) {
            res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_ORIGIN',
                message: 'This browser origin is not allowed. Use the Media Remote Android app.'
            });
            return;
        }
        if (origin) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Pairing-Pin, Authorization');
            res.setHeader('Access-Control-Max-Age', '600');
            if (req.headers['access-control-request-private-network'] === 'true') {
                res.setHeader('Access-Control-Allow-Private-Network', 'true');
            }
        } else {
            // Non-browser clients ignore CORS. If a WebView omits Origin on the
            // unauthenticated health probe, this still lets it read the response.
            res.setHeader('Access-Control-Allow-Origin', '*');
        }
        if (req.method === 'OPTIONS') {
            res.status(204).end();
            return;
        }
        next();
    });

    app.use(express.json({ limit: MAX_BODY_BYTES, type: ['application/json', 'application/*+json'] }));

    function requirePin(req, res, next) {
        if (!pinMatches(extractPin(req), config.pin)) {
            res.status(401).json({
                ok: false,
                code: 'AUTH_REQUIRED',
                message: 'A valid pairing PIN is required (X-Pairing-Pin header).'
            });
            return;
        }
        next();
    }

    async function safeGetTargetStatus() {
        try {
            const target = await platform.getTargetStatus();
            if (!target || typeof target !== 'object') {
                return { detected: false, title: '', process: '', minimized: false, focused: false };
            }
            return {
                detected: target.detected === true,
                title: typeof target.title === 'string' ? target.title.slice(0, 300) : '',
                process: typeof target.process === 'string' ? target.process.slice(0, 200) : '',
                minimized: target.minimized === true,
                focused: target.focused === true
            };
        } catch (error) {
            log('[status] Could not inspect the foreground window: ' + (error && error.message ? error.message : error));
            return { detected: false, title: '', process: '', minimized: false, focused: false };
        }
    }

    let healthTargetCache = { at: 0, detected: false };

    async function isTargetDetectedCached() {
        const now = Date.now();
        if (now - healthTargetCache.at < 500) return healthTargetCache.detected;
        const status = await safeGetTargetStatus();
        healthTargetCache = { at: Date.now(), detected: status.detected };
        return status.detected;
    }

    async function executeAndReport(commandId) {
        const command = getCommand(commandId);
        if (!command) {
            return {
                ok: false,
                code: 'UNKNOWN_COMMAND',
                message: 'Unknown command. Only predefined whitelisted command IDs are accepted.'
            };
        }

        const startedAt = Date.now();
        const execution = await executor.execute(commandId);
        const target = await safeGetTargetStatus();

        const result = {
            ok: execution.ok === true,
            command: command.id,
            label: command.label,
            shortcut: command.shortcut,
            target: target
        };

        if (result.ok) {
            log('[cmd] ' + command.id + ' (' + command.shortcut + ') -> active window' +
                (target.detected && target.process ? ' (' + target.process + ')' : '') +
                ' [' + (Date.now() - startedAt) + 'ms]');
        } else {
            result.code = execution.code || 'INJECTION_FAILED';
            result.message = execution.message || 'Command failed.';
            log('[cmd] ' + command.id + ' failed: ' + result.code + ' - ' + result.message);
        }
        return result;
    }

    // -----------------------------------------------------------------
    // HTTP API
    // -----------------------------------------------------------------

    app.get('/', function (req, res) {
        res.json({
            ok: true,
            service: SERVICE_NAME,
            version: version,
            message: 'Media Remote receiver. Open the Media Remote Android app and connect to this PC over the local network.'
        });
    });

    app.get('/api/health', asyncRoute(async function (req, res) {
        res.json({
            ok: true,
            service: SERVICE_NAME,
            version: version,
            platform: process.platform,
            dryRun: platform.dryRun === true,
            targetDetected: await isTargetDetectedCached()
        });
    }));

    app.get('/api/status', requirePin, asyncRoute(async function (req, res) {
        res.json({
            ok: true,
            service: SERVICE_NAME,
            version: version,
            target: await safeGetTargetStatus(),
            commands: commandsCatalog
        });
    }));

    app.post('/api/command', requirePin, asyncRoute(async function (req, res) {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const commandId = typeof body.command === 'string' ? body.command : '';
        if (!getCommand(commandId)) {
            res.status(400).json({
                ok: false,
                code: 'UNKNOWN_COMMAND',
                message: 'Unknown command. Only predefined whitelisted command IDs are accepted.'
            });
            return;
        }
        const result = await executeAndReport(commandId);
        res.status(result.ok ? 200 : httpStatusForCode(result.code)).json(result);
    }));

    app.use(function (req, res) {
        res.status(404).json({
            ok: false,
            code: 'NOT_FOUND',
            message: 'Endpoint not found.'
        });
    });

    // eslint-disable-next-line no-unused-vars
    app.use(function (error, req, res, next) {
        if (res.headersSent) {
            next(error);
            return;
        }
        if (error && error.type === 'entity.too.large') {
            res.status(413).json({ ok: false, code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' });
            return;
        }
        if (error && (error.type === 'entity.parse.failed' || error instanceof SyntaxError)) {
            res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: 'Request body must be valid JSON.' });
            return;
        }
        log('[http] unexpected error: ' + (error && error.stack ? error.stack : error));
        res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: 'Unexpected receiver error.' });
    });

    const server = http.createServer(app);
    server.headersTimeout = 10000;
    server.requestTimeout = 15000;
    server.keepAliveTimeout = 5000;

    // -----------------------------------------------------------------
    // WebSocket API (used by the Android remote UI)
    // -----------------------------------------------------------------

    const wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_WS_PAYLOAD,
        perMessageDeflate: false,
        clientTracking: false
    });
    const clients = new Set();
    let monitorTimer = null;
    let monitorBusy = false;
    let closingPromise = null;
    let discovery = null;
    let discoveryClosing = Promise.resolve();

    function attachDiscovery(responder) {
        discovery = responder || null;
        return discovery;
    }

    function closeDiscovery() {
        if (!discovery) return discoveryClosing;
        const responder = discovery;
        discovery = null;
        try {
            discoveryClosing = Promise.resolve(responder.close()).catch(function () { /* ignore */ });
        } catch (error) {
            discoveryClosing = Promise.resolve();
        }
        return discoveryClosing;
    }

    function sendJson(ws, payload) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return false;
        try {
            ws.send(JSON.stringify(payload));
            return true;
        } catch (error) {
            return false;
        }
    }

    function startMonitor() {
        if (monitorTimer) return;
        monitorTimer = setInterval(async function () {
            if (monitorBusy || clients.size === 0) return;
            monitorBusy = true;
            try {
                const target = await safeGetTargetStatus();
                const json = JSON.stringify(target);
                for (const ws of clients) {
                    if (ws.authed && ws.readyState === WebSocket.OPEN && ws.lastStatusJson !== json) {
                        ws.lastStatusJson = json;
                        sendJson(ws, { type: 'status', target: target });
                    }
                }
            } catch (error) {
                // A failed poll is not fatal; the next one may succeed.
            } finally {
                monitorBusy = false;
                if (clients.size === 0) stopMonitor();
            }
        }, 3000);
        if (monitorTimer.unref) monitorTimer.unref();
    }

    function stopMonitor() {
        if (monitorTimer) {
            clearInterval(monitorTimer);
            monitorTimer = null;
        }
    }

    function isAlive() {
        return clients.size > 0;
    }

    const heartbeatTimer = setInterval(function () {
        if (!isAlive()) return;
        for (const ws of clients) {
            if (ws.isAlive === false) {
                try { ws.terminate(); } catch (error) { /* ignore */ }
                continue;
            }
            ws.isAlive = false;
            try { ws.ping(); } catch (error) { /* close event cleans up */ }
        }
    }, 15000);
    if (heartbeatTimer.unref) heartbeatTimer.unref();

    function consumeToken(ws) {
        const now = Date.now();
        const elapsed = Math.max(0, now - (ws.rateUpdated || now));
        ws.rateTokens = Math.min(60, (ws.rateTokens == null ? 45 : ws.rateTokens) + (elapsed / 1000) * 30);
        ws.rateUpdated = now;
        if (ws.rateTokens < 1) return false;
        ws.rateTokens -= 1;
        return true;
    }

    async function handleWsMessage(ws, raw, clearAuthTimer) {
        if (!consumeToken(ws)) {
            sendJson(ws, {
                type: 'error',
                code: 'RATE_LIMITED',
                message: 'Too many messages. Slow down and try again.'
            });
            return;
        }

        let message;
        try {
            message = JSON.parse(raw.toString('utf8'));
        } catch (error) {
            sendJson(ws, { type: 'error', code: 'BAD_REQUEST', message: 'Message must be valid JSON.' });
            return;
        }
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            sendJson(ws, { type: 'error', code: 'BAD_REQUEST', message: 'Message must be a JSON object.' });
            return;
        }

        if (!ws.authed) {
            if (message.type !== 'auth') {
                sendJson(ws, {
                    type: 'error',
                    code: 'AUTH_REQUIRED',
                    message: 'Send an auth message with the pairing PIN first.'
                });
                return;
            }

            const providedPin = typeof message.pin === 'string' ? message.pin.trim() : '';
            if (!pinMatches(providedPin, config.pin)) {
                sendJson(ws, { type: 'error', code: 'AUTH_FAILED', message: 'Incorrect pairing PIN.' });
                clearAuthTimer();
                try { ws.close(1008, 'auth failed'); } catch (error) { /* ignore */ }
                return;
            }

            ws.authed = true;
            clearAuthTimer();

            const target = await safeGetTargetStatus();
            ws.lastStatusJson = JSON.stringify(target);
            sendJson(ws, {
                type: 'ready',
                service: SERVICE_NAME,
                version: version,
                dryRun: platform.dryRun === true,
                target: target,
                commands: commandsCatalog
            });
            startMonitor();
            return;
        }

        if (message.type === 'auth') {
            // Already authenticated; ignore a duplicate auth without changing state.
            return;
        }

        if (message.type === 'status') {
            const target = await safeGetTargetStatus();
            ws.lastStatusJson = JSON.stringify(target);
            sendJson(ws, { type: 'status', target: target });
            return;
        }

        if (message.type === 'ping') {
            sendJson(ws, { type: 'pong', time: Date.now() });
            return;
        }

        if (message.type === 'command') {
            const id = typeof message.id === 'string' ? message.id.slice(0, 64) : '';
            if (!id) {
                sendJson(ws, {
                    type: 'result',
                    id: '',
                    ok: false,
                    code: 'BAD_REQUEST',
                    message: 'A string command id is required.'
                });
                return;
            }

            const command = getCommand(message.command);
            if (!command) {
                sendJson(ws, {
                    type: 'result',
                    id: id,
                    ok: false,
                    code: 'UNKNOWN_COMMAND',
                    message: 'Unknown command. Only predefined command IDs are accepted.'
                });
                return;
            }

            const result = await executeAndReport(message.command);
            sendJson(ws, Object.assign({ type: 'result', id: id }, result));
            if (result.target) {
                ws.lastStatusJson = JSON.stringify(result.target);
            }
            return;
        }

        sendJson(ws, {
            type: 'error',
            code: 'BAD_REQUEST',
            message: 'Unknown message type.'
        });
    }

    wss.on('connection', function (ws, req) {
        ws.isAlive = true;
        ws.authed = false;
        ws.lastStatusJson = '';
        ws.remoteAddress = req.socket.remoteAddress;
        clients.add(ws);

        let authTimer = setTimeout(function () {
            if (ws.authed) return;
            sendJson(ws, {
                type: 'error',
                code: 'AUTH_REQUIRED',
                message: 'Authentication timed out.'
            });
            try { ws.close(1008, 'auth timeout'); } catch (error) { /* ignore */ }
        }, 6000);
        if (authTimer.unref) authTimer.unref();

        function clearAuthTimer() {
            if (authTimer) {
                clearTimeout(authTimer);
                authTimer = null;
            }
        }

        sendJson(ws, {
            type: 'hello',
            service: SERVICE_NAME,
            version: version,
            pinRequired: true,
            dryRun: platform.dryRun === true
        });

        let chain = Promise.resolve();
        ws.on('message', function (data, isBinary) {
            if (isBinary) {
                sendJson(ws, { type: 'error', code: 'BAD_REQUEST', message: 'Binary messages are not supported.' });
                return;
            }
            chain = chain.then(function () {
                return handleWsMessage(ws, data, clearAuthTimer);
            }).catch(function (error) {
                log('[ws] message handler error: ' + (error && error.stack ? error.stack : error));
                sendJson(ws, {
                    type: 'error',
                    code: 'INTERNAL_ERROR',
                    message: 'Unexpected receiver error.'
                });
            });
        });

        ws.on('pong', function () {
            ws.isAlive = true;
        });

        ws.on('close', function () {
            clearAuthTimer();
            clients.delete(ws);
            if (clients.size === 0) stopMonitor();
        });

        ws.on('error', function () {
            // The close handler performs cleanup.
        });
    });

    wss.on('error', function (error) {
        log('[ws] server error: ' + (error && error.message ? error.message : error));
    });

    server.on('upgrade', function (req, socket, head) {
        let pathname = '';
        try {
            pathname = new URL(req.url, 'http://localhost').pathname;
        } catch (error) {
            socket.destroy();
            return;
        }

        if (pathname !== '/ws') {
            socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }

        if (!isLocalNetworkAddress(req.socket.remoteAddress)) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }

        const origin = req.headers.origin;
        if (origin && !isAllowedOrigin(origin)) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }

        wss.handleUpgrade(req, socket, head, function (ws) {
            wss.emit('connection', ws, req);
        });
    });

    function close() {
        if (closingPromise) return closingPromise;

        closingPromise = new Promise(function (resolve) {
            stopMonitor();
            clearInterval(heartbeatTimer);
            closeDiscovery();

            for (const ws of clients) {
                try {
                    sendJson(ws, {
                        type: 'error',
                        code: 'SERVER_SHUTDOWN',
                        message: 'Receiver is shutting down.'
                    });
                    ws.close(1001, 'receiver shutdown');
                } catch (error) {
                    // Best effort.
                }
            }

            let finished = false;
            function finish() {
                if (finished) return;
                finished = true;
                try { wss.close(); } catch (error) { /* ignore */ }
                Promise.resolve()
                    .then(function () { return executor.whenIdle(); })
                    .then(function () { return platform.shutdown(); })
                    .catch(function () { /* ignore */ })
                    .then(function () { return discoveryClosing; })
                    .catch(function () { /* ignore */ })
                    .then(function () { resolve(); });
            }

            if (!server.listening) {
                for (const ws of clients) {
                    try { ws.terminate(); } catch (error) { /* ignore */ }
                }
                clients.clear();
                finish();
                return;
            }

            server.close(function () {
                finish();
            });

            if (typeof server.closeIdleConnections === 'function') {
                try { server.closeIdleConnections(); } catch (error) { /* ignore */ }
            }

            const forceTimer = setTimeout(function () {
                for (const ws of clients) {
                    try { ws.terminate(); } catch (error) { /* ignore */ }
                }
                if (typeof server.closeAllConnections === 'function') {
                    try { server.closeAllConnections(); } catch (error) { /* ignore */ }
                }
            }, 200);
            if (forceTimer.unref) forceTimer.unref();
        });

        return closingPromise;
    }

    return {
        app: app,
        server: server,
        wss: wss,
        config: config,
        platform: platform,
        executor: executor,
        version: version,
        log: log,
        close: close,
        attachDiscovery: attachDiscovery,
        discoveryPort: null,
        _clients: clients
    };
}

function isLoopbackBind(bind) {
    const value = typeof bind === 'string' ? bind.trim().toLowerCase() : '';
    return value === '127.0.0.1' || value === '::1' || value === 'localhost';
}

function startReceiver(options) {
    options = options || {};
    const receiver = createReceiver(options);
    return new Promise(function (resolve, reject) {
        function onError(error) {
            receiver.server.removeListener('error', onError);
            reject(error);
        }
        receiver.server.once('error', onError);
        receiver.server.listen(receiver.config.port, receiver.config.bind, function () {
            receiver.server.removeListener('error', onError);

            if (options.discovery === false || isLoopbackBind(receiver.config.bind)) {
                resolve(receiver);
                return;
            }

            const responder = createDiscoveryResponder({
                port: receiver.server.address().port,
                pin: receiver.config.pin,
                version: receiver.version,
                platform: process.platform,
                dryRun: receiver.platform.dryRun === true,
                service: SERVICE_NAME,
                discoveryPort: options.discoveryPort,
                log: receiver.log
            });
            receiver.attachDiscovery(responder);
            responder.start().then(function (discoveryPort) {
                receiver.discoveryPort = discoveryPort;
                resolve(receiver);
            }, function () {
                resolve(receiver);
            });
        });
    });
}

function printStartup(config, platform, port, discoveryPort) {
    const lanUrls = getLanUrls(port);
    const line = '============================================================';
    console.log(line);
    console.log(' Media Remote receiver v' + VERSION);
    console.log(line);
    console.log(' Status:      RUNNING');
    console.log(' Listening:   ' + config.bind + ':' + port + (platform.dryRun ?
        '   [DRY RUN: no real keys will be injected]' :
        '   [Windows SendInput active]'));
    console.log(' Discovery:   ' + (discoveryPort ?
        'UDP ' + discoveryPort + '   [the Android app scans for this receiver automatically]' :
        'disabled (loopback bind or UDP ' + DISCOVERY_PORT + ' unavailable)'));
    console.log(' Pairing PIN: ' + config.pin);
    console.log(' Config file: ' + config.configPath + (config.configFileExists ? '' : ' (not found; using defaults)'));
    console.log(' Target:      currently active foreground window (global; no Emby/browser targeting)');
    console.log('');

    if (lanUrls.length === 0) {
        console.log(' No LAN IPv4 address was found. Connect this PC to Wi-Fi or Ethernet.');
    } else {
        console.log(' On the Android phone, open Media Remote. It scans the LAN and connects automatically.');
        console.log(' (Fallback / diagnostics: the PC addresses and PIN are below.)');
        lanUrls.forEach(function (entry) {
            console.log('   PC address: ' + entry.address + '    Port: ' + port + '    PIN: ' + config.pin);
            console.log('     (interface: ' + entry.interface + ', receiver URL: ' + entry.url + ')');
        });
    }

    console.log('');
    console.log(' Keep this window open while using the remote. Press Ctrl+C to stop.');
    if (config.bind === '127.0.0.1' || config.bind === '::1' || config.bind === 'localhost') {
        console.log(' WARNING: bound to loopback only; an Android phone on the LAN cannot connect.');
        console.log('          Set "bind": "0.0.0.0" in receiver/config.json to allow LAN access.');
    }
    if (!platform.dryRun) {
        const launcherName = isPackagedExecutable() ?
            process.execPath.replace(/^.*[\\/]/, '') : 'Node.js';
        console.log(' Keys are sent to whichever window is active on the PC when you press a button.');
        console.log(' Tip: if the phone cannot connect, allow ' + launcherName + ' on Private networks in Windows Firewall');
        console.log('      for TCP ' + port + ' and UDP ' + DISCOVERY_PORT + ' (discovery).');
    }
    console.log(line);
}

async function main() {
    let config;
    let platform;
    let receiver;

    try {
        config = loadConfig();
        platform = createPlatform(config);
        receiver = await startReceiver({ config: config, platform: platform });
    } catch (error) {
        console.error('[error] ' + (error && error.message ? error.message : error));
        if (error && error.code === 'EADDRINUSE') {
            console.error('Port ' + (config ? config.port : '') + ' is already in use. Stop the other program or change "port" in receiver/config.json.');
        }
        process.exitCode = 1;
        return;
    }

    printStartup(config, platform, receiver.server.address().port, receiver.discoveryPort);

    let shuttingDown = false;
    async function shutdown(signal) {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log('');
        console.log('[shutdown] ' + signal + ' received; releasing keys and stopping receiver...');
        const force = setTimeout(function () {
            console.error('[shutdown] Forced exit after timeout.');
            process.exit(1);
        }, 3000);
        if (force.unref) force.unref();
        try {
            await receiver.close();
        } catch (error) {
            console.error('[shutdown] ' + (error && error.message ? error.message : error));
        }
        clearTimeout(force);
        console.log('[shutdown] Stopped.');
        process.exit(0);
    }

    process.on('SIGINT', function () { shutdown('SIGINT'); });
    process.on('SIGTERM', function () { shutdown('SIGTERM'); });
    if (process.platform === 'win32') {
        process.on('SIGBREAK', function () { shutdown('SIGBREAK'); });
    }
}

if (require.main === module) {
    main();
}

module.exports = {
    createReceiver: createReceiver,
    startReceiver: startReceiver,
    main: main,
    SERVICE_NAME: SERVICE_NAME,
    VERSION: VERSION
};
