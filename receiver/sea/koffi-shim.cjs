'use strict';

/**
 * Koffi shim for the single-executable receiver build.
 *
 * Node's SEA runtime cannot require modules from the filesystem, so the
 * Windows Koffi native addon is embedded as the `koffi.node` asset and
 * extracted to a content-addressed folder under LOCALAPPDATA (or the temp
 * directory) at runtime. The extracted addon is then loaded with a require
 * created from the executable path.
 */
var sea = require('node:sea');
var fs = require('node:fs');
var os = require('node:os');
var path = require('node:path');
var crypto = require('node:crypto');
var { createRequire } = require('node:module');

if (typeof sea.isSea !== 'function' || !sea.isSea()) {
    throw new Error('The bundled receiver must run from the Media Remote receiver executable.');
}

var bytes = Buffer.from(sea.getAsset('koffi.node'));
var hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
var baseDir = process.env.LOCALAPPDATA || os.tmpdir();
var dir = path.join(baseDir, 'MediaRemote', 'runtime', 'koffi-' + hash);
var dest = path.join(dir, 'koffi.node');

if (!fs.existsSync(dest)) {
    fs.mkdirSync(dir, { recursive: true });
    var temp = dest + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, bytes);
    try {
        fs.renameSync(temp, dest);
    } catch (error) {
        if (!fs.existsSync(dest)) {
            try {
                fs.unlinkSync(temp);
            } catch (cleanupError) {
                // Best effort.
            }
            throw error;
        }
        try {
            fs.unlinkSync(temp);
        } catch (cleanupError) {
            // Another process may have won the race.
        }
    }
}

var realRequire = createRequire(process.execPath);
module.exports = realRequire(dest);
