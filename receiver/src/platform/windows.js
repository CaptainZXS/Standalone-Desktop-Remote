'use strict';

/**
 * Real Windows key injection into the currently active (foreground) window.
 *
 * Uses Koffi (FFI) to call user32.dll and kernel32.dll directly:
 *   - Injects a complete key chord with SendInput, including explicit key-up
 *     events for every modifier, and retries releases on a partial failure.
 *   - Sends keys to whichever application/browser/media player currently has
 *     focus. There is NO Emby window search, no title/process matching, and no
 *     forced focus or window activation of any kind.
 *
 * getTargetStatus() only reports the current foreground window for the
 * existing status display in the Android app. It is informational and never
 * gates or redirects key injection.
 *
 * No client can supply virtual-key codes or text: callers pass a command from
 * commands.js and only its frozen key tokens reach this module.
 */

const koffi = require('koffi');
const { buildKeyEvents, buildReleaseEvents, releaseAllEvents } = require('../keycodes');

const INPUT_KEYBOARD = 1;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

const TITLE_BUFFER_CHARS = 1024;
const PATH_BUFFER_CHARS = 2048;

function loadApi() {
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');

    // Layouts match Win32 INPUT / KEYBDINPUT on both x64 and ARM64 Windows.
    // KEYBDINPUT = 24 bytes on 64-bit, union with MOUSEINPUT = 32 bytes,
    // INPUT = 40 bytes (type at offset 0, union at offset 8).
    const KEYBDINPUT = koffi.struct('MEDIA_REMOTE_KEYBDINPUT', {
        wVk: 'uint16_t',
        wScan: 'uint16_t',
        dwFlags: 'uint32_t',
        time: 'uint32_t',
        dwExtraInfo: 'uintptr_t'
    });

    const MOUSEINPUT = koffi.struct('MEDIA_REMOTE_MOUSEINPUT', {
        dx: 'int32_t',
        dy: 'int32_t',
        mouseData: 'uint32_t',
        dwFlags: 'uint32_t',
        time: 'uint32_t',
        dwExtraInfo: 'uintptr_t'
    });

    const INPUT_UNION = koffi.union('MEDIA_REMOTE_INPUTUNION', {
        ki: KEYBDINPUT,
        mi: MOUSEINPUT
    });

    const INPUT = koffi.struct('MEDIA_REMOTE_INPUT', {
        type: 'uint32_t',
        u: INPUT_UNION
    });

    return {
        INPUT: INPUT,
        inputSize: koffi.sizeof(INPUT),

        SendInput: user32.func('uint32_t __stdcall SendInput(uint32_t cInputs, MEDIA_REMOTE_INPUT *pInputs, int cbSize)'),

        // Read-only status helpers for the foreground window. These are never
        // used to choose or focus a target; SendInput always goes to whatever
        // window Windows currently considers active.
        GetForegroundWindow: user32.func('void *__stdcall GetForegroundWindow(void)'),
        GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(void *hWnd)'),
        GetWindowTextW: user32.func('int __stdcall GetWindowTextW(void *hWnd, char16_t *lpString, int nMaxCount)'),
        GetWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, uint32_t *lpdwProcessId)'),

        OpenProcess: kernel32.func('void *__stdcall OpenProcess(uint32_t dwDesiredAccess, int bInheritHandle, uint32_t dwProcessId)'),
        QueryFullProcessImageNameW: kernel32.func('int __stdcall QueryFullProcessImageNameW(void *hProcess, uint32_t dwFlags, char16_t *lpExeName, uint32_t *lpdwSize)'),
        CloseHandle: kernel32.func('int __stdcall CloseHandle(void *hObject)')
    };
}

function toInput(event) {
    const flags = (event.extended ? KEYEVENTF_EXTENDEDKEY : 0) |
        (event.up ? KEYEVENTF_KEYUP : 0);
    return {
        type: INPUT_KEYBOARD,
        u: {
            ki: {
                wVk: event.vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0
            }
        }
    };
}

function createWindowsPlatform(config) {
    if (process.platform !== 'win32') {
        throw new Error('createWindowsPlatform() can only run on Windows.');
    }

    const api = loadApi();
    const titleBuffer = koffi.alloc('char16_t', TITLE_BUFFER_CHARS);
    const imageBuffer = koffi.alloc('char16_t', PATH_BUFFER_CHARS);

    let shutdownCalled = false;

    function readWindowTitle(hwnd) {
        const length = api.GetWindowTextLengthW(hwnd);
        if (length <= 0) return '';
        const copied = api.GetWindowTextW(hwnd, titleBuffer, TITLE_BUFFER_CHARS);
        if (copied <= 0) return '';
        return koffi.decode.string16(titleBuffer);
    }

    function readProcessInfo(hwnd) {
        const pidOut = [0];
        api.GetWindowThreadProcessId(hwnd, pidOut);
        const pid = Number(pidOut[0]) || 0;
        if (!pid) return null;

        let processHandle = null;
        try {
            processHandle = api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if (!processHandle) return { pid: pid, name: '' };
            const size = [PATH_BUFFER_CHARS];
            const ok = api.QueryFullProcessImageNameW(processHandle, 0, imageBuffer, size);
            if (!ok) return { pid: pid, name: '' };
            const fullPath = koffi.decode.string16(imageBuffer);
            return {
                pid: pid,
                name: fullPath.replace(/^.*[\\/]/, '')
            };
        } finally {
            if (processHandle) {
                try { api.CloseHandle(processHandle); } catch (error) { /* ignore */ }
            }
        }
    }

    function describeForegroundWindow() {
        const hwnd = api.GetForegroundWindow();
        if (!hwnd) return null;

        const processInfo = readProcessInfo(hwnd);
        return {
            title: readWindowTitle(hwnd),
            process: processInfo ? processInfo.name : '',
            pid: processInfo ? processInfo.pid : 0
        };
    }

    function publicTargetStatus() {
        let foreground = null;
        try {
            foreground = describeForegroundWindow();
        } catch (error) {
            foreground = null;
        }

        if (!foreground) {
            return { detected: false, title: '', process: '', minimized: false, focused: false };
        }
        return {
            detected: true,
            title: foreground.title.slice(0, 300),
            process: foreground.process.slice(0, 200),
            minimized: false,
            focused: true
        };
    }

    function sendEvents(events) {
        if (!events || events.length === 0) return 0;
        const inputs = events.map(toInput);
        try {
            return api.SendInput(inputs.length, inputs, api.inputSize);
        } catch (error) {
            return 0;
        }
    }

    function forceRelease(tokens) {
        try {
            sendEvents(buildReleaseEvents(tokens));
        } catch (error) {
            // Best-effort fail-safe only.
        }
    }

    async function getTargetStatus() {
        return publicTargetStatus();
    }

    async function executeCommand(command) {
        // No window targeting and no focus gate: Windows SendInput delivers the
        // shortcut directly to whichever window currently has keyboard focus.
        let events;
        try {
            events = buildKeyEvents(command.keys);
        } catch (error) {
            return {
                ok: false,
                code: 'INVALID_COMMAND',
                message: 'The command definition is invalid.'
            };
        }

        let sent = 0;
        try {
            const inputs = events.map(toInput);
            sent = api.SendInput(inputs.length, inputs, api.inputSize);
        } catch (error) {
            forceRelease(command.keys);
            return {
                ok: false,
                code: 'INJECTION_FAILED',
                message: 'Windows SendInput failed: ' + (error && error.message ? error.message : 'unknown error')
            };
        }

        if (sent !== events.length) {
            // A partial SendInput could leave a modifier down. Release every
            // key in the chord explicitly before reporting the failure.
            forceRelease(command.keys);
            return {
                ok: false,
                code: 'INJECTION_FAILED',
                message: 'Windows accepted ' + sent + ' of ' + events.length +
                    ' key events. No keys were left held.'
            };
        }

        return { ok: true };
    }

    async function shutdown() {
        if (shutdownCalled) return;
        shutdownCalled = true;

        try {
            sendEvents(releaseAllEvents());
        } catch (error) {
            // Best-effort fail-safe.
        }
        try { koffi.free(titleBuffer); } catch (error) { /* ignore */ }
        try { koffi.free(imageBuffer); } catch (error) { /* ignore */ }
    }

    return {
        name: 'windows',
        dryRun: false,
        getTargetStatus: getTargetStatus,
        executeCommand: executeCommand,
        shutdown: shutdown
    };
}

module.exports = {
    createWindowsPlatform: createWindowsPlatform,
    // Exported for documentation/tests of the event mapping without loading user32.
    toInput: toInput,
    constants: {
        INPUT_KEYBOARD: INPUT_KEYBOARD,
        KEYEVENTF_EXTENDEDKEY: KEYEVENTF_EXTENDEDKEY,
        KEYEVENTF_KEYUP: KEYEVENTF_KEYUP
    }
};
