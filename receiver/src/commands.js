'use strict';

/**
 * Central command map for the Media Remote receiver.
 *
 * This is the ONLY place that defines which keyboard shortcut a remote command
 * produces. The HTTP API, WebSocket handler and Android UI all refer to these
 * command IDs. The Android UI receives `shortcut` strings from this map when it
 * connects, so changing a binding here also updates the hints on the phone.
 *
 * `keys` are data tokens resolved by src/keycodes.js into Windows virtual keys;
 * they are never accepted from a client. Clients may only send a command ID
 * that exists in this object.
 */

function freezeCommand(id, label, shortcut, keys) {
    return Object.freeze({
        id: id,
        label: label,
        shortcut: shortcut,
        keys: Object.freeze(keys.slice())
    });
}

const COMMANDS = Object.freeze({
    // Navigation context (Emby pages and libraries)
    'nav.back': freezeCommand('nav.back', 'Back', 'Alt+Left', ['Alt', 'Left']),
    'nav.backAlt': freezeCommand('nav.backAlt', 'Back (alternate)', 'Alt+B', ['Alt', 'B']),
    'nav.forward': freezeCommand('nav.forward', 'Forward', 'Alt+Right', ['Alt', 'Right']),
    'nav.home': freezeCommand('nav.home', 'Home', 'Home', ['Home']),
    'nav.liveTv': freezeCommand('nav.liveTv', 'Live TV', 'Ctrl+T', ['Ctrl', 'T']),
    'nav.tvGuide': freezeCommand('nav.tvGuide', 'TV Guide', 'Ctrl+G', ['Ctrl', 'G']),
    'nav.recordings': freezeCommand('nav.recordings', 'Recordings', 'Ctrl+O', ['Ctrl', 'O']),
    'nav.scrollUp': freezeCommand('nav.scrollUp', 'Scroll up', 'PageUp', ['PageUp']),
    'nav.scrollDown': freezeCommand('nav.scrollDown', 'Scroll down', 'PageDown', ['PageDown']),
    'nav.end': freezeCommand('nav.end', 'End of list', 'End', ['End']),

    // Video playback context
    'play.toggle': freezeCommand('play.toggle', 'Play / Pause', 'Space', ['Space']),
    'play.toggleAlt': freezeCommand('play.toggleAlt', 'Play / Pause (alternate)', 'Ctrl+P', ['Ctrl', 'P']),
    'play.selected': freezeCommand('play.selected', 'Play selected', 'Ctrl+Shift+P', ['Ctrl', 'Shift', 'P']),
    'play.stop': freezeCommand('play.stop', 'Stop', 'Ctrl+Shift+S', ['Ctrl', 'Shift', 'S']),
    'play.audio': freezeCommand('play.audio', 'Audio track', 'Ctrl+Shift+A', ['Ctrl', 'Shift', 'A']),
    'play.subtitle': freezeCommand('play.subtitle', 'Subtitle track', 'Ctrl+U', ['Ctrl', 'U']),
    'play.skipForward': freezeCommand('play.skipForward', 'Skip forward', 'Ctrl+Shift+F', ['Ctrl', 'Shift', 'F']),
    'play.next': freezeCommand('play.next', 'Next chapter / track', 'Ctrl+F', ['Ctrl', 'F']),
    'play.skipBackward': freezeCommand('play.skipBackward', 'Skip backward', 'Ctrl+Shift+B', ['Ctrl', 'Shift', 'B']),
    'play.previous': freezeCommand('play.previous', 'Previous chapter / track', 'Ctrl+B', ['Ctrl', 'B']),
    'play.rewind': freezeCommand('play.rewind', 'Rewind', 'Shift+Left', ['Shift', 'Left']),
    'play.fastForward': freezeCommand('play.fastForward', 'Fast-forward', 'Shift+Right', ['Shift', 'Right']),
    'play.rewindArrow': freezeCommand('play.rewindArrow', 'Rewind (arrow)', 'Left', ['Left']),
    'play.fastForwardArrow': freezeCommand('play.fastForwardArrow', 'Fast-forward (arrow)', 'Right', ['Right']),
    'play.fullscreen': freezeCommand('play.fullscreen', 'Fullscreen', 'F', ['F']),
    'chapter.next': freezeCommand('chapter.next', 'Next video chapter', 'PageUp', ['PageUp']),
    'chapter.previous': freezeCommand('chapter.previous', 'Previous video chapter', 'PageDown', ['PageDown']),

    // Windows volume context
    'volume.mute': freezeCommand('volume.mute', 'Mute', 'F8', ['F8']),
    'volume.muteAlt': freezeCommand('volume.muteAlt', 'Mute (alternate)', 'M', ['M']),
    'volume.down': freezeCommand('volume.down', 'Volume down', 'F9', ['F9']),
    'volume.up': freezeCommand('volume.up', 'Volume up', 'F10', ['F10'])
});

function getCommand(id) {
    if (typeof id !== 'string') return null;
    return Object.prototype.hasOwnProperty.call(COMMANDS, id) ? COMMANDS[id] : null;
}

function listCommandsForClient() {
    const result = {};
    Object.keys(COMMANDS).forEach(function (id) {
        const command = COMMANDS[id];
        result[id] = {
            label: command.label,
            shortcut: command.shortcut
        };
    });
    return result;
}

module.exports = {
    COMMANDS: COMMANDS,
    getCommand: getCommand,
    listCommandsForClient: listCommandsForClient
};
