'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const keybindings = require('../../app/src/main/assets/www/keybindings.js');
const { getCommand } = require('../src/commands');

const EMBY_EXPECTED = [
    ['nav.back', 'Alt+Left', ['Alt', 'Left']],
    ['nav.forward', 'Alt+Right', ['Alt', 'Right']],
    ['nav.home', 'Home', ['Home']],
    ['nav.liveTv', 'Ctrl+T', ['Ctrl', 'T']],
    ['nav.tvGuide', 'Ctrl+G', ['Ctrl', 'G']],
    ['nav.recordings', 'Ctrl+O', ['Ctrl', 'O']],
    ['play.toggle', 'Space', ['Space']],
    ['play.selected', 'Ctrl+Shift+P', ['Ctrl', 'Shift', 'P']],
    ['play.stop', 'Ctrl+Shift+S', ['Ctrl', 'Shift', 'S']],
    ['play.rewind', 'Ctrl+Shift+B', ['Ctrl', 'Shift', 'B']],
    ['play.fastForward', 'Ctrl+Shift+F', ['Ctrl', 'Shift', 'F']],
    ['play.rewindArrow', 'Left', ['Left']],
    ['play.fastForwardArrow', 'Right', ['Right']],
    ['play.previous', 'Ctrl+B', ['Ctrl', 'B']],
    ['play.next', 'Ctrl+F', ['Ctrl', 'F']],
    ['play.fullscreen', 'F', ['F']],
    ['play.audio', 'Ctrl+Shift+A', ['Ctrl', 'Shift', 'A']],
    ['play.subtitle', 'Ctrl+U', ['Ctrl', 'U']],
    ['volume.mute', 'F8', ['F8']],
    ['volume.down', 'F9', ['F9']],
    ['volume.up', 'F10', ['F10']]
];

function memoryStorage() {
    const data = new Map();
    return {
        getItem: function (key) { return data.has(key) ? data.get(key) : null; },
        setItem: function (key, value) { data.set(key, String(value)); },
        removeItem: function (key) { data.delete(key); },
        _dump: function () { return Object.fromEntries(data); }
    };
}

test('Emby Media Server is a built-in preset with every required shortcut', () => {
    assert.equal(keybindings.PRESETS.emby.name, 'Emby Media Server');
    assert.deepEqual(keybindings.PRESET_ORDER, ['default', 'emby']);

    const store = keybindings.loadStore(memoryStorage());
    assert.equal(keybindings.selectPreset(store, 'emby'), true);
    assert.equal(store.activePreset, 'emby');

    for (const [actionId, shortcut, keys] of EMBY_EXPECTED) {
        const action = keybindings.getAction(actionId);
        assert.ok(action, `missing Emby action ${actionId}`);
        const commandId = keybindings.getBinding(store, actionId);
        const command = getCommand(commandId);
        assert.ok(command, `Emby action ${actionId} resolves to a receiver command`);
        assert.equal(command.shortcut, shortcut, `shortcut for ${actionId}`);
        assert.deepEqual(Array.from(command.keys), keys, `key tokens for ${actionId}`);
    }
});

test('default preset keeps the original remote bindings', () => {
    const store = keybindings.loadStore(memoryStorage());
    assert.equal(store.activePreset, 'default');
    assert.equal(keybindings.getBinding(store, 'play.rewind'), 'play.rewind');
    assert.equal(keybindings.getBinding(store, 'play.fastForward'), 'play.fastForward');
    assert.equal(keybindings.getBinding(store, 'play.toggle'), 'play.toggle');
    assert.equal(keybindings.getBinding(store, 'nav.back'), 'nav.back');
    assert.equal(keybindings.getBinding(store, 'play.selected'), 'play.selected');
});

test('individual edits persist per preset and switching does not corrupt saved custom configurations', () => {
    const storage = memoryStorage();
    let store = keybindings.loadStore(storage);
    keybindings.selectPreset(store, 'emby');
    keybindings.setBinding(store, 'nav.back', 'nav.backAlt');
    keybindings.saveStore(storage, store);

    // Reloading simulates restarting the app; the active preset and edit survive.
    store = keybindings.loadStore(storage);
    assert.equal(store.activePreset, 'emby');
    assert.equal(keybindings.getBinding(store, 'nav.back'), 'nav.backAlt');
    assert.equal(keybindings.getBinding(store, 'play.rewind'), 'play.skipBackward');

    // Customize the default preset too, then switch back and forth.
    keybindings.selectPreset(store, 'default');
    keybindings.setBinding(store, 'play.toggle', 'play.toggleAlt');
    keybindings.saveStore(storage, store);

    store = keybindings.loadStore(storage);
    assert.equal(store.activePreset, 'default');
    assert.equal(keybindings.getBinding(store, 'play.toggle'), 'play.toggleAlt');
    assert.equal(keybindings.getBinding(store, 'nav.back'), 'nav.back');

    keybindings.selectPreset(store, 'emby');
    keybindings.saveStore(storage, store);
    store = keybindings.loadStore(storage);
    assert.equal(store.activePreset, 'emby');
    assert.equal(keybindings.getBinding(store, 'nav.back'), 'nav.backAlt');
    assert.equal(keybindings.getBinding(store, 'play.toggle'), 'play.toggle');

    keybindings.selectPreset(store, 'default');
    keybindings.saveStore(storage, store);
    store = keybindings.loadStore(storage);
    assert.equal(keybindings.getBinding(store, 'play.toggle'), 'play.toggleAlt');
    assert.equal(keybindings.getBinding(store, 'nav.back'), 'nav.back');
});

test('unknown profiles and custom fields are preserved when saving', () => {
    const storage = memoryStorage();
    storage.setItem(keybindings.STORAGE_KEY, JSON.stringify({
        version: 1,
        activePreset: 'emby',
        futureTopLevel: { keep: true },
        profiles: {
            futurePreset: { bindings: { custom: 'nav.home' }, note: 'keep me' }
        }
    }));

    const store = keybindings.loadStore(storage);
    keybindings.setBinding(store, 'nav.back', 'nav.backAlt');
    keybindings.saveStore(storage, store);

    const saved = JSON.parse(storage.getItem(keybindings.STORAGE_KEY));
    assert.deepEqual(saved.futureTopLevel, { keep: true });
    assert.deepEqual(saved.profiles.futurePreset, { bindings: { custom: 'nav.home' }, note: 'keep me' });
    assert.equal(saved.profiles.emby.bindings['nav.back'], 'nav.backAlt');
});

test('receiver catalog refresh updates display metadata without changing bindings', () => {
    const store = keybindings.loadStore(memoryStorage());
    keybindings.selectPreset(store, 'emby');
    keybindings.mergeReceiverCommands({
        'play.rewind': { label: 'Rewind (receiver)', shortcut: 'Shift+Left' },
        'nav.liveTv': { label: 'Live TV', shortcut: 'Ctrl+T' }
    });
    assert.equal(keybindings.COMMAND_META['play.rewind'].label, 'Rewind (receiver)');
    assert.equal(keybindings.getBinding(store, 'play.rewind'), 'play.skipBackward');
});
