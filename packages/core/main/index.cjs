// Entry point an edition starts the shared engine through.
//
// Requiring this runs the main process: windows, tray, sidecar/mac host, IPC and
// the ACP brain. The edition must have set TEACHY_EDITION before requiring it —
// see apps/*/main.cjs — because app identity is read during module load.
module.exports = require('./main.cjs');
