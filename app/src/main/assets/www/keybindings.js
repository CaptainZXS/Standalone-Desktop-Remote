/* Media Remote — built-in remote presets and per-preset keybind storage.
 *
 * This module is UI-side metadata only. The receiver remains the single source
 * of truth for which keyboard shortcuts exist and how they are injected. Each
 * action here maps to a whitelisted receiver command ID, and every user edit is
 * stored as an override on top of the selected built-in preset. Presets and
 * other presets' custom overrides are never replaced when switching.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.MediaRemoteKeybindings = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var STORAGE_KEY = 'mediaRemote.keybindings.v1';

    // Mirrors receiver/src/commands.js for labels and shortcut hints. When the
    // receiver connects, its command catalog refreshes these values.
    var COMMAND_META = {
        'nav.back': { label: 'Back', shortcut: 'Alt+Left' },
        'nav.backAlt': { label: 'Back (alternate)', shortcut: 'Alt+B' },
        'nav.forward': { label: 'Forward', shortcut: 'Alt+Right' },
        'nav.home': { label: 'Home', shortcut: 'Home' },
        'nav.liveTv': { label: 'Live TV', shortcut: 'Ctrl+T' },
        'nav.tvGuide': { label: 'TV Guide', shortcut: 'Ctrl+G' },
        'nav.recordings': { label: 'Recordings', shortcut: 'Ctrl+O' },
        'nav.scrollUp': { label: 'Scroll up', shortcut: 'PageUp' },
        'nav.scrollDown': { label: 'Scroll down', shortcut: 'PageDown' },
        'nav.end': { label: 'End of list', shortcut: 'End' },

        'play.toggle': { label: 'Play / Pause', shortcut: 'Space' },
        'play.toggleAlt': { label: 'Play / Pause (alternate)', shortcut: 'Ctrl+P' },
        'play.selected': { label: 'Play selected', shortcut: 'Ctrl+Shift+P' },
        'play.stop': { label: 'Stop', shortcut: 'Ctrl+Shift+S' },
        'play.audio': { label: 'Audio track', shortcut: 'Ctrl+Shift+A' },
        'play.subtitle': { label: 'Subtitle track', shortcut: 'Ctrl+U' },
        'play.skipForward': { label: 'Skip forward', shortcut: 'Ctrl+Shift+F' },
        'play.next': { label: 'Next chapter / track', shortcut: 'Ctrl+F' },
        'play.skipBackward': { label: 'Skip backward', shortcut: 'Ctrl+Shift+B' },
        'play.previous': { label: 'Previous chapter / track', shortcut: 'Ctrl+B' },
        'play.rewind': { label: 'Rewind', shortcut: 'Shift+Left' },
        'play.fastForward': { label: 'Fast-forward', shortcut: 'Shift+Right' },
        'play.rewindArrow': { label: 'Rewind (arrow)', shortcut: 'Left' },
        'play.fastForwardArrow': { label: 'Fast-forward (arrow)', shortcut: 'Right' },
        'play.fullscreen': { label: 'Fullscreen', shortcut: 'F' },
        'chapter.next': { label: 'Next video chapter', shortcut: 'PageUp' },
        'chapter.previous': { label: 'Previous video chapter', shortcut: 'PageDown' },

        'volume.mute': { label: 'Mute', shortcut: 'F8' },
        'volume.muteAlt': { label: 'Mute (alternate)', shortcut: 'M' },
        'volume.down': { label: 'Volume down', shortcut: 'F9' },
        'volume.up': { label: 'Volume up', shortcut: 'F10' }
    };

    // Actions shown in the Custom Keybind / Presets editor, in the same order
    // as the Emby Media Server preset table. Action IDs double as remote
    // button IDs; the binding value is the receiver command that gets sent.
    var ACTIONS = [
        { id: 'nav.back', label: 'Back', defaultCommand: 'nav.back' },
        { id: 'nav.forward', label: 'Forward', defaultCommand: 'nav.forward' },
        { id: 'nav.home', label: 'Home', defaultCommand: 'nav.home' },
        { id: 'nav.liveTv', label: 'Live TV', defaultCommand: 'nav.liveTv' },
        { id: 'nav.tvGuide', label: 'TV Guide', defaultCommand: 'nav.tvGuide' },
        { id: 'nav.recordings', label: 'Recordings', defaultCommand: 'nav.recordings' },
        { id: 'play.toggle', label: 'Play / Pause', defaultCommand: 'play.toggle' },
        { id: 'play.selected', label: 'Play', defaultCommand: 'play.selected' },
        { id: 'play.stop', label: 'Stop', defaultCommand: 'play.stop' },
        { id: 'play.rewind', label: 'Rewind', defaultCommand: 'play.rewind' },
        { id: 'play.fastForward', label: 'Fast Forward', defaultCommand: 'play.fastForward' },
        { id: 'play.rewindArrow', label: 'Seek Backward', defaultCommand: 'play.rewindArrow' },
        { id: 'play.fastForwardArrow', label: 'Seek Forward', defaultCommand: 'play.fastForwardArrow' },
        { id: 'play.previous', label: 'Previous', defaultCommand: 'play.previous' },
        { id: 'play.next', label: 'Next', defaultCommand: 'play.next' },
        { id: 'play.fullscreen', label: 'Fullscreen', defaultCommand: 'play.fullscreen' },
        { id: 'play.audio', label: 'Audio Tracks', defaultCommand: 'play.audio' },
        { id: 'play.subtitle', label: 'Subtitles', defaultCommand: 'play.subtitle' },
        { id: 'volume.mute', label: 'Mute', defaultCommand: 'volume.mute' },
        { id: 'volume.down', label: 'Volume Down', defaultCommand: 'volume.down' },
        { id: 'volume.up', label: 'Volume Up', defaultCommand: 'volume.up' },
        { id: 'nav.scrollUp', label: 'Scroll up', defaultCommand: 'nav.scrollUp' },
        { id: 'nav.scrollDown', label: 'Scroll down', defaultCommand: 'nav.scrollDown' },
        { id: 'nav.end', label: 'End', defaultCommand: 'nav.end' }
    ];

    var ACTION_BY_ID = {};
    ACTIONS.forEach(function (action) {
        ACTION_BY_ID[action.id] = action;
    });

    function buildDefaultBindings() {
        var bindings = {};
        ACTIONS.forEach(function (action) {
            bindings[action.id] = action.defaultCommand;
        });
        return bindings;
    }

    function buildEmbyBindings() {
        var bindings = buildDefaultBindings();
        // Emby Media Server keyboard shortcuts. The remaining actions keep
        // their normal receiver command (for example Home and Play / Pause).
        bindings['nav.back'] = 'nav.back';                 // Alt+Left
        bindings['nav.forward'] = 'nav.forward';           // Alt+Right
        bindings['nav.home'] = 'nav.home';                 // Home
        bindings['nav.liveTv'] = 'nav.liveTv';             // Ctrl+T
        bindings['nav.tvGuide'] = 'nav.tvGuide';           // Ctrl+G
        bindings['nav.recordings'] = 'nav.recordings';     // Ctrl+O
        bindings['play.toggle'] = 'play.toggle';           // Space
        bindings['play.selected'] = 'play.selected';       // Ctrl+Shift+P
        bindings['play.stop'] = 'play.stop';               // Ctrl+Shift+S
        bindings['play.rewind'] = 'play.skipBackward';     // Ctrl+Shift+B
        bindings['play.fastForward'] = 'play.skipForward'; // Ctrl+Shift+F
        bindings['play.rewindArrow'] = 'play.rewindArrow'; // Left
        bindings['play.fastForwardArrow'] = 'play.fastForwardArrow'; // Right
        bindings['play.previous'] = 'play.previous';       // Ctrl+B
        bindings['play.next'] = 'play.next';               // Ctrl+F
        bindings['play.fullscreen'] = 'play.fullscreen';   // F
        bindings['play.audio'] = 'play.audio';             // Ctrl+Shift+A
        bindings['play.subtitle'] = 'play.subtitle';       // Ctrl+U
        bindings['volume.mute'] = 'volume.mute';           // F8
        bindings['volume.down'] = 'volume.down';           // F9
        bindings['volume.up'] = 'volume.up';               // F10
        return bindings;
    }

    var PRESETS = {
        default: {
            id: 'default',
            name: 'Default Remote',
            description: 'Original Media Remote shortcuts.',
            bindings: buildDefaultBindings(),
            showExtras: false
        },
        emby: {
            id: 'emby',
            name: 'Emby Media Server',
            description: 'Emby keyboard shortcuts, sent to the currently active foreground app.',
            bindings: buildEmbyBindings(),
            showExtras: true
        }
    };

    var PRESET_ORDER = ['default', 'emby'];

    function isKnownCommand(commandId) {
        return typeof commandId === 'string' &&
            Object.prototype.hasOwnProperty.call(COMMAND_META, commandId);
    }

    function getAction(actionId) {
        if (typeof actionId !== 'string') return null;
        return Object.prototype.hasOwnProperty.call(ACTION_BY_ID, actionId) ? ACTION_BY_ID[actionId] : null;
    }

    function getPreset(presetId) {
        if (typeof presetId === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, presetId)) {
            return PRESETS[presetId];
        }
        return PRESETS.default;
    }

    function normalizeStore(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return { version: 1, activePreset: 'default', profiles: {} };
        }
        var store = raw;
        if (!store.profiles || typeof store.profiles !== 'object' || Array.isArray(store.profiles)) {
            store.profiles = {};
        }
        if (typeof store.activePreset !== 'string' ||
            !Object.prototype.hasOwnProperty.call(PRESETS, store.activePreset)) {
            store.activePreset = 'default';
        }
        if (typeof store.version !== 'number') store.version = 1;
        return store;
    }

    function loadStore(storage) {
        try {
            var raw = storage && typeof storage.getItem === 'function' ? storage.getItem(STORAGE_KEY) : null;
            if (!raw) return normalizeStore(null);
            return normalizeStore(JSON.parse(raw));
        } catch (error) {
            return normalizeStore(null);
        }
    }

    function saveStore(storage, store) {
        try {
            if (storage && typeof storage.setItem === 'function') {
                storage.setItem(STORAGE_KEY, JSON.stringify(normalizeStore(store)));
            }
        } catch (error) {
            // Storage can be unavailable in a locked-down WebView; the session still works.
        }
    }

    function getBinding(store, actionId) {
        var action = getAction(actionId);
        if (!action) return null;
        store = normalizeStore(store);
        var preset = getPreset(store.activePreset);
        var profile = store.profiles[preset.id];
        if (profile && typeof profile === 'object' && profile.bindings &&
            typeof profile.bindings === 'object' && !Array.isArray(profile.bindings)) {
            var override = profile.bindings[actionId];
            if (isKnownCommand(override)) return override;
        }
        var builtin = preset.bindings[actionId];
        if (isKnownCommand(builtin)) return builtin;
        return action.defaultCommand;
    }

    function getAllBindings(store) {
        var result = {};
        ACTIONS.forEach(function (action) {
            result[action.id] = getBinding(store, action.id);
        });
        return result;
    }

    function setBinding(store, actionId, commandId) {
        if (!getAction(actionId) || !isKnownCommand(commandId)) return false;
        store = normalizeStore(store);
        var preset = getPreset(store.activePreset);
        var builtin = preset.bindings[actionId];

        // Store only overrides. Returning to the built-in value removes just
        // that override; other profiles and unknown custom fields stay intact.
        if (commandId === builtin) {
            var existing = store.profiles[preset.id];
            if (existing && typeof existing === 'object' && existing.bindings &&
                typeof existing.bindings === 'object' && !Array.isArray(existing.bindings)) {
                delete existing.bindings[actionId];
            }
            return true;
        }

        if (!store.profiles[preset.id] || typeof store.profiles[preset.id] !== 'object' ||
            Array.isArray(store.profiles[preset.id])) {
            store.profiles[preset.id] = {};
        }
        var profile = store.profiles[preset.id];
        if (!profile.bindings || typeof profile.bindings !== 'object' || Array.isArray(profile.bindings)) {
            profile.bindings = {};
        }
        profile.bindings[actionId] = commandId;
        return true;
    }

    function selectPreset(store, presetId) {
        if (typeof presetId !== 'string' || !Object.prototype.hasOwnProperty.call(PRESETS, presetId)) {
            return false;
        }
        store = normalizeStore(store);
        store.activePreset = presetId;
        return true;
    }

    function resetPreset(store, presetId) {
        store = normalizeStore(store);
        var id = typeof presetId === 'string' ? presetId : store.activePreset;
        if (!Object.prototype.hasOwnProperty.call(PRESETS, id)) return false;
        var profile = store.profiles[id];
        if (profile && typeof profile === 'object' && !Array.isArray(profile)) {
            // Remove only this preset's binding overrides; keep unrelated
            // custom fields and every other preset's profile.
            delete profile.bindings;
            if (Object.keys(profile).length === 0) delete store.profiles[id];
        }
        return true;
    }

    function mergeReceiverCommands(receiverCommands) {
        if (!receiverCommands || typeof receiverCommands !== 'object' || Array.isArray(receiverCommands)) {
            return;
        }
        Object.keys(receiverCommands).forEach(function (id) {
            if (id === '__proto__' || id === 'constructor' || id === 'prototype') return;
            var info = receiverCommands[id];
            if (!info || typeof info !== 'object') return;
            if (!isKnownCommand(id)) {
                COMMAND_META[id] = { label: id, shortcut: '' };
            }
            if (typeof info.label === 'string' && info.label) COMMAND_META[id].label = info.label;
            if (typeof info.shortcut === 'string') COMMAND_META[id].shortcut = info.shortcut;
        });
    }

    return {
        STORAGE_KEY: STORAGE_KEY,
        COMMAND_META: COMMAND_META,
        ACTIONS: ACTIONS,
        PRESETS: PRESETS,
        PRESET_ORDER: PRESET_ORDER,
        getAction: getAction,
        getPreset: getPreset,
        normalizeStore: normalizeStore,
        loadStore: loadStore,
        saveStore: saveStore,
        getBinding: getBinding,
        getAllBindings: getAllBindings,
        setBinding: setBinding,
        selectPreset: selectPreset,
        resetPreset: resetPreset,
        mergeReceiverCommands: mergeReceiverCommands,
        isKnownCommand: isKnownCommand
    };
});
