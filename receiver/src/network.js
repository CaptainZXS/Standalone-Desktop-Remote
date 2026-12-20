'use strict';

const net = require('net');
const os = require('os');

function stripMappedPrefix(address) {
    if (typeof address !== 'string') return '';
    let value = address.trim();
    if (value.toLowerCase().startsWith('::ffff:')) {
        value = value.slice(7);
    }
    return value;
}

/**
 * True for loopback and private LAN addresses (IPv4 RFC1918/link-local, IPv6
 * loopback, link-local and unique-local). Public addresses are rejected: this
 * receiver is not meant to be reachable from the internet or a port forward.
 */
function isLocalNetworkAddress(address) {
    const value = stripMappedPrefix(address);
    if (!value) return false;

    if (net.isIPv4(value)) {
        const parts = value.split('.').map(Number);
        if (parts.some(function (part) { return !Number.isInteger(part) || part < 0 || part > 255; })) {
            return false;
        }
        const a = parts[0];
        const b = parts[1];
        if (a === 127) return true; // loopback
        if (a === 10) return true; // 10.0.0.0/8
        if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a === 192 && b === 168) return true; // 192.168.0.0/16
        if (a === 169 && b === 254) return true; // link-local
        return false;
    }

    if (net.isIPv6(value)) {
        const lower = value.toLowerCase();
        if (lower === '::1') return true; // loopback
        if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
            return true; // link-local fe80::/10
        }
        if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique-local fc00::/7
        return false;
    }

    return false;
}

/**
 * Browser origins allowed to call the receiver API or open its WebSocket.
 * The Android UI is served from the fixed virtual origin http://appassets.local;
 * localhost origins are allowed for local testing. Non-browser clients (curl,
 * tests, the Android app if it ever talks natively) send no Origin header and
 * are handled separately.
 */
function isAllowedOrigin(origin) {
    if (!origin || typeof origin !== 'string') return true;
    let parsed;
    try {
        parsed = new URL(origin);
    } catch (error) {
        return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const hostname = (parsed.hostname || '').toLowerCase();
    if (hostname === 'appassets.local') return true;
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]') {
        return true;
    }
    return false;
}

/**
 * @returns {{interface:string, address:string, url:string}[]}
 */
function getLanUrls(port) {
    const results = [];
    const interfaces = os.networkInterfaces();
    Object.keys(interfaces).forEach(function (name) {
        const entries = interfaces[name] || [];
        entries.forEach(function (entry) {
            if (!entry) return;
            const family = entry.family === 'IPv4' || entry.family === 4;
            if (!family) return;
            if (entry.internal) return;
            if (!isLocalNetworkAddress(entry.address)) return;
            results.push({
                interface: name,
                address: entry.address,
                url: 'http://' + entry.address + ':' + port
            });
        });
    });
    return results;
}

module.exports = {
    stripMappedPrefix: stripMappedPrefix,
    isLocalNetworkAddress: isLocalNetworkAddress,
    isAllowedOrigin: isAllowedOrigin,
    getLanUrls: getLanUrls
};
