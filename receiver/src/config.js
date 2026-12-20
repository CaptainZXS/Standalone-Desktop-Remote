'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULTS = Object.freeze({
    bind: '0.0.0.0',
    port: 8765,
    pin: '1234'
});

const ENV_NAMES = Object.freeze({
    bind: 'MEDIA_REMOTE_BIND',
    port: 'MEDIA_REMOTE_PORT',
    pin: 'MEDIA_REMOTE_PIN'
});

// True when this code is running from the standalone packaged executable
// (Node.js single-executable application) rather than from source with `node`.
function isPackagedExecutable() {
    if (process.pkg) return true;
    try {
        const sea = require('node:sea');
        return !!(sea && typeof sea.isSea === 'function' && sea.isSea());
    } catch (error) {
        return false;
    }
}

/**
 * Config lookup path. The standalone EXE reads config.json sitting next to the
 * EXE; running from source reads receiver/config.json next to receiver/server.js.
 */
function defaultConfigPath() {
    if (isPackagedExecutable()) {
        return path.join(path.dirname(process.execPath), 'config.json');
    }
    return path.join(__dirname, '..', 'config.json');
}

function validateConfig(input) {
    input = input || {};
    const config = {
        bind: input.bind !== undefined ? input.bind : DEFAULTS.bind,
        port: input.port !== undefined ? input.port : DEFAULTS.port,
        pin: input.pin !== undefined ? input.pin : DEFAULTS.pin
    };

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

    // Legacy targetWindowTitle / targetProcess keys from older config files are
    // intentionally ignored: the receiver no longer searches for or focuses a
    // specific window and always injects into the active foreground window.
    config.dryRun = input.dryRun === true;
    return config;
}

/**
 * Load the receiver config file (or MEDIA_REMOTE_CONFIG), then apply
 * environment overrides. Precedence: environment > config file > defaults.
 */
function loadConfig(options) {
    options = options || {};
    const env = options.env || process.env;
    const argv = options.argv || process.argv || [];

    const configPath = options.configPath ||
        env.MEDIA_REMOTE_CONFIG ||
        defaultConfigPath();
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
        // Empty environment variables are treated as unset.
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
    isPackagedExecutable: isPackagedExecutable,
    defaultConfigPath: defaultConfigPath,
    validateConfig: validateConfig,
    loadConfig: loadConfig
};
