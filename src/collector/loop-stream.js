'use strict';
/**
 * 常驻 PowerShell 数据流的公共实现：脚本按行输出 JSON，Node 侧解析。
 * 子类实现 script() 与 normalize(raw)。
 */
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

class LoopStream extends EventEmitter {
  constructor({ intervalMs = 2000 } = {}) {
    super();
    this.intervalMs = intervalMs;
    this.child = null;
    this.buffer = '';
    this.stopped = false;
    this.restartTimer = null;
    this.backoff = 1000;
    this.spawnedAt = 0;
  }

  /** 返回 PowerShell 脚本文本（UTF-16LE 编码后传给 powershell -EncodedCommand）。 */
  script() {
    throw new Error('script() not implemented');
  }

  /** 把原始 JSON 规范化为采样对象；返回 null 表示丢弃该行。 */
  normalize() {
    return null;
  }

  start() {
    this.stopped = false;
    this.spawnChild();
  }

  spawnChild() {
    if (this.stopped) return;
    const enc = Buffer.from(this.script(), 'utf16le').toString('base64');
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.emit('error', err);
      this.scheduleRestart();
      return;
    }
    this.child = child;
    this.buffer = '';
    this.spawnedAt = Date.now();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.onData(chunk));
    child.stderr.on('data', () => { /* 忽略 PowerShell 告警 */ });

    child.on('error', (err) => {
      this.emit('error', err);
      this.scheduleRestart();
    });
    child.on('exit', () => {
      this.child = null;
      if (!this.stopped) this.scheduleRestart();
    });
    this.emit('spawned');
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line || line[0] !== '{') continue;
      let raw;
      try { raw = JSON.parse(line); } catch { continue; }
      let sample;
      try { sample = this.normalize(raw); } catch { sample = null; }
      if (sample) {
        this.backoff = 1000;
        this.emit('sample', sample);
      }
    }
  }

  scheduleRestart() {
    if (this.stopped || this.restartTimer) return;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30000);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.spawnChild();
    }, delay);
  }

  stop() {
    this.stopped = true;
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    if (this.child) {
      try { this.child.kill(); } catch { /* ignore */ }
      this.child = null;
    }
  }
}

module.exports = { LoopStream };
