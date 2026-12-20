'use strict';

/**
 * Exercises receiver/src/platform/windows.js without a Windows desktop by
 * replacing Koffi with an in-memory fake of the handful of Win32 APIs it calls.
 *
 * This verifies the actual Windows platform code path: every whitelisted chord
 * is sent through SendInput with key-down + key-up events, and injection does
 * NOT depend on any foreground/target window detection, focus call, or window
 * search. It does not replace testing real SendInput on Windows.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const { getCommand } = require('../src/commands');

const state = {
    sendInputCalls: [],
    foregroundQueries: 0,
    otherApiCalls: [],
    foregroundHwnd: 0x1234,
    sendInputBehavior: function (inputs) { return inputs.length; }
};

const FOREGROUND_TITLE = 'Mock App - Window';
const FOREGROUND_PROCESS_PATH = 'C:\\Program Files\\Mock\\mock.exe';

function resetState() {
    state.sendInputCalls = [];
    state.foregroundQueries = 0;
    state.otherApiCalls = [];
    state.foregroundHwnd = 0x1234;
    state.sendInputBehavior = function (inputs) { return inputs.length; };
    bufferSlots.next = 0;
}

const bufferSlots = { next: 0 };

const koffiMock = {
    struct: function (name) { return name; },
    union: function (name) { return name; },
    sizeof: function () { return 40; },
    alloc: function () {
        const slot = bufferSlots.next;
        bufferSlots.next += 1;
        return { __mockBufferSlot: slot };
    },
    decode: {
        string16: function (buffer) {
            return buffer && buffer.__mockBufferSlot === 0 ? FOREGROUND_TITLE : FOREGROUND_PROCESS_PATH;
        }
    },
    free: function () {},
    load: function (dllName) {
        return {
            func: function (signature) {
                const match = /(\w+)\s*\(/.exec(signature);
                const fnName = match ? match[1] : '';

                switch (fnName) {
                    case 'SendInput':
                        return function (cInputs, pInputs, cbSize) {
                            const inputs = Array.isArray(pInputs) ? pInputs : [];
                            state.sendInputCalls.push({
                                count: cInputs,
                                inputs: JSON.parse(JSON.stringify(inputs)),
                                cbSize: cbSize
                            });
                            return state.sendInputBehavior(inputs);
                        };
                    case 'GetForegroundWindow':
                        return function () {
                            state.foregroundQueries += 1;
                            return state.foregroundHwnd;
                        };
                    case 'GetWindowTextLengthW':
                        return function () { return FOREGROUND_TITLE.length; };
                    case 'GetWindowTextW':
                        return function () { return FOREGROUND_TITLE.length; };
                    case 'GetWindowThreadProcessId':
                        return function (hwnd, pidOut) {
                            if (Array.isArray(pidOut)) pidOut[0] = 4242;
                            return 77;
                        };
                    case 'OpenProcess':
                        return function () { return 1; };
                    case 'QueryFullProcessImageNameW':
                        return function () { return 1; };
                    case 'CloseHandle':
                        return function () { return 1; };
                    default:
                        return function () {
                            state.otherApiCalls.push(dllName + '!' + fnName);
                            return 0;
                        };
                }
            }
        };
    }
};

// Load windows.js as if it were running on Windows, with fake Koffi.
const originalLoad = Module._load;
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
Module._load = function (request) {
    if (request === 'koffi') return koffiMock;
    return originalLoad.apply(this, arguments);
};
Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
let createWindowsPlatform;
try {
    createWindowsPlatform = require('../src/platform/windows').createWindowsPlatform;
} finally {
    Module._load = originalLoad;
}
test.after(function () {
    // Restore the real platform for anything that runs after this file.
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
});

test('Windows path injects Space through SendInput without querying or focusing any window', async function () {
    resetState();
    const platform = createWindowsPlatform({});

    const result = await platform.executeCommand(getCommand('play.toggle'));

    assert.deepEqual(result, { ok: true });
    assert.equal(state.foregroundQueries, 0, 'no foreground/target query before injection');
    assert.equal(state.sendInputCalls.length, 1);
    assert.equal(state.sendInputCalls[0].cbSize, 40);
    assert.equal(state.sendInputCalls[0].count, 2);
    assert.deepEqual(
        state.sendInputCalls[0].inputs.map(function (input) {
            return [input.type, input.u.ki.wVk, input.u.ki.dwFlags];
        }),
        [
            [1, 0x20, 0], // Space down
            [1, 0x20, 0x0002] // Space up
        ]
    );
    assert.deepEqual(state.otherApiCalls, [], 'no window management API was called');
});

test('Windows path sends modifier chords even when no foreground window is reported', async function () {
    resetState();
    state.foregroundHwnd = 0;
    const platform = createWindowsPlatform({});

    // Informational status can say "no foreground window"...
    const status = await platform.getTargetStatus();
    assert.deepEqual(status, {
        detected: false,
        title: '',
        process: '',
        minimized: false,
        focused: false
    });
    assert.equal(state.foregroundQueries, 1);

    // ...and the command must still be injected: there is no target gate.
    const result = await platform.executeCommand(getCommand('play.selected'));
    assert.deepEqual(result, { ok: true });
    assert.equal(state.sendInputCalls.length, 1);
    assert.equal(state.sendInputCalls[0].inputs.length, 6);
    assert.deepEqual(
        state.sendInputCalls[0].inputs.map(function (input) {
            return [input.u.ki.wVk, input.u.ki.dwFlags & 0x0002];
        }),
        [
            [0x11, 0], [0x10, 0], [0x50, 0],
            [0x50, 0x0002], [0x10, 0x0002], [0x11, 0x0002]
        ]
    );
    assert.equal(state.foregroundQueries, 1, 'executeCommand did not query the foreground window');
    assert.deepEqual(state.otherApiCalls, []);
});

test('foreground status reports the active window for information only', async function () {
    resetState();
    const platform = createWindowsPlatform({});

    const status = await platform.getTargetStatus();
    assert.deepEqual(status, {
        detected: true,
        title: FOREGROUND_TITLE,
        process: 'mock.exe',
        minimized: false,
        focused: true
    });
    assert.equal(state.foregroundQueries, 1);
    assert.equal(state.sendInputCalls.length, 0);
});

test('partial SendInput releases every chord key and reports INJECTION_FAILED', async function () {
    resetState();
    state.sendInputBehavior = function (inputs) { return inputs.length - 1; };
    const platform = createWindowsPlatform({});

    const result = await platform.executeCommand(getCommand('play.selected'));

    assert.equal(result.ok, false);
    assert.equal(result.code, 'INJECTION_FAILED');
    assert.match(result.message, /5 of 6/);
    assert.equal(state.sendInputCalls.length, 2);
    assert.equal(state.sendInputCalls[0].inputs.length, 6);
    assert.equal(state.sendInputCalls[1].inputs.length, 3, 'forced release sent for all three chord keys');
    assert.ok(state.sendInputCalls[1].inputs.every(function (input) {
        return (input.u.ki.dwFlags & 0x0002) !== 0;
    }));
});

test('SendInput exception releases modifiers and reports INJECTION_FAILED', async function () {
    resetState();
    state.sendInputBehavior = function () { throw new Error('input blocked'); };
    const platform = createWindowsPlatform({});

    const result = await platform.executeCommand(getCommand('volume.up'));

    assert.equal(result.ok, false);
    assert.equal(result.code, 'INJECTION_FAILED');
    assert.match(result.message, /input blocked/);
    assert.equal(state.sendInputCalls.length, 2);
    assert.equal(state.sendInputCalls[0].inputs.length, 2);
    assert.equal(state.sendInputCalls[1].inputs.length, 1);
    assert.equal((state.sendInputCalls[1].inputs[0].u.ki.dwFlags & 0x0002) !== 0, true);
});
