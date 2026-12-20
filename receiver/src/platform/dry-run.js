'use strict';

/**
 * Protocol-only platform used by tests and by `--dry-run` on non-Windows
 * development machines. It never sends real key input. Never use it for the
 * normal Windows launch: it exists so the HTTP/WebSocket/PIN layer can be
 * exercised without a Windows desktop.
 *
 * Like the real Windows platform, commands are accepted without any target
 * window search or focus requirement. getTargetStatus() only reports a
 * synthetic foreground window for the status API and never gates injection.
 */
function createDryRunPlatform() {
    const history = [];
    let foregroundAvailable = process.env.MEDIA_REMOTE_DRY_RUN_NO_FOREGROUND !== '1';

    return {
        name: 'dry-run',
        dryRun: true,
        async getTargetStatus() {
            return {
                detected: foregroundAvailable,
                title: foregroundAvailable ? 'Active window - Dry Run' : '',
                process: foregroundAvailable ? 'foreground-app' : '',
                minimized: false,
                focused: foregroundAvailable
            };
        },
        async executeCommand(command) {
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
        _setForegroundAvailable(value) {
            foregroundAvailable = value === true;
        }
    };
}

module.exports = {
    createDryRunPlatform: createDryRunPlatform
};
