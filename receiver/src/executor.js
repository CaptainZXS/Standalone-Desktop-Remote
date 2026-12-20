'use strict';

const { getCommand } = require('./commands');

/**
 * Serializes command execution so only one window-focus + SendInput sequence
 * runs at a time. Repeated volume/seek commands and multiple phones queue
 * fairly, and the queue is bounded so a runaway client cannot pile up work.
 */
function createExecutor(platform, options) {
    options = options || {};
    const maxQueue = options.maxQueue || 30;
    const log = typeof options.log === 'function' ? options.log : function () {};

    let tail = Promise.resolve();
    let waiting = 0;

    function execute(commandId) {
        const command = getCommand(commandId);
        if (!command) {
            return Promise.resolve({
                ok: false,
                code: 'UNKNOWN_COMMAND',
                message: 'Unknown command.'
            });
        }

        if (waiting >= maxQueue) {
            return Promise.resolve({
                ok: false,
                code: 'QUEUE_BUSY',
                message: 'Too many commands are queued. Wait a moment and try again.'
            });
        }

        waiting += 1;

        const task = tail.then(function () {
            waiting -= 1;
            return Promise.resolve()
                .then(function () {
                    return platform.executeCommand(command);
                })
                .then(function (result) {
                    if (result && result.ok === true) {
                        return { ok: true };
                    }
                    return {
                        ok: false,
                        code: (result && result.code) || 'INJECTION_FAILED',
                        message: (result && result.message) || 'Windows did not accept the key injection.'
                    };
                })
                .catch(function (error) {
                    log('[executor] ' + command.id + ' threw: ' + (error && error.stack ? error.stack : error));
                    return {
                        ok: false,
                        code: (error && error.code) || 'INJECTION_FAILED',
                        message: (error && error.code && error.message) ?
                            error.message :
                            'Windows key injection failed unexpectedly.'
                    };
                });
        });

        tail = task.then(function () {}, function () {});
        return task;
    }

    function queuedCount() {
        return waiting;
    }

    function whenIdle() {
        return tail.then(function () {}, function () {});
    }

    return {
        execute: execute,
        queuedCount: queuedCount,
        whenIdle: whenIdle
    };
}

module.exports = {
    createExecutor: createExecutor
};
