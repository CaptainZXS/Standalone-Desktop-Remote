'use strict';

/**
 * Cross-build the standalone Media Remote receiver executable.
 *
 * Default target: Windows x64 (releases/MediaRemote-Windows.exe), built on
 * Linux with Node.js SEA (single executable application):
 *   1. esbuild bundles receiver/server.js + express + ws + a Koffi asset shim
 *      into one CommonJS file.
 *   2. node --experimental-sea-config creates the SEA blob with koffi.node
 *      embedded as an asset.
 *   3. postject injects the blob into the official Windows node.exe.
 *
 * Pass --linux to build a local Linux SEA for verification only. The Linux
 * build uses the host Node binary and the host Koffi addon, and is not
 * committed.
 *
 * Requirements: Node.js 24.x, npm dependencies installed, unzip and tar.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CACHE = path.join(ROOT, 'build-cache');
const NODE_VERSION = 'v24.19.0';
const KOFFI_VERSION = '3.5.1';
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const TARGET = process.argv.includes('--linux') ? 'linux' : 'windows';

function log(message) {
    process.stdout.write('[build-receiver] ' + message + '\n');
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

async function download(url, dest) {
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return;
    log('Downloading ' + url);
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error('Download failed (' + response.status + '): ' + url);
    }
    const data = Buffer.from(await response.arrayBuffer());
    const temp = dest + '.download';
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, dest);
}

function sha256File(file) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(file));
    return hash.digest('hex');
}

async function ensureWindowsNode() {
    const zipName = 'node-' + NODE_VERSION + '-win-x64.zip';
    const zipPath = path.join(CACHE, zipName);
    const nodeDir = path.join(CACHE, 'node-win-x64');
    const nodeExe = path.join(nodeDir, 'node.exe');

    await download('https://nodejs.org/dist/' + NODE_VERSION + '/' + zipName, zipPath);

    const sumsPath = path.join(CACHE, 'SHASUMS256.txt');
    await download('https://nodejs.org/dist/' + NODE_VERSION + '/SHASUMS256.txt', sumsPath);
    const expectedLine = fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/)
        .find(function (line) { return line.trim().endsWith(' ' + zipName); });
    if (!expectedLine) {
        throw new Error('Could not find ' + zipName + ' in SHASUMS256.txt');
    }
    const expected = expectedLine.split(/\s+/)[0].toLowerCase();
    const actual = sha256File(zipPath);
    if (actual !== expected) {
        throw new Error('SHA-256 mismatch for ' + zipName + ': ' + actual + ' != ' + expected);
    }
    log('Verified ' + zipName + ' SHA-256');

    if (!fs.existsSync(nodeExe)) {
        ensureDir(nodeDir);
        execFileSync('unzip', [
            '-o', '-j', zipPath,
            'node-' + NODE_VERSION + '-win-x64/node.exe',
            '-d', nodeDir
        ], { stdio: 'inherit' });
    }
    return nodeExe;
}

async function ensureKoffiWindows() {
    const tarball = path.join(CACHE, 'koromix-koffi-win32-x64-' + KOFFI_VERSION + '.tgz');
    const extractDir = path.join(CACHE, 'koffi-win32-x64');
    const nativePath = path.join(extractDir, 'package', 'win32_x64', 'koffi.node');

    await download(
        'https://registry.npmjs.org/@koromix/koffi-win32-x64/-/koffi-win32-x64-' + KOFFI_VERSION + '.tgz',
        tarball
    );
    if (!fs.existsSync(nativePath)) {
        ensureDir(extractDir);
        execFileSync('tar', ['-xzf', tarball, '-C', extractDir], { stdio: 'inherit' });
    }
    if (!fs.existsSync(nativePath)) {
        throw new Error('Koffi Windows addon not found after extraction: ' + nativePath);
    }
    return nativePath;
}

function ensureKoffiLinux() {
    const arch = process.arch;
    const packageDir = path.join(ROOT, 'node_modules', '@koromix', 'koffi-linux-' + arch);
    const candidates = [
        path.join(packageDir, 'linux_' + arch, 'koffi.node'),
        path.join(packageDir, 'musl_' + arch, 'koffi.node')
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
    }
    throw new Error('Koffi Linux addon not found under ' + packageDir);
}

function bundleReceiver() {
    const esbuild = require('esbuild');
    const outfile = path.join(CACHE, 'receiver-sea.cjs');
    return esbuild.build({
        entryPoints: [path.join(ROOT, 'receiver', 'sea', 'sea-entry.cjs')],
        bundle: true,
        platform: 'node',
        target: 'node24',
        format: 'cjs',
        outfile: outfile,
        alias: {
            koffi: path.join(ROOT, 'receiver', 'sea', 'koffi-shim.cjs')
        },
        logLevel: 'info'
    }).then(function () {
        return outfile;
    });
}

function createSeaBlob(bundlePath, koffiPath) {
    const configPath = path.join(CACHE, 'sea-config.json');
    const blobPath = path.join(CACHE, 'sea-prep.blob');
    const config = {
        main: path.relative(ROOT, bundlePath),
        output: path.relative(ROOT, blobPath),
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
        assets: {
            'koffi.node': path.relative(ROOT, koffiPath)
        }
    };
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    log('Generating SEA blob');
    execFileSync(process.execPath, ['--experimental-sea-config', configPath], {
        cwd: ROOT,
        stdio: 'inherit'
    });
    if (!fs.existsSync(blobPath)) {
        throw new Error('SEA blob was not created: ' + blobPath);
    }
    return blobPath;
}

function injectBlob(baseExe, outputExe, blobPath) {
    ensureDir(path.dirname(outputExe));
    fs.copyFileSync(baseExe, outputExe);
    if (process.platform !== 'win32') {
        fs.chmodSync(outputExe, 0o755);
    }
    const postjectName = process.platform === 'win32' ? 'postject.cmd' : 'postject';
    const postjectBin = path.join(ROOT, 'node_modules', '.bin', postjectName);
    if (!fs.existsSync(postjectBin)) {
        throw new Error('postject CLI not found. Run npm install first.');
    }
    log('Injecting SEA blob into ' + path.basename(outputExe));
    execFileSync(postjectBin, [
        outputExe,
        'NODE_SEA_BLOB',
        blobPath,
        '--sentinel-fuse',
        SEA_FUSE
    ], { cwd: ROOT, stdio: 'inherit' });
}

async function main() {
    ensureDir(CACHE);

    let baseExe;
    let koffiPath;
    let outputExe;
    let releasePath = null;

    if (TARGET === 'windows') {
        baseExe = await ensureWindowsNode();
        koffiPath = await ensureKoffiWindows();
        outputExe = path.join(CACHE, 'MediaRemote-Windows.exe');
        releasePath = path.join(ROOT, 'releases', 'MediaRemote-Windows.exe');
    } else {
        baseExe = process.execPath;
        koffiPath = ensureKoffiLinux();
        outputExe = path.join(CACHE, 'MediaRemote-Linux');
    }

    const bundlePath = await bundleReceiver();
    const blobPath = createSeaBlob(bundlePath, koffiPath);
    injectBlob(baseExe, outputExe, blobPath);

    if (releasePath) {
        ensureDir(path.dirname(releasePath));
        fs.copyFileSync(outputExe, releasePath);
        log('Wrote ' + path.relative(ROOT, releasePath));
    }

    const stats = fs.statSync(outputExe);
    log('Built ' + path.relative(ROOT, outputExe) + ' (' + stats.size + ' bytes)');
    log('SHA-256 ' + sha256File(outputExe));
}

main().catch(function (error) {
    console.error('[build-receiver] ' + (error && error.stack ? error.stack : error));
    process.exitCode = 1;
});
