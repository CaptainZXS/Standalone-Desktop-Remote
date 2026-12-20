'use strict';

const { createDryRunPlatform } = require('./dry-run');

function createPlatform(config) {
    if (config.dryRun) {
        return createDryRunPlatform();
    }
    if (process.platform !== 'win32') {
        throw new Error(
            'The Media Remote receiver injects keys through Windows user32.dll, so it must run on Windows. ' +
            'Use --dry-run only to test the protocol on another operating system.'
        );
    }
    const { createWindowsPlatform } = require('./windows');
    return createWindowsPlatform(config);
}

module.exports = {
    createPlatform: createPlatform
};
