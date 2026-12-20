'use strict';

/**
 * Real Windows key injection + target-window management.
 *
 * Uses Koffi (FFI) to call user32.dll and kernel32.dll directly:
 *   - Enumerates top-level windows with GetTopWindow/GetWindow.
 *   - Finds a visible window whose title matches config.targetWindowTitle and
 *     whose executable matches config.targetProcess.
 *   - Restores/focuses it and VERIFIES GetForegroundWindow() is the target
 *     before injecting anything. If focus cannot be verified, no keys are sent.
 *   - Injects a complete key chord with SendInput, including explicit key-up
 *     events for every modifier, and retries releases on a partial failure.
 *
 * No client can supply virtual-key codes or text: callers pass a command from
 * commands.js and only its frozen key tokens reach this module.
 */

const koffi = require('koffi');
const { buildKeyEvents, buildReleaseEvents, releaseAllEvents } = require('../keycodes');

const INPUT_KEYBOARD = 1;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;

const SW_SHOW = 5;
const SW_RESTORE = 9;
const GW_HWNDNEXT = 2;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

const TITLE_BUFFER_CHARS = 1024;
const PATH_BUFFER_CHARS = 2048;
const MAX_WINDOWS_SCANNED = 4096;

function delay(ms) {
    return new Promise(function (resolve) {
        setTimeout(resolve, ms);
    });
}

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

    // Optional fallback API; keep startup working even if an unusual Windows
    // build does not export it (the primary AttachThreadInput path still runs).
    let SwitchToThisWindow = null;
    try {
        SwitchToThisWindow = user32.func('void __stdcall SwitchToThisWindow(void *hWnd, int fAltTab)');
    } catch (error) {
        SwitchToThisWindow = null;
    }

    return {
        INPUT: INPUT,
        inputSize: koffi.sizeof(INPUT),

        SendInput: user32.func('uint32_t __stdcall SendInput(uint32_t cInputs, MEDIA_REMOTE_INPUT *pInputs, int cbSize)'),

        GetTopWindow: user32.func('void *__stdcall GetTopWindow(void *hWnd)'),
        GetWindow: user32.func('void *__stdcall GetWindow(void *hWnd, uint32_t uCmd)'),
        IsWindowVisible: user32.func('int __stdcall IsWindowVisible(void *hWnd)'),
        IsIconic: user32.func('int __stdcall IsIconic(void *hWnd)'),
        GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(void *hWnd)'),
        GetWindowTextW: user32.func('int __stdcall GetWindowTextW(void *hWnd, char16_t *lpString, int nMaxCount)'),
        GetWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, uint32_t *lpdwProcessId)'),

        GetForegroundWindow: user32.func('void *__stdcall GetForegroundWindow(void)'),
        ShowWindow: user32.func('int __stdcall ShowWindow(void *hWnd, int nCmdShow)'),
        ShowWindowAsync: user32.func('int __stdcall ShowWindowAsync(void *hWnd, int nCmdShow)'),
        SetForegroundWindow: user32.func('int __stdcall SetForegroundWindow(void *hWnd)'),
        BringWindowToTop: user32.func('int __stdcall BringWindowToTop(void *hWnd)'),
        SetFocus: user32.func('void *__stdcall SetFocus(void *hWnd)'),
        AttachThreadInput: user32.func('int __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, int fAttach)'),
        SwitchToThisWindow: SwitchToThisWindow,

        OpenProcess: kernel32.func('void *__stdcall OpenProcess(uint32_t dwDesiredAccess, int bInheritHandle, uint32_t dwProcessId)'),
        QueryFullProcessImageNameW: kernel32.func('int __stdcall QueryFullProcessImageNameW(void *hProcess, uint32_t dwFlags, char16_t *lpExeName, uint32_t *lpdwSize)'),
        CloseHandle: kernel32.func('int __stdcall CloseHandle(void *hObject)'),
        GetCurrentThreadId: kernel32.func('uint32_t __stdcall GetCurrentThreadId(void)')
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
    const titleRegex = new RegExp(config.targetWindowTitle, 'i');
    const processRegex = config.targetProcess ? new RegExp(config.targetProcess, 'i') : null;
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

    function findTargetWindow() {
        const foreground = api.GetForegroundWindow();
        let current = api.GetTopWindow(null);
        let fallback = null;
        let scanned = 0;

        while (current && scanned < MAX_WINDOWS_SCANNED) {
            scanned += 1;

            if (api.IsWindowVisible(current)) {
                const title = readWindowTitle(current);
                if (title && titleRegex.test(title)) {
                    const processInfo = readProcessInfo(current);
                    const processMatches = !processRegex ||
                        (processInfo && processInfo.name && processRegex.test(processInfo.name));

                    if (processMatches) {
                        const candidate = {
                            hwnd: current,
                            title: title,
                            process: processInfo ? processInfo.name : '',
                            pid: processInfo ? processInfo.pid : 0,
                            minimized: api.IsIconic(current) !== 0,
                            focused: current === foreground
                        };
                        if (candidate.focused) return candidate;
                        if (!fallback) fallback = candidate;
                    }
                }
            }

            current = api.GetWindow(current, GW_HWNDNEXT);
        }

        return fallback;
    }

    function publicTargetStatus(target) {
        if (!target) {
            return { detected: false, title: '', process: '', minimized: false, focused: false };
        }
        return {
            detected: true,
            title: target.title,
            process: target.process,
            minimized: target.minimized,
            focused: target.focused
        };
    }

    function attachAndFocus(hwnd) {
        const foreground = api.GetForegroundWindow();
        const currentThread = api.GetCurrentThreadId();
        let fgThread = 0;
        let targetThread = 0;
        let attachedFg = false;
        let attachedTarget = false;

        try {
            if (foreground) {
                const pid = [0];
                fgThread = Number(api.GetWindowThreadProcessId(foreground, pid)) || 0;
            }
            const targetPid = [0];
            targetThread = Number(api.GetWindowThreadProcessId(hwnd, targetPid)) || 0;

            if (fgThread && fgThread !== currentThread) {
                attachedFg = api.AttachThreadInput(currentThread, fgThread, 1) !== 0;
            }
            if (targetThread && targetThread !== currentThread) {
                attachedTarget = api.AttachThreadInput(currentThread, targetThread, 1) !== 0;
            }

            api.BringWindowToTop(hwnd);
            api.SetForegroundWindow(hwnd);
            api.SetFocus(hwnd);
        } finally {
            if (attachedTarget) {
                try { api.AttachThreadInput(currentThread, targetThread, 0); } catch (error) { /* ignore */ }
            }
            if (attachedFg) {
                try { api.AttachThreadInput(currentThread, fgThread, 0); } catch (error) { /* ignore */ }
            }
        }
    }

    async function focusTargetWindow(hwnd) {
        if (api.IsIconic(hwnd)) {
            api.ShowWindow(hwnd, SW_RESTORE);
            api.ShowWindowAsync(hwnd, SW_RESTORE);
            await delay(80);
        }

        if (api.GetForegroundWindow() === hwnd) return true;

        if (!api.IsWindowVisible(hwnd)) {
            api.ShowWindow(hwnd, SW_SHOW);
            await delay(40);
        }

        // Windows can refuse SetForegroundWindow from a background process.
        // Attach to the foreground/target input queues first, then verify.
        attachAndFocus(hwnd);
        await delay(50);
        if (api.GetForegroundWindow() === hwnd) return true;

        // SwitchToThisWindow is the more forceful legacy path; still verify.
        if (api.SwitchToThisWindow) {
            try {
                api.SwitchToThisWindow(hwnd, 1);
            } catch (error) {
                // Optional fallback; not available on every Windows build.
            }
        }
        api.BringWindowToTop(hwnd);
        api.SetForegroundWindow(hwnd);
        await delay(50);
        return api.GetForegroundWindow() === hwnd;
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
        return publicTargetStatus(findTargetWindow());
    }

    async function executeCommand(command) {
        const target = findTargetWindow();
        if (!target) {
            return {
                ok: false,
                code: 'TARGET_NOT_FOUND',
                message: 'No visible window matched the configured Emby title/process. Open Emby in the target browser window first.'
            };
        }

        const focused = await focusTargetWindow(target.hwnd);
        if (!focused) {
            return {
                ok: false,
                code: 'FOCUS_FAILED',
                message: 'Windows did not bring the Emby window to the foreground, so no keys were sent. Click it once on the PC, then try again.'
            };
        }

        // Re-verify immediately before injection. This is the last gate that
        // prevents shortcuts from landing in a different application.
        if (api.GetForegroundWindow() !== target.hwnd) {
            return {
                ok: false,
                code: 'FOCUS_FAILED',
                message: 'The Emby window lost focus before key injection, so no keys were sent.'
            };
        }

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
