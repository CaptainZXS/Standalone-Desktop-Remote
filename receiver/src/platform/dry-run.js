'use strict';

/**
 * Protocol-only platform used by tests and by `--dry-run` on non-Windows
 * development machines. It never sends real key input. Never use it for the
 * normal Windows launch: it exists so the HTTP/WebSocket/PIN layer can be
 * exercised without a Windows desktop.
 */
function createDryRunPlatform() {
    const history = [];
    let available = process.env.MEDIA_REMOTE_DRY_RUN_NO_TARGET !== '1';

    return {
        name: 'dry-run',
        dryRun: true,
        async getTargetStatus() {
            return {
                detected: available,
                title: available ? 'Emby - Dry Run' : '',
                process: available ? 'chrome.exe' : '',
                minimized: false,
                focused: available
            };
        },
        async executeCommand(command) {
            if (!available) {
                return {
                    ok: false,
                    code: 'TARGET_NOT_FOUND',
                    message: 'Emby browser window not found (dry-run target unavailable).'
                };
            }
            history.push({
                id: command.id,
                shortcut: command.shortcut,
                keys: command.keys.slice(),
                at: Date.now()
            });
            return { ok: true };
        },
        async shutdown() {},
        _history: history,
        _setAvailable(value) {
            available = value === true;
        }
    };
}

module.exports = {
    createDryRunPlatform: createDryRunPlatform
};
