'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { COMMANDS, getCommand, listCommandsForClient } = require('../src/commands');
const {
    buildKeyEvents,
    buildReleaseEvents,
    releaseAllEvents,
    KEY_DEFINITIONS
} = require('../src/keycodes');
const { toInput, constants: INPUT_CONSTANTS } = require('../src/platform/windows');
const { validateConfig } = require('../src/config');
const { isLocalNetworkAddress, isAllowedOrigin } = require('../src/network');

// The binding table from the project specification. Every entry must exist in
// the central command map with exactly these tokens in this order.
const EXPECTED_BINDINGS = [
    ['nav.back', 'Alt+Left', ['Alt', 'Left']],
    ['nav.backAlt', 'Alt+B', ['Alt', 'B']],
    ['nav.forward', 'Alt+Right', ['Alt', 'Right']],
    ['nav.home', 'Home', ['Home']],
    ['nav.liveTv', 'Ctrl+T', ['Ctrl', 'T']],
    ['nav.tvGuide', 'Ctrl+G', ['Ctrl', 'G']],
    ['nav.recordings', 'Ctrl+O', ['Ctrl', 'O']],
    ['nav.scrollUp', 'PageUp', ['PageUp']],
    ['nav.scrollDown', 'PageDown', ['PageDown']],
    ['nav.end', 'End', ['End']],
    ['play.toggle', 'Space', ['Space']],
    ['play.toggleAlt', 'Ctrl+P', ['Ctrl', 'P']],
    ['play.selected', 'Ctrl+Shift+P', ['Ctrl', 'Shift', 'P']],
    ['play.stop', 'Ctrl+Shift+S', ['Ctrl', 'Shift', 'S']],
    ['play.audio', 'Ctrl+Shift+A', ['Ctrl', 'Shift', 'A']],
    ['play.subtitle', 'Ctrl+U', ['Ctrl', 'U']],
    ['play.skipForward', 'Ctrl+Shift+F', ['Ctrl', 'Shift', 'F']],
    ['play.next', 'Ctrl+F', ['Ctrl', 'F']],
    ['play.skipBackward', 'Ctrl+Shift+B', ['Ctrl', 'Shift', 'B']],
    ['play.previous', 'Ctrl+B', ['Ctrl', 'B']],
    ['play.rewind', 'Shift+Left', ['Shift', 'Left']],
    ['play.fastForward', 'Shift+Right', ['Shift', 'Right']],
    ['play.rewindArrow', 'Left', ['Left']],
    ['play.fastForwardArrow', 'Right', ['Right']],
    ['play.fullscreen', 'F', ['F']],
    ['chapter.next', 'PageUp', ['PageUp']],
    ['chapter.previous', 'PageDown', ['PageDown']],
    ['volume.mute', 'F8', ['F8']],
    ['volume.muteAlt', 'M', ['M']],
    ['volume.down', 'F9', ['F9']],
    ['volume.up', 'F10', ['F10']]
];

test('central command map preserves every required binding exactly', () => {
    assert.deepEqual(Object.keys(COMMANDS).sort(), EXPECTED_BINDINGS.map((entry) => entry[0]).sort());

    for (const [id, shortcut, keys] of EXPECTED_BINDINGS) {
        const command = getCommand(id);
        assert.ok(command, `missing command ${id}`);
        assert.equal(command.id, id);
        assert.equal(command.shortcut, shortcut, `shortcut display for ${id}`);
        assert.deepEqual(Array.from(command.keys), keys, `key tokens for ${id}`);
        assert.ok(Object.isFrozen(command));
        assert.ok(Object.isFrozen(command.keys));
    }
});

test('navigation and playback contexts keep separate PageUp/PageDown command IDs', () => {
    assert.deepEqual(COMMANDS['nav.scrollUp'].keys, ['PageUp']);
    assert.deepEqual(COMMANDS['chapter.next'].keys, ['PageUp']);
    assert.deepEqual(COMMANDS['nav.scrollDown'].keys, ['PageDown']);
    assert.deepEqual(COMMANDS['chapter.previous'].keys, ['PageDown']);
    assert.notEqual('nav.scrollUp', 'chapter.next');
    assert.notEqual('nav.scrollDown', 'chapter.previous');
});

test('key chord compiler emits ordered down/up events and releases modifiers', () => {
    const ctrlShiftP = buildKeyEvents(['Ctrl', 'Shift', 'P']);
    assert.deepEqual(ctrlShiftP, [
        { vk: 0x11, extended: false, up: false },
        { vk: 0x10, extended: false, up: false },
        { vk: 0x50, extended: false, up: false },
        { vk: 0x50, extended: false, up: true },
        { vk: 0x10, extended: false, up: true },
        { vk: 0x11, extended: false, up: true }
    ]);

    const altLeft = buildKeyEvents(['Alt', 'Left']);
    assert.deepEqual(altLeft, [
        { vk: 0x12, extended: false, up: false },
        { vk: 0x25, extended: true, up: false },
        { vk: 0x25, extended: true, up: true },
        { vk: 0x12, extended: false, up: true }
    ]);

    const space = buildKeyEvents(['Space']);
    assert.deepEqual(space, [
        { vk: 0x20, extended: false, up: false },
        { vk: 0x20, extended: false, up: true }
    ]);
});

test('every command compiles to balanced events with a release for each down', () => {
    const modifierVks = new Set([KEY_DEFINITIONS.Ctrl.vk, KEY_DEFINITIONS.Shift.vk, KEY_DEFINITIONS.Alt.vk]);

    for (const id of Object.keys(COMMANDS)) {
        const events = buildKeyEvents(COMMANDS[id].keys);
        const down = events.filter((event) => !event.up);
        const up = events.filter((event) => event.up);
        assert.ok(down.length >= 1, `${id} has a key down`);
        assert.equal(down.length, up.length, `${id} has matching key ups`);
        assert.ok(down.some((event) => !modifierVks.has(event.vk)), `${id} has a non-modifier key`);

        // Every down event has a matching up event with the same vk + extended flag.
        for (const downEvent of down) {
            const match = up.find((event) =>
                event.vk === downEvent.vk && event.extended === downEvent.extended
            );
            assert.ok(match, `${id} releases vk ${downEvent.vk}`);
        }

        // Modifier key-ups come after the non-modifier key up.
        const lastBaseUpIndex = events.reduce((last, event, index) => {
            return event.up && !modifierVks.has(event.vk) ? index : last;
        }, -1);
        events.forEach((event, index) => {
            if (event.up && modifierVks.has(event.vk)) {
                assert.ok(index > lastBaseUpIndex, `${id} releases modifiers last`);
            }
        });
    }
});

test('release fail-safe and shutdown events only contain key ups', () => {
    const release = buildReleaseEvents(['Ctrl', 'Shift', 'P']);
    assert.ok(release.length >= 3);
    assert.ok(release.every((event) => event.up === true));
    assert.deepEqual(release.map((event) => event.vk), [0x50, 0x10, 0x11]);

    const all = releaseAllEvents();
    assert.deepEqual(all.map((event) => event.vk), [0x10, 0x12, 0x11]);
    assert.ok(all.every((event) => event.up === true));
});

test('invalid key tokens are rejected', () => {
    assert.throws(() => buildKeyEvents(['Ctrl', 'NotAKey']));
    assert.throws(() => buildKeyEvents(['Ctrl']));
    assert.throws(() => buildKeyEvents([]));
});

test('INPUT conversion sets keyboard type, extended flag and key-up flag', () => {
    const down = toInput({ vk: 0x25, extended: true, up: false });
    assert.equal(down.type, INPUT_CONSTANTS.INPUT_KEYBOARD);
    assert.equal(down.u.ki.wVk, 0x25);
    assert.equal(down.u.ki.dwFlags, INPUT_CONSTANTS.KEYEVENTF_EXTENDEDKEY);

    const up = toInput({ vk: 0x25, extended: true, up: true });
    assert.equal(up.u.ki.dwFlags, INPUT_CONSTANTS.KEYEVENTF_EXTENDEDKEY | INPUT_CONSTANTS.KEYEVENTF_KEYUP);

    const plain = toInput({ vk: 0x20, extended: false, up: true });
    assert.equal(plain.u.ki.dwFlags, INPUT_CONSTANTS.KEYEVENTF_KEYUP);
});

test('client command catalog exposes labels and shortcuts only', () => {
    const catalog = listCommandsForClient();
    assert.equal(Object.keys(catalog).length, Object.keys(COMMANDS).length);
    for (const id of Object.keys(COMMANDS)) {
        assert.deepEqual(Object.keys(catalog[id]).sort(), ['label', 'shortcut']);
        assert.equal(catalog[id].shortcut, COMMANDS[id].shortcut);
        assert.equal(catalog[id].keys, undefined);
    }
    assert.equal(getCommand('constructor'), null);
    assert.equal(getCommand('__proto__'), null);
    assert.equal(getCommand('rm -rf /'), null);
});

test('config validation rejects unsafe or broken settings and ignores legacy target fields', () => {
    const valid = validateConfig({
        bind: '0.0.0.0', port: '8765', pin: '1234',
        // Old config files may still contain these; they must be ignored rather
        // than re-enabling Emby window matching or focus requirements.
        targetWindowTitle: 'Emby', targetProcess: '(chrome|msedge)\\.exe'
    });
    assert.equal(valid.port, 8765);
    assert.equal(valid.bind, '0.0.0.0');
    assert.equal(valid.pin, '1234');
    assert.equal(valid.targetWindowTitle, undefined);
    assert.equal(valid.targetProcess, undefined);

    // Even invalid regex-looking legacy values must not break startup now that
    // no window-title or process matching is performed.
    assert.equal(validateConfig({ pin: '1234', targetWindowTitle: '[' }).targetWindowTitle, undefined);
    assert.equal(validateConfig({ pin: '1234', targetProcess: '(' }).targetProcess, undefined);

    assert.throws(() => validateConfig({ pin: '' }), /pin/);
    assert.throws(() => validateConfig({ port: 70000 }), /port/);
    assert.throws(() => validateConfig({ port: 'abc' }), /port/);
});

test('LAN access guard allows only loopback/private addresses', () => {
    for (const address of [
        '127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.254',
        '192.168.0.110', '::ffff:192.168.1.20', '169.254.10.1', 'fe80::1', 'fd00::1234'
    ]) {
        assert.equal(isLocalNetworkAddress(address), true, `expected local: ${address}`);
    }
    for (const address of [
        '8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '100.64.0.1', '203.0.113.5',
        '2001:4860:4860::8888', '', null, undefined
    ]) {
        assert.equal(isLocalNetworkAddress(address), false, `expected rejected: ${address}`);
    }
});

test('allowed browser origins are the Android WebView origin and localhost', () => {
    for (const origin of [
        'http://appassets.local', 'https://appassets.local', 'http://localhost:3000',
        'http://127.0.0.1:8765', 'http://[::1]:8765'
    ]) {
        assert.equal(isAllowedOrigin(origin), true, `expected allowed origin: ${origin}`);
    }
    for (const origin of [
        'http://evil.example', 'https://192.168.0.101', 'null', 'file://', 'javascript:alert(1)', 'not a url'
    ]) {
        assert.equal(isAllowedOrigin(origin), false, `expected rejected origin: ${origin}`);
    }
});
