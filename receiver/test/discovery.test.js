'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('dgram');

const { createDiscoveryResponder, DISCOVERY_PORT } = require('../src/discovery');
const { startReceiver } = require('../server');
const { createDryRunPlatform } = require('../src/platform/dry-run');

function probe(port, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
        const socket = dgram.createSocket('udp4');
        let settled = false;

        function finish(error, value) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { socket.close(); } catch (closeError) { /* ignore */ }
            if (error) reject(error);
            else resolve(value);
        }

        const timer = setTimeout(function () {
            finish(null, null);
        }, timeoutMs || 1500);

        socket.on('message', function (msg) {
            let parsed = null;
            try { parsed = JSON.parse(msg.toString('utf8')); } catch (error) { /* leave null */ }
            finish(null, parsed);
        });
        socket.on('error', function (error) {
            finish(error);
        });

        const buffer = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');
        socket.send(buffer, port, '127.0.0.1', function (error) {
            if (error) finish(error);
        });
    });
}

async function startResponder(t, overrides) {
    const responder = createDiscoveryResponder(Object.assign({
        port: 8765,
        pin: '1234',
        version: '1.2.3',
        platform: 'win32',
        dryRun: false,
        hostname: 'PC-TEST',
        discoveryPort: 0,
        log: function () {}
    }, overrides || {}));
    const port = await responder.start();
    assert.ok(port > 0, 'discovery responder should bind an ephemeral port');
    t.after(async function () {
        await responder.close();
    });
    return { responder: responder, port: port };
}

test('discovery answers a LAN probe with receiver connection details', async function (t) {
    const started = await startResponder(t);
    const response = await probe(started.port, {
        type: 'discover',
        service: 'media-remote-receiver',
        client: 'android-webview',
        version: '1.0.0'
    });

    assert.ok(response, 'expected a discovery response');
    assert.equal(response.type, 'receiver');
    assert.equal(response.service, 'media-remote-receiver');
    assert.equal(response.version, '1.2.3');
    assert.equal(response.port, 8765);
    assert.equal(response.pin, '1234');
    assert.equal(response.name, 'PC-TEST');
    assert.equal(response.platform, 'win32');
    assert.equal(response.dryRun, false);
});

test('discovery reports dry-run mode', async function (t) {
    const started = await startResponder(t, { dryRun: true });
    const response = await probe(started.port, {
        type: 'discover',
        service: 'media-remote-receiver'
    });
    assert.ok(response);
    assert.equal(response.dryRun, true);
});

test('discovery ignores malformed and unrelated UDP packets', async function (t) {
    const started = await startResponder(t);

    const malformed = await probe(started.port, 'not json', 300);
    assert.equal(malformed, null);

    const wrongType = await probe(started.port, {
        type: 'status',
        service: 'media-remote-receiver'
    }, 300);
    assert.equal(wrongType, null);

    const wrongService = await probe(started.port, {
        type: 'discover',
        service: 'something-else'
    }, 300);
    assert.equal(wrongService, null);

    const valid = await probe(started.port, {
        type: 'discover',
        service: 'media-remote-receiver'
    });
    assert.ok(valid, 'a valid probe should still be answered');
});

test('discovery default port is 8766', function () {
    assert.equal(DISCOVERY_PORT, 8766);
});

test('startReceiver advertises its HTTP port through UDP discovery', async function (t) {
    const receiver = await startReceiver({
        config: { bind: '0.0.0.0', port: 0, pin: '4321', dryRun: true },
        platform: createDryRunPlatform(),
        version: '9.9.9',
        discoveryPort: 0,
        log: function () {}
    });
    t.after(async function () {
        await receiver.close();
    });

    assert.ok(receiver.discoveryPort > 0, 'receiver should start a discovery responder');
    const httpPort = receiver.server.address().port;
    const response = await probe(receiver.discoveryPort, {
        type: 'discover',
        service: 'media-remote-receiver'
    });

    assert.ok(response, 'expected a discovery response from the running receiver');
    assert.equal(response.port, httpPort);
    assert.equal(response.pin, '4321');
    assert.equal(response.version, '9.9.9');
    assert.equal(response.dryRun, true);
});
