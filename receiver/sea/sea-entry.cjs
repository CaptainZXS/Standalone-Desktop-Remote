'use strict';

// Entry point for the Node.js single-executable receiver bundle.
// The normal `node receiver/server.js` entry still works from source.
const server = require('../server');
server.main();
