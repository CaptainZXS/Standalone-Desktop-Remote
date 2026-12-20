'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULTS = Object.freeze({
    bind: '0.0.0.0',
    port: 8765,
    pin: '1234',
    targetWindowTitle: 'Emby',
    targetProcess: '(chrome|msedge|firefox|brave|opera|vivaldi|chromium)\\.exe'
});

const ENV_NAMES = Object.freeze({
    bind: 'MEDIA_REMOTE_BIND',
    port: 'MEDIA_REMOTE_PORT',
    pin: 'MEDIA_REMOTE_PIN',
    targetWindowTitle: 'MEDIA_REMOTE_TARGET_TITLE',
    targetProcess: 'MEDIA_REMOTE_TARGET_PROCESS'
});

function validateConfig(input) {
    const config = Object.assign({}, DEFAULTS, input || {});

    if (typeof config.bind !== 'string' || config.bind.trim() === '') {
        throw new Error('config.bind must be a non-empty listen address (use 0.0.0.0 for LAN access).');
    }
    config.bind = config.bind.trim();

    const port = Number(config.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error('config.port must be an integer between 1 and 65535 (0 is accepted only for tests to pick a free port).');
    }
    config.port = port;

    if (typeof config.pin !== 'string' || config.pin.trim() === '') {
        throw new Error('config.pin must be a non-empty pairing PIN.');
    }
    config.pin = config.pin.trim();
    if (config.pin.length > 64) {
        throw new Error('config.pin must be at most 64 characters long.');
    }

    if (typeof config.targetWindowTitle !== 'string' || config.targetWindowTitle.trim() === '') {
        throw new Error('config.targetWindowTitle must be a non-empty regular expression (for example "Emby").');
    }
    config.targetWindowTitle = config.targetWindowTitle.trim();

    if (typeof config.targetProcess !== 'string') {
        throw new Error('config.targetProcess must be a string regular expression, or "" to match any process.');
    }
    config.targetProcess = config.targetProcess.trim();

    try {
        new RegExp(config.targetWindowTitle, 'i');
    } catch (error) {
        throw new Error('config.targetWindowTitle is not a valid regular expression: ' + error.message);
    }
    try {
        new RegExp(config.targetProcess || '.*', 'i');
    } catch (error) {
        throw new Error('config.targetProcess is not a valid regular expression: ' + error.message);
    }

    config.dryRun = config.dryRun === true;
    return config;
}

/**
 * Load receiver/config.json (or MEDIA_REMOTE_CONFIG), then apply environment
 * overrides. Precedence: environment > config file > built-in defaults.
 */
function loadConfig(options) {
    options = options || {};
    const env = options.env || process.env;
    const argv = options.argv || process.argv || [];

    const configPath = options.configPath ||
        env.MEDIA_REMOTE_CONFIG ||
        path.join(__dirname, '..', 'config.json');
    const resolvedPath = path.resolve(configPath);

    let fileConfig = {};
    if (fs.existsSync(resolvedPath)) {
        let parsed;
        try {
            parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
        } catch (error) {
            throw new Error('Could not read config file ' + resolvedPath + ': ' + error.message);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Config file ' + resolvedPath + ' must contain a JSON object.');
        }
        fileConfig = parsed;
    }

    const merged = {};
    Object.keys(ENV_NAMES).forEach(function (key) {
        let envValue = env[ENV_NAMES[key]];
        // Empty environment variables are treated as unset. An empty
        // targetProcess in config.json is still valid and means "any process".
        if (envValue === '') envValue = undefined;

        if (envValue !== undefined && envValue !== null) {
            merged[key] = envValue;
        } else if (fileConfig[key] !== undefined && fileConfig[key] !== null) {
            merged[key] = fileConfig[key];
        } else {
            merged[key] = DEFAULTS[key];
        }
    });

    const dryRun = options.dryRun === true ||
        env.MEDIA_REMOTE_DRY_RUN === '1' ||
        env.MEDIA_REMOTE_DRY_RUN === 'true' ||
        (Array.isArray(argv) && argv.indexOf('--dry-run') !== -1);

    merged.dryRun = dryRun;
    const config = validateConfig(merged);
    config.configPath = resolvedPath;
    config.configFileExists = fs.existsSync(resolvedPath);
    return config;
}

module.exports = {
    DEFAULTS: DEFAULTS,
    validateConfig: validateConfig,
    loadConfig: loadConfig
};
