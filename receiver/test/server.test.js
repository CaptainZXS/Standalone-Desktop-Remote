'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');

const { startReceiver } = require('../server');
const { createDryRunPlatform } = require('../src/platform/dry-run');
const { COMMANDS } = require('../src/commands');

const TEST_VERSION = '1.0.0-test';
const APP_ORIGIN = 'http://appassets.local';

function testConfig(overrides) {
    return Object.assign({
        bind: '127.0.0.1',
        port: 0,
        pin: '1234',
        dryRun: true
    }, overrides || {});
}

async function boot(t, options) {
    options = options || {};
    const platform = options.platform || createDryRunPlatform();
    if (options.foregroundAvailable === false && typeof platform._setForegroundAvailable === 'function') {
        platform._setForegroundAvailable(false);
    }
    const receiver = await startReceiver({
        config: testConfig(options.config),
        platform: platform,
        log: function () {},
        version: TEST_VERSION,
        discovery: false
    });
    t.after(async function () {
        await receiver.close();
    });
    const port = receiver.server.address().port;
    return {
        receiver: receiver,
        platform: platform,
        port: port,
        baseUrl: 'http://127.0.0.1:' + port,
        wsUrl: 'ws://127.0.0.1:' + port + '/ws'
    };
}

async function request(url, options) {
    const response = await fetch(url, options);
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (error) { body = null; }
    return { response: response, body: body, text: text };
}

/**
 * Queueing WebSocket test client: attaches listeners before 'open' so the
 * receiver's immediate hello frame cannot be missed.
 */
function createWsClient(url, headers) {
    return new Promise(function (resolve, reject) {
        const ws = new WebSocket(url, { headers: headers || {} });
        const queue = [];
        const waiters = [];
        let opened = false;
        let closed = null;

        ws.on('message', function (data) {
            let message;
            try { message = JSON.parse(data.toString()); } catch (error) { return; }
            if (waiters.length > 0) {
                const waiter = waiters.shift();
                waiter.resolve(message);
            } else {
                queue.push(message);
            }
        });

        ws.on('close', function (code, reason) {
            closed = { code: code, reason: reason ? reason.toString() : '' };
            while (waiters.length > 0) {
                const waiter = waiters.shift();
                waiter.reject(new Error('WebSocket closed (' + code + ')'));
            }
        });

        ws.on('error', function (error) {
            if (!opened) reject(error);
        });

        ws.once('unexpected-response', function (req, response) {
            const error = new Error('Unexpected HTTP response: ' + response.statusCode);
            error.statusCode = response.statusCode;
            reject(error);
        });

        ws.once('open', function () {
            opened = true;
            resolve({
                ws: ws,
                next: function (timeoutMs) {
                    if (queue.length > 0) return Promise.resolve(queue.shift());
                    if (closed) {
                        return Promise.reject(new Error('WebSocket closed (' + closed.code + ')'));
                    }
                    return new Promise(function (resolveMessage, rejectMessage) {
                        let timer = null;
                        const waiter = {
                            resolve: function (message) {
                                if (timer) clearTimeout(timer);
                                resolveMessage(message);
                            },
                            reject: function (error) {
                                if (timer) clearTimeout(timer);
                                rejectMessage(error);
                            }
                        };
                        timer = setTimeout(function () {
                            const index = waiters.indexOf(waiter);
                            if (index !== -1) waiters.splice(index, 1);
                            rejectMessage(new Error('Timed out waiting for WebSocket message'));
                        }, timeoutMs || 3000);
                        waiters.push(waiter);
                    });
                },
                send: function (object) {
                    ws.send(JSON.stringify(object));
                },
                close: function () {
                    try { ws.close(); } catch (error) { /* ignore */ }
                }
            });
        });
    });
}

async function authenticate(url, pin, headers) {
    const client = await createWsClient(url, headers || { Origin: APP_ORIGIN });
    const hello = await client.next();
    client.send({ type: 'auth', pin: pin == null ? '1234' : pin, client: 'test', version: '1.0.0' });
    const ready = await client.next();
    return { client: client, hello: hello, ready: ready };
}

test('health is unauthenticated, reports status and enforces origin/CORS rules', async function (t) {
    const ctx = await boot(t);

    const bare = await request(ctx.baseUrl + '/api/health');
    assert.equal(bare.response.status, 200);
    assert.equal(bare.body.ok, true);
    assert.equal(bare.body.service, 'media-remote-receiver');
    assert.equal(bare.body.version, TEST_VERSION);
    assert.equal(bare.body.dryRun, true);
    assert.equal(bare.body.targetDetected, true);
    assert.equal(bare.response.headers.get('access-control-allow-origin'), '*');
    assert.equal(bare.response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(bare.response.headers.get('cache-control'), 'no-store');

    const app = await request(ctx.baseUrl + '/api/health', { headers: { Origin: APP_ORIGIN } });
    assert.equal(app.response.status, 200);
    assert.equal(app.response.headers.get('access-control-allow-origin'), APP_ORIGIN);
    assert.match(app.response.headers.get('vary') || '', /Origin/i);

    const preflight = await request(ctx.baseUrl + '/api/health', {
        method: 'OPTIONS',
        headers: {
            Origin: APP_ORIGIN,
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Private-Network': 'true'
        }
    });
    assert.equal(preflight.response.status, 204);
    assert.equal(preflight.response.headers.get('access-control-allow-origin'), APP_ORIGIN);
    assert.match(preflight.response.headers.get('access-control-allow-methods') || '', /GET/);
    assert.equal(preflight.response.headers.get('access-control-allow-private-network'), 'true');

    const evil = await request(ctx.baseUrl + '/api/health', { headers: { Origin: 'http://evil.example' } });
    assert.equal(evil.response.status, 403);
    assert.equal(evil.body.code, 'FORBIDDEN_ORIGIN');

    const root = await request(ctx.baseUrl + '/');
    assert.equal(root.response.status, 200);
    assert.equal(root.body.service, 'media-remote-receiver');
    assert.equal(typeof root.body.message, 'string');

    const missing = await request(ctx.baseUrl + '/does-not-exist');
    assert.equal(missing.response.status, 404);
    assert.equal(missing.body.code, 'NOT_FOUND');
});

test('status and command endpoints require the pairing PIN', async function (t) {
    const ctx = await boot(t);

    const statusNoPin = await request(ctx.baseUrl + '/api/status');
    assert.equal(statusNoPin.response.status, 401);
    assert.equal(statusNoPin.body.code, 'AUTH_REQUIRED');

    const statusWrongPin = await request(ctx.baseUrl + '/api/status', {
        headers: { 'X-Pairing-Pin': '0000' }
    });
    assert.equal(statusWrongPin.response.status, 401);

    const statusOk = await request(ctx.baseUrl + '/api/status', {
        headers: { 'X-Pairing-Pin': '1234', Origin: APP_ORIGIN }
    });
    assert.equal(statusOk.response.status, 200);
    assert.equal(statusOk.body.ok, true);
    assert.equal(statusOk.body.target.detected, true);
    assert.equal(Object.keys(statusOk.body.commands).length, Object.keys(COMMANDS).length);
    for (const id of Object.keys(statusOk.body.commands)) {
        assert.equal(statusOk.body.commands[id].keys, undefined);
        assert.equal(typeof statusOk.body.commands[id].shortcut, 'string');
    }

    const bearerOk = await request(ctx.baseUrl + '/api/status', {
        headers: { Authorization: 'Bearer 1234' }
    });
    assert.equal(bearerOk.response.status, 200);

    const commandNoPin = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'play.toggle' })
    });
    assert.equal(commandNoPin.response.status, 401);
    assert.equal(commandNoPin.body.code, 'AUTH_REQUIRED');

    const commandWrongPin = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pairing-Pin': '9999' },
        body: JSON.stringify({ command: 'play.toggle' })
    });
    assert.equal(commandWrongPin.response.status, 401);
    assert.equal(ctx.platform._history.length, 0);
});

test('HTTP command endpoint accepts only whitelisted command IDs and reports results', async function (t) {
    const ctx = await boot(t);
    const headers = { 'Content-Type': 'application/json', 'X-Pairing-Pin': '1234', Origin: APP_ORIGIN };

    const injected = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ command: 'powershell.exe -Command calc' })
    });
    assert.equal(injected.response.status, 400);
    assert.equal(injected.body.code, 'UNKNOWN_COMMAND');
    assert.equal(ctx.platform._history.length, 0);

    const objectCommand = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ command: { id: 'play.toggle' }, keys: ['Alt', 'F4'] })
    });
    assert.equal(objectCommand.response.status, 400);
    assert.equal(ctx.platform._history.length, 0);

    const badJson = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: headers,
        body: '{not-json'
    });
    assert.equal(badJson.response.status, 400);
    assert.equal(badJson.body.code, 'BAD_REQUEST');

    const ok = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ command: 'play.toggle' })
    });
    assert.equal(ok.response.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.command, 'play.toggle');
    assert.equal(ok.body.label, 'Play / Pause');
    assert.equal(ok.body.shortcut, 'Space');
    assert.equal(ok.body.target.detected, true);
    assert.deepEqual(ctx.platform._history.map(function (entry) { return entry.id; }), ['play.toggle']);
    assert.deepEqual(Array.from(ctx.platform._history[0].keys), ['Space']);
    assert.equal(ok.response.headers.get('access-control-allow-origin'), APP_ORIGIN);

    // Repeated commands (the hold-to-repeat path) all complete in order.
    const repeated = [];
    for (let i = 0; i < 5; i++) {
        repeated.push(request(ctx.baseUrl + '/api/command', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ command: 'volume.up' })
        }));
    }
    const repeatedResults = await Promise.all(repeated);
    for (const result of repeatedResults) {
        assert.equal(result.response.status, 200);
        assert.equal(result.body.ok, true);
    }
    assert.equal(ctx.platform._history.length, 6);
    assert.ok(ctx.platform._history.slice(1).every(function (entry) { return entry.id === 'volume.up'; }));
});

test('WebSocket requires auth, sends ready catalog, and executes every whitelisted command', async function (t) {
    const ctx = await boot(t);
    const client = await createWsClient(ctx.wsUrl, { Origin: APP_ORIGIN });
    t.after(function () { client.close(); });

    const hello = await client.next();
    assert.equal(hello.type, 'hello');
    assert.equal(hello.service, 'media-remote-receiver');
    assert.equal(hello.pinRequired, true);

    // Anything except auth before authentication is rejected without closing.
    client.send({ type: 'status' });
    const preAuthStatus = await client.next();
    assert.equal(preAuthStatus.type, 'error');
    assert.equal(preAuthStatus.code, 'AUTH_REQUIRED');

    client.send({ type: 'auth', pin: '1234', client: 'android-webview', version: '1.0.0' });
    const ready = await client.next();
    assert.equal(ready.type, 'ready');
    assert.equal(ready.version, TEST_VERSION);
    assert.equal(ready.target.detected, true);
    assert.equal(ready.target.process, 'foreground-app');
    assert.equal(Object.keys(ready.commands).length, Object.keys(COMMANDS).length);
    assert.deepEqual(ready.commands['play.selected'], { label: 'Play selected', shortcut: 'Ctrl+Shift+P' });

    const expectedOrder = [];
    for (const id of Object.keys(COMMANDS)) {
        const requestId = 'c_' + id;
        client.send({ type: 'command', id: requestId, command: id });
        const result = await client.next();
        assert.equal(result.type, 'result');
        assert.equal(result.id, requestId, `id echoed for ${id}`);
        assert.equal(result.ok, true, `ok for ${id}`);
        assert.equal(result.command, id);
        assert.equal(result.label, COMMANDS[id].label);
        assert.equal(result.shortcut, COMMANDS[id].shortcut);
        assert.equal(result.target.detected, true);
        expectedOrder.push(id);
    }
    assert.deepEqual(ctx.platform._history.map(function (entry) { return entry.id; }), expectedOrder);
    for (let i = 0; i < expectedOrder.length; i++) {
        assert.deepEqual(Array.from(ctx.platform._history[i].keys), Array.from(COMMANDS[expectedOrder[i]].keys));
    }

    client.send({ type: 'command', id: 'evil', command: 'Alt+F4' });
    const unknown = await client.next();
    assert.equal(unknown.type, 'result');
    assert.equal(unknown.id, 'evil');
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'UNKNOWN_COMMAND');
    assert.equal(ctx.platform._history.length, expectedOrder.length);

    client.send({ type: 'command', command: 'play.toggle' });
    const missingId = await client.next();
    assert.equal(missingId.type, 'result');
    assert.equal(missingId.ok, false);
    assert.equal(missingId.code, 'BAD_REQUEST');

    client.send({ type: 'status' });
    const status = await client.next();
    assert.equal(status.type, 'status');
    assert.equal(status.target.detected, true);

    client.send({ type: 'ping' });
    const pong = await client.next();
    assert.equal(pong.type, 'pong');
    assert.equal(typeof pong.time, 'number');

    client.send({ type: 'not-a-real-type' });
    const unknownType = await client.next();
    assert.equal(unknownType.type, 'error');
    assert.equal(unknownType.code, 'BAD_REQUEST');
});

test('WebSocket rejects an incorrect PIN and closes with 1008', async function (t) {
    const ctx = await boot(t);
    const client = await createWsClient(ctx.wsUrl, { Origin: APP_ORIGIN });
    t.after(function () { client.close(); });

    await client.next(); // hello
    const closed = new Promise(function (resolve) {
        client.ws.once('close', function (code) { resolve(code); });
    });
    client.send({ type: 'auth', pin: '0000' });
    const error = await client.next();
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'AUTH_FAILED');
    assert.equal(await closed, 1008);
    assert.equal(ctx.platform._history.length, 0);
});

test('WebSocket rejects unknown browser origins and non-/ws upgrade paths', async function (t) {
    const ctx = await boot(t);

    await assert.rejects(
        createWsClient(ctx.wsUrl, { Origin: 'http://evil.example' }),
        function (error) { return error.statusCode === 403; }
    );

    await assert.rejects(
        createWsClient('ws://127.0.0.1:' + ctx.port + '/not-ws', { Origin: APP_ORIGIN }),
        function (error) { return error.statusCode === 404; }
    );
});

test('commands go to the active foreground window with no target detection gate', async function (t) {
    // Simulate a desktop where foreground window reporting is unavailable. The
    // old receiver refused to inject; the global receiver must still send keys
    // because SendInput targets whatever window currently has focus.
    const ctx = await boot(t, { foregroundAvailable: false });
    const headers = { 'Content-Type': 'application/json', 'X-Pairing-Pin': '1234' };

    const health = await request(ctx.baseUrl + '/api/health');
    assert.equal(health.response.status, 200);
    assert.equal(health.body.targetDetected, false);

    const httpCommand = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ command: 'play.toggle' })
    });
    assert.equal(httpCommand.response.status, 200);
    assert.equal(httpCommand.body.ok, true);
    assert.equal(httpCommand.body.shortcut, 'Space');
    assert.equal(httpCommand.body.target.detected, false);
    assert.equal(ctx.platform._history.length, 1);
    assert.deepEqual(Array.from(ctx.platform._history[0].keys), ['Space']);

    const auth = await authenticate(ctx.wsUrl, '1234');
    t.after(function () { auth.client.close(); });
    assert.equal(auth.ready.target.detected, false);
    auth.client.send({ type: 'command', id: 'no-foreground', command: 'play.toggle' });
    const result = await auth.client.next();
    assert.equal(result.type, 'result');
    assert.equal(result.id, 'no-foreground');
    assert.equal(result.ok, true);
    assert.equal(result.target.detected, false);
    assert.equal(ctx.platform._history.length, 2);
    assert.deepEqual(Array.from(ctx.platform._history[1].keys), ['Space']);
});

test('oversized command body is rejected before execution', async function (t) {
    const ctx = await boot(t);
    const huge = 'x'.repeat(12 * 1024);
    const result = await request(ctx.baseUrl + '/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pairing-Pin': '1234' },
        body: JSON.stringify({ command: 'play.toggle', padding: huge })
    });
    assert.equal(result.response.status, 413);
    assert.equal(result.body.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(ctx.platform._history.length, 0);
});
