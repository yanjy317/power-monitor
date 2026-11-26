'use strict';
/**
 * 轻量运行日志：按天写入 <userData>/logs/app-YYYY-MM-DD.log，保留 7 天。
 * 只记录错误、警告和生命周期事件，不记录每条采样，体量很小。
 */
const fs = require('fs');
const path = require('path');

const KEEP_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;

let logDir = null;
let currentDay = '';
let installed = false;

function pad(n) {
  return String(n).padStart(2, '0');
}

function dayKey(date = new Date()) {
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function fileFor(day) {
  return path.join(logDir, 'app-' + day + '.log');
}

function ensureDir() {
  if (!logDir) return false;
  try {
    fs.mkdirSync(logDir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** 删除超过保留期的日志文件；文件名不合法的一律不动。 */
function prune() {
  if (!logDir) return;
  let names = [];
  try {
    names = fs.readdirSync(logDir);
  } catch {
    return;
  }
  const cutoff = Date.now() - KEEP_DAYS * DAY_MS;
  for (const name of names) {
    const match = /^app-(\d{4})-(\d{2})-(\d{2})\.log$/.exec(name);
    if (!match) continue;
    const time = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
    if (Number.isFinite(time) && time < cutoff) {
      try { fs.rmSync(path.join(logDir, name), { force: true }); } catch { /* ignore */ }
    }
  }
}

function format(args) {
  return args.map((arg) => {
    if (arg instanceof Error) return arg.stack || arg.message;
    if (typeof arg === 'object' && arg !== null) {
      try { return JSON.stringify(arg); } catch { return String(arg); }
    }
    return String(arg);
  }).join(' ');
}

function write(level, scope, args) {
  if (!logDir || !ensureDir()) return;
  const day = dayKey();
  try {
    if (day !== currentDay) {
      currentDay = day;
      prune();
    }
    fs.appendFileSync(fileFor(day), new Date().toISOString() + ' [' + level + '] [' + scope + '] ' + format(args) + '\n');
  } catch {
    /* 日志失败不能影响主流程 */
  }
}

function error(scope, ...args) { write('error', scope, args); }
function warn(scope, ...args) { write('warn', scope, args); }
function info(scope, ...args) { write('info', scope, args); }

/** 接管 console.error / console.warn 到日志文件，同时保留控制台输出。 */
function installConsoleHooks() {
  if (installed) return;
  installed = true;
  const originalError = console.error.bind(console);
  const originalWarn = console.warn.bind(console);
  console.error = (...args) => { write('error', 'console', args); originalError(...args); };
  console.warn = (...args) => { write('warn', 'console', args); originalWarn(...args); };
}

/** 捕获未处理异常与渲染进程崩溃，至少让日志里留下痕迹。 */
function capture(app, loggerScope) {
  try {
    process.on('uncaughtException', (err) => error('uncaught', err));
    process.on('unhandledRejection', (reason) => error('unhandledRejection', reason));
    app.on('render-process-gone', (_event, _contents, details) => {
      warn('render-process-gone', details && details.reason, details && details.exitCode);
    });
    app.on('child-process-gone', (_event, details) => {
      warn('child-process-gone', details && details.type, details && details.reason);
    });
  } catch (err) {
    error('capture', err);
  }
}

function init(dir) {
  logDir = dir;
  currentDay = '';
  if (ensureDir()) {
    prune();
    installConsoleHooks();
    info('app', 'logger started:', dir);
  }
}

function getDir() {
  return logDir;
}

module.exports = { init, getDir, error, warn, info, capture, dayKey };
