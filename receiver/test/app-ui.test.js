'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const HTML = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/www/index.html'), 'utf8');
const KEYBINDINGS_SOURCE = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/www/keybindings.js'), 'utf8');
const APP_SOURCE = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/www/app.js'), 'utf8');

const EMBY_BINDINGS = {
    'nav.back': 'nav.back',
    'nav.forward': 'nav.forward',
    'nav.home': 'nav.home',
    'nav.liveTv': 'nav.liveTv',
    'nav.tvGuide': 'nav.tvGuide',
    'nav.recordings': 'nav.recordings',
    'play.toggle': 'play.toggle',
    'play.selected': 'play.selected',
    'play.stop': 'play.stop',
    'play.rewind': 'play.skipBackward',
    'play.fastForward': 'play.skipForward',
    'play.rewindArrow': 'play.rewindArrow',
    'play.fastForwardArrow': 'play.fastForwardArrow',
    'play.previous': 'play.previous',
    'play.next': 'play.next',
    'play.fullscreen': 'play.fullscreen',
    'play.audio': 'play.audio',
    'play.subtitle': 'play.subtitle',
    'volume.mute': 'volume.mute',
    'volume.down': 'volume.down',
    'volume.up': 'volume.up'
};

class FakeClassList {
    constructor() {
        this.values = new Set();
    }
    add(name) { this.values.add(name); }
    remove(name) { this.values.delete(name); }
    contains(name) { return this.values.has(name); }
}

class FakeElement {
    constructor(tagName, attributes) {
        this.tagName = String(tagName || 'div').toUpperCase();
        this.attributes = {};
        this.children = [];
        this.parentNode = null;
        this.hidden = false;
        this.value = '';
        this.textContent = '';
        this.classList = new FakeClassList();
        this.listeners = {};
        this._pulseTimer = null;
        Object.keys(attributes || {}).forEach((name) => this.attributes[name] = attributes[name]);
    }
    get firstChild() {
        return this.children.length > 0 ? this.children[0] : null;
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }
    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
    }
    removeAttribute(name) {
        delete this.attributes[name];
    }
    appendChild(child) {
        if (child.parentNode) {
            const index = child.parentNode.children.indexOf(child);
            if (index !== -1) child.parentNode.children.splice(index, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index === -1) return child;
        this.children.splice(index, 1);
        child.parentNode = null;
        return child;
    }
    addEventListener(type, listener) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(listener);
    }
    dispatchEvent(event) {
        event = event || {};
        if (!event.target) event.target = this;
        if (typeof event.preventDefault !== 'function') event.preventDefault = function () {};
        const listeners = (this.listeners[event.type] || []).slice();
        for (const listener of listeners) listener(event);
    }
    focus() {}
}

class FakeDocument {
    constructor() {
        this.byId = {};
        this.elements = [];
        this.body = new FakeElement('body');
        this.listeners = {};
        this.readyState = 'complete';
        this.visibilityState = 'visible';
    }
    register(element) {
        if (element.getAttribute('id')) {
            this.byId[element.getAttribute('id')] = element;
        }
        this.elements.push(element);
        return element;
    }
    createElement(tagName) {
        return new FakeElement(tagName);
    }
    getElementById(id) {
        return Object.prototype.hasOwnProperty.call(this.byId, id) ? this.byId[id] : null;
    }
    querySelectorAll(selector) {
        const match = selector.match(/^\[([a-zA-Z0-9_-]+)\]$/);
        if (!match) return [];
        return this.elements.filter((element) => element.getAttribute(match[1]) !== null);
    }
    addEventListener(type, listener) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(listener);
    }
    dispatchEvent(event) {
        const listeners = (this.listeners[event.type] || []).slice();
        for (const listener of listeners) listener(event);
    }
}

function buildDocumentFromHtml() {
    const doc = new FakeDocument();
    const tagPattern = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
    let match;
    while ((match = tagPattern.exec(HTML)) !== null) {
        const tagName = match[1];
        const attributeText = match[2];
        const attrs = {};
        const attrPattern = /([a-zA-Z0-9:-]+)="([^"]*)"/g;
        let attrMatch;
        while ((attrMatch = attrPattern.exec(attributeText)) !== null) {
            attrs[attrMatch[1]] = attrMatch[2];
        }
        const relevant = attrs.id || attrs['data-command'] || attrs['data-hint'];
        if (!relevant) continue;
        const element = new FakeElement(tagName, attrs);
        if (/\bhidden\b/.test(attributeText)) element.hidden = true;
        doc.register(element);
    }
    return doc;
}

function createStorage(backing) {
    const data = backing || new Map();
    return {
        getItem(key) { return data.has(key) ? data.get(key) : null; },
        setItem(key, value) { data.set(key, String(value)); },
        removeItem(key) { data.delete(key); },
        _data: data
    };
}

function loadApp(storageBacking) {
    const doc = buildDocumentFromHtml();
    const storage = createStorage(storageBacking);
    const websockets = [];
    const timers = [];
    const windowListeners = {};

    function FakeWebSocket(url) {
        this.url = url;
        this.readyState = 0;
        this.sent = [];
        this.onopen = null;
        this.onmessage = null;
        this.onerror = null;
        this.onclose = null;
        websockets.push(this);
    }
    FakeWebSocket.prototype.send = function (data) {
        this.sent.push(JSON.parse(String(data)));
    };
    FakeWebSocket.prototype.close = function () {
        this.readyState = 3;
    };

    const context = {
        console: console,
        document: doc,
        navigator: { vibrate: function () {} },
        localStorage: storage,
        WebSocket: FakeWebSocket,
        setTimeout: function (fn, delay) {
            timers.push({ fn: fn, delay: delay });
            return timers.length;
        },
        clearTimeout: function () {},
        setInterval: function () { return 1; },
        clearInterval: function () {},
        addEventListener: function (type, listener) {
            if (!windowListeners[type]) windowListeners[type] = [];
            windowListeners[type].push(listener);
        },
        removeEventListener: function () {}
    };
    context.window = context;
    context.globalThis = context;
    context.self = context;

    vm.createContext(context);
    vm.runInContext(KEYBINDINGS_SOURCE, context, { filename: 'keybindings.js' });
    vm.runInContext(APP_SOURCE, context, { filename: 'app.js' });

    function findElement(selectorAttr, value) {
        return doc.querySelectorAll('[' + selectorAttr + ']').find((element) =>
            element.getAttribute(selectorAttr) === value
        ) || null;
    }

    function openPresetSheet() {
        doc.getElementById('presetBtn').dispatchEvent({ type: 'click' });
    }

    function presetSelect() {
        return doc.getElementById('presetSelect');
    }

    function selectPreset(presetId) {
        const select = presetSelect();
        select.value = presetId;
        select.dispatchEvent({ type: 'change', target: select });
    }

    function bindingSelect(actionId) {
        const rows = doc.getElementById('presetBindings').children;
        for (const row of rows) {
            const select = row.children.find((child) => child.tagName === 'SELECT');
            if (select && select.getAttribute('data-action') === actionId) return select;
        }
        return null;
    }

    function editBinding(actionId, commandId) {
        const select = bindingSelect(actionId);
        assert.ok(select, `binding select for ${actionId}`);
        select.value = commandId;
        select.dispatchEvent({ type: 'change', target: select });
    }

    function hint(actionId) {
        return findElement('data-hint', actionId);
    }

    function commandButton(actionId) {
        return findElement('data-command', actionId);
    }

    function connectReceiver() {
        context.window.__remoteOnDiscovery(JSON.stringify([
            { host: '127.0.0.1', port: 8765, pin: '1234', dryRun: false }
        ]));
        const ws = websockets[websockets.length - 1];
        assert.ok(ws, 'WebSocket created');
        ws.readyState = 1;
        ws.onopen();
        const catalog = {};
        const meta = context.MediaRemoteKeybindings.COMMAND_META;
        Object.keys(meta).forEach((id) => {
            catalog[id] = { label: meta[id].label, shortcut: meta[id].shortcut };
        });
        ws.onmessage({
            data: JSON.stringify({
                type: 'ready',
                version: '1.2.0',
                dryRun: false,
                target: { detected: true, title: 'Emby', process: 'chrome.exe' },
                commands: catalog
            })
        });
        return ws;
    }

    function click(actionId) {
        const button = commandButton(actionId);
        assert.ok(button, `button for ${actionId}`);
        button.dispatchEvent({ type: 'click', target: button });
    }

    function hold(actionId) {
        const button = commandButton(actionId);
        assert.ok(button, `button for ${actionId}`);
        button.dispatchEvent({ type: 'pointerdown', pointerType: 'touch', button: 0 });
        button.dispatchEvent({ type: 'pointerup', pointerType: 'touch', button: 0 });
    }

    return {
        context: context,
        doc: doc,
        storage: storage,
        websockets: websockets,
        openPresetSheet: openPresetSheet,
        presetSelect: presetSelect,
        selectPreset: selectPreset,
        bindingSelect: bindingSelect,
        editBinding: editBinding,
        hint: hint,
        commandButton: commandButton,
        connectReceiver: connectReceiver,
        click: click,
        hold: hold
    };
}

test('preset selector lists Emby Media Server and selecting it populates every action', () => {
    const app = loadApp();
    app.openPresetSheet();

    const options = app.presetSelect().children.map((option) => ({
        value: option.value,
        text: option.textContent
    }));
    assert.deepEqual(options, [
        { value: 'default', text: 'Default Remote' },
        { value: 'emby', text: 'Emby Media Server' }
    ]);

    app.selectPreset('emby');
    assert.equal(app.presetSelect().value, 'emby');
    assert.equal(app.doc.getElementById('presetExtras').hidden, false);

    const actions = app.context.MediaRemoteKeybindings.ACTIONS;
    assert.equal(app.doc.getElementById('presetBindings').children.length, actions.length);
    for (const action of actions) {
        const select = app.bindingSelect(action.id);
        assert.ok(select, `binding select for ${action.id}`);
        const expected = Object.prototype.hasOwnProperty.call(EMBY_BINDINGS, action.id)
            ? EMBY_BINDINGS[action.id]
            : action.defaultCommand;
        assert.equal(select.value, expected, `Emby binding for ${action.id}`);
    }

    assert.equal(app.hint('play.rewind').textContent, 'Ctrl+Shift+B');
    assert.equal(app.hint('play.fastForward').textContent, 'Ctrl+Shift+F');
    assert.equal(app.hint('play.rewindArrow').textContent, 'Left');
    assert.equal(app.hint('play.fastForwardArrow').textContent, 'Right');
    assert.equal(app.hint('nav.liveTv').textContent, 'Ctrl+T');
    assert.equal(app.hint('nav.tvGuide').textContent, 'Ctrl+G');
    assert.equal(app.hint('nav.recordings').textContent, 'Ctrl+O');
});

test('individual shortcut edits persist after reload and switching presets keeps both configurations', () => {
    const backing = new Map();
    let app = loadApp(backing);
    app.openPresetSheet();
    app.selectPreset('emby');

    // Customize one Emby binding and one default binding.
    app.editBinding('play.toggle', 'play.toggleAlt');
    assert.equal(app.hint('play.toggle').textContent, 'Ctrl+P');
    assert.equal(app.doc.getElementById('playNote').textContent, 'Ctrl+P to play / pause');

    app.selectPreset('default');
    assert.equal(app.doc.getElementById('presetExtras').hidden, true);
    app.editBinding('nav.back', 'nav.backAlt');
    assert.equal(app.hint('nav.back').textContent, 'Alt+B');

    // Simulated app restart: same localStorage, new DOM/sandbox.
    app = loadApp(backing);
    app.openPresetSheet();
    assert.equal(app.presetSelect().value, 'default');
    assert.equal(app.bindingSelect('nav.back').value, 'nav.backAlt');
    assert.equal(app.hint('nav.back').textContent, 'Alt+B');

    app.selectPreset('emby');
    assert.equal(app.bindingSelect('play.toggle').value, 'play.toggleAlt');
    assert.equal(app.bindingSelect('play.rewind').value, 'play.skipBackward');
    assert.equal(app.bindingSelect('nav.back').value, 'nav.back');

    // Switching back to default must not lose either saved configuration.
    app.selectPreset('default');
    assert.equal(app.bindingSelect('nav.back').value, 'nav.backAlt');
    assert.equal(app.bindingSelect('play.toggle').value, 'play.toggle');

    app.selectPreset('emby');
    assert.equal(app.bindingSelect('play.toggle').value, 'play.toggleAlt');
    assert.equal(app.bindingSelect('nav.back').value, 'nav.back');
});

test('Emby preset sends the mapped whitelisted command to the connected receiver', () => {
    const app = loadApp();
    app.openPresetSheet();
    app.selectPreset('emby');
    const ws = app.connectReceiver();

    app.click('nav.back');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'nav.back');

    app.click('nav.liveTv');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'nav.liveTv');

    app.click('nav.tvGuide');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'nav.tvGuide');

    app.click('nav.recordings');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'nav.recordings');

    app.click('play.selected');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'play.selected');

    app.hold('play.rewind');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'play.skipBackward');

    app.hold('play.fastForward');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'play.skipForward');

    app.hold('play.rewindArrow');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'play.rewindArrow');

    app.hold('play.fastForwardArrow');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'play.fastForwardArrow');

    // Editing an action immediately changes what that button sends.
    app.openPresetSheet();
    app.editBinding('play.toggle', 'play.toggleAlt');
    app.click('play.toggle');
    assert.equal(ws.sent[ws.sent.length - 1].command, 'play.toggleAlt');
});
