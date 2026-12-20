'use strict';

/**
 * Pure key-chord compiler. Turns command key tokens (for example
 * ['Ctrl', 'Shift', 'P']) into ordered Windows keyboard events. Keeping this
 * module free of FFI makes the exact chord order testable on any platform.
 *
 * Every non-modifier key gets an explicit key-down and key-up, and every
 * modifier is released in reverse order at the end of the same chord. There is
 * no separate "hold" state, so even a failed or repeated command cannot leave
 * Ctrl, Shift or Alt stuck down.
 */

const KEY_DEFINITIONS = Object.freeze({
    Ctrl: { vk: 0x11, extended: false, modifier: true },
    Shift: { vk: 0x10, extended: false, modifier: true },
    Alt: { vk: 0x12, extended: false, modifier: true },

    Space: { vk: 0x20, extended: false },
    Left: { vk: 0x25, extended: true },
    Up: { vk: 0x26, extended: true },
    Right: { vk: 0x27, extended: true },
    Down: { vk: 0x28, extended: true },
    PageUp: { vk: 0x21, extended: true },
    PageDown: { vk: 0x22, extended: true },
    End: { vk: 0x23, extended: true },
    Home: { vk: 0x24, extended: true },

    F1: { vk: 0x70, extended: false },
    F2: { vk: 0x71, extended: false },
    F3: { vk: 0x72, extended: false },
    F4: { vk: 0x73, extended: false },
    F5: { vk: 0x74, extended: false },
    F6: { vk: 0x75, extended: false },
    F7: { vk: 0x76, extended: false },
    F8: { vk: 0x77, extended: false },
    F9: { vk: 0x78, extended: false },
    F10: { vk: 0x79, extended: false },
    F11: { vk: 0x7A, extended: false },
    F12: { vk: 0x7B, extended: false },

    A: { vk: 0x41, extended: false },
    B: { vk: 0x42, extended: false },
    C: { vk: 0x43, extended: false },
    D: { vk: 0x44, extended: false },
    E: { vk: 0x45, extended: false },
    F: { vk: 0x46, extended: false },
    G: { vk: 0x47, extended: false },
    H: { vk: 0x48, extended: false },
    I: { vk: 0x49, extended: false },
    J: { vk: 0x4A, extended: false },
    K: { vk: 0x4B, extended: false },
    L: { vk: 0x4C, extended: false },
    M: { vk: 0x4D, extended: false },
    N: { vk: 0x4E, extended: false },
    O: { vk: 0x4F, extended: false },
    P: { vk: 0x50, extended: false },
    Q: { vk: 0x51, extended: false },
    R: { vk: 0x52, extended: false },
    S: { vk: 0x53, extended: false },
    T: { vk: 0x54, extended: false },
    U: { vk: 0x55, extended: false },
    V: { vk: 0x56, extended: false },
    W: { vk: 0x57, extended: false },
    X: { vk: 0x58, extended: false },
    Y: { vk: 0x59, extended: false },
    Z: { vk: 0x5A, extended: false },

    // Digits (available for future custom bindings through the central map)
    '0': { vk: 0x30, extended: false },
    '1': { vk: 0x31, extended: false },
    '2': { vk: 0x32, extended: false },
    '3': { vk: 0x33, extended: false },
    '4': { vk: 0x34, extended: false },
    '5': { vk: 0x35, extended: false },
    '6': { vk: 0x36, extended: false },
    '7': { vk: 0x37, extended: false },
    '8': { vk: 0x38, extended: false },
    '9': { vk: 0x39, extended: false }
});

function resolveToken(token) {
    if (typeof token !== 'string' || !Object.prototype.hasOwnProperty.call(KEY_DEFINITIONS, token)) {
        throw new Error('Unknown key token in command definition: ' + JSON.stringify(token));
    }
    return KEY_DEFINITIONS[token];
}

/**
 * Build the full ordered event list for a chord.
 * @param {string[]} tokens
 * @returns {{vk:number, extended:boolean, up:boolean}[]}
 */
function buildKeyEvents(tokens) {
    if (!Array.isArray(tokens) || tokens.length === 0) {
        throw new Error('A command must contain at least one key token.');
    }

    const events = [];
    const modifiersDown = [];
    const baseKeys = [];

    tokens.forEach(function (token) {
        const def = resolveToken(token);
        if (def.modifier) {
            if (modifiersDown.indexOf(token) === -1) {
                modifiersDown.push(token);
                events.push({ vk: def.vk, extended: false, up: false });
            }
        } else {
            baseKeys.push(token);
            events.push({ vk: def.vk, extended: def.extended, up: false });
            events.push({ vk: def.vk, extended: def.extended, up: true });
        }
    });

    if (baseKeys.length === 0) {
        throw new Error('A command must contain at least one non-modifier key.');
    }

    for (let i = modifiersDown.length - 1; i >= 0; i--) {
        const def = resolveToken(modifiersDown[i]);
        events.push({ vk: def.vk, extended: false, up: true });
    }

    return events;
}

/**
 * Build key-up events for every token in a chord. Used only as a fail-safe if
 * SendInput reports a partial injection, so no modifier can remain stuck.
 * @param {string[]} tokens
 */
function buildReleaseEvents(tokens) {
    const events = [];
    const seen = Object.create(null);
    const modifierTokens = [];
    const otherTokens = [];

    (Array.isArray(tokens) ? tokens : []).forEach(function (token) {
        if (seen[token]) return;
        seen[token] = true;
        const def = resolveToken(token);
        if (def.modifier) modifierTokens.push(token);
        else otherTokens.push(token);
    });

    // Release held keys first, then modifiers in reverse order.
    for (let i = otherTokens.length - 1; i >= 0; i--) {
        const def = resolveToken(otherTokens[i]);
        events.push({ vk: def.vk, extended: def.extended, up: true });
    }
    for (let i = modifierTokens.length - 1; i >= 0; i--) {
        const def = resolveToken(modifierTokens[i]);
        events.push({ vk: def.vk, extended: false, up: true });
    }
    return events;
}

function releaseAllEvents() {
    return [
        { vk: KEY_DEFINITIONS.Shift.vk, extended: false, up: true },
        { vk: KEY_DEFINITIONS.Alt.vk, extended: false, up: true },
        { vk: KEY_DEFINITIONS.Ctrl.vk, extended: false, up: true }
    ];
}

module.exports = {
    KEY_DEFINITIONS: KEY_DEFINITIONS,
    buildKeyEvents: buildKeyEvents,
    buildReleaseEvents: buildReleaseEvents,
    releaseAllEvents: releaseAllEvents
};
