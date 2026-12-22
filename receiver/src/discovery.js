'use strict';

/**
 * LAN auto-discovery responder for the Media Remote receiver.
 *
 * The Android app cannot broadcast UDP from a WebView, so the native shell
 * broadcasts a small JSON discovery probe on UDP 8766 and this responder
 * answers with the receiver's HTTP port, version and pairing PIN. The app uses
 * the source address of the reply as the PC's LAN address, then opens the
 * normal authenticated WebSocket.
 *
 * Only requests from loopback/private LAN addresses are answered, replies are
 * rate-limited per sender, and the socket is best-effort: if UDP 8766 is
 * already taken the receiver still runs normally and the app can fall back to
 * a saved connection.
 */

const dgram = require('dgram');
const os = require('os');
const { isLocalNetworkAddress } = require('./network');

const DISCOVERY_PORT = 8766;
const SERVICE_NAME = 'media-remote-receiver';
const MAX_REQUEST_BYTES = 512;
const MIN_REPLY_INTERVAL_MS = 120;

function createDiscoveryResponder(options) {
    options = options || {};
    const log = typeof options.log === 'function' ? options.log : console.log;
    const service = typeof options.service === 'string' && options.service ? options.service : SERVICE_NAME;
    const httpPort = options.port;
    const pin = options.pin;
    const version = typeof options.version === 'string' ? options.version : '';
    const dryRun = options.dryRun === true;
    const platform = typeof options.platform === 'string' ? options.platform : process.platform;
    const hostname = typeof options.hostname === 'string' && options.hostname ? options.hostname : os.hostname();
    const discoveryPort = options.discoveryPort === undefined ? DISCOVERY_PORT : options.discoveryPort;
    const bindAddress = typeof options.bindAddress === 'string' && options.bindAddress ?
        options.bindAddress : '0.0.0.0';

    let socket = null;
    let started = false;
    let actualPort = discoveryPort;
    const lastReplyAt = new Map();

    function pruneReplyTimes(now) {
        if (lastReplyAt.size <= 64) return;
        for (const entry of lastReplyAt) {
            if (now - entry[1] > 60000) lastReplyAt.delete(entry[0]);
        }
    }

    function handleMessage(msg, rinfo) {
        if (!socket || !msg || msg.length === 0 || msg.length > MAX_REQUEST_BYTES) return;
        if (!isLocalNetworkAddress(rinfo.address)) return;

        let request;
        try {
            request = JSON.parse(msg.toString('utf8'));
        } catch (error) {
            return;
        }
        if (!request || typeof request !== 'object' || Array.isArray(request)) return;
        if (request.type !== 'discover' || request.service !== service) return;

        const now = Date.now();
        const last = lastReplyAt.get(rinfo.address) || 0;
        if (now - last < MIN_REPLY_INTERVAL_MS) return;
        lastReplyAt.set(rinfo.address, now);
        pruneReplyTimes(now);

        const response = {
            type: 'receiver',
            service: service,
            version: version,
            port: httpPort,
            pin: pin,
            name: hostname,
            platform: platform,
            dryRun: dryRun
        };
        const payload = Buffer.from(JSON.stringify(response), 'utf8');
        try {
            socket.send(payload, 0, payload.length, rinfo.port, rinfo.address, function (error) {
                if (error) {
                    log('[discovery] Could not reply to ' + rinfo.address + ': ' +
                        (error && error.message ? error.message : error));
                }
            });
        } catch (error) {
            log('[discovery] Could not send reply: ' + (error && error.message ? error.message : error));
        }
    }

    function start() {
        return new Promise(function (resolve) {
            if (started) {
                resolve(actualPort);
                return;
            }
            started = true;

            const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
            socket = sock;
            let settled = false;

            function fail(error) {
                if (settled) return;
                settled = true;
                log('[discovery] UDP discovery unavailable: ' +
                    (error && error.message ? error.message : error));
                try { sock.close(); } catch (closeError) { /* ignore */ }
                if (socket === sock) socket = null;
                started = false;
                resolve(null);
            }

            sock.once('error', fail);
            sock.on('message', handleMessage);

            sock.bind(discoveryPort, bindAddress, function () {
                if (settled) return;
                settled = true;
                sock.removeListener('error', fail);
                sock.on('error', function (error) {
                    log('[discovery] UDP error: ' + (error && error.message ? error.message : error));
                });
                try {
                    actualPort = sock.address().port;
                } catch (error) {
                    actualPort = discoveryPort;
                }
                log('[discovery] Listening on UDP ' + actualPort + ' for LAN auto-discovery');
                resolve(actualPort);
            });
        });
    }

    function close() {
        return new Promise(function (resolve) {
            lastReplyAt.clear();
            started = false;
            const sock = socket;
            socket = null;
            if (!sock) {
                resolve();
                return;
            }
            try {
                sock.close(function () { resolve(); });
            } catch (error) {
                resolve();
            }
        });
    }

    return {
        start: start,
        close: close,
        get port() { return actualPort; },
        get address() { return bindAddress; }
    };
}

module.exports = {
    DISCOVERY_PORT: DISCOVERY_PORT,
    SERVICE_NAME: SERVICE_NAME,
    createDiscoveryResponder: createDiscoveryResponder
};
