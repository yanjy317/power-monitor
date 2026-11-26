'use strict';
/** 开发期后台启动 Electron（绕过 Start-Process 的环境变量问题）。 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const exe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const out = fs.openSync(path.join(root, '.app-out.log'), 'a');
const err = fs.openSync(path.join(root, '.app-err.log'), 'a');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // DSH 环境里默认置 1，会让 electron.exe 退化成 node
const extraArgs = process.argv.slice(2);
const child = spawn(exe, ['.', ...extraArgs], { cwd: root, detached: true, stdio: ['ignore', out, err], env });
child.unref();
console.log('spawned pid=' + child.pid);
