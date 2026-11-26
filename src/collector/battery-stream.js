'use strict';
/**
 * 电池 / 电源数据流。
 *
 * 通过一个常驻的 PowerShell 进程，按固定间隔读取 WMI 的 BatteryStatus，
 * 只输出 ASCII 的 JSON 行，由 Node 侧解析。这样做不需要管理员权限，
 * 也不需要任何原生依赖（battery 的放电功率 DischargeRate 是整机实际功耗）。
 */
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

function buildScript(intervalMs) {
  // 输出字段全部为数字，避免任何编码/本地化问题。
  return [
    "$ErrorActionPreference='SilentlyContinue';",
    'while ($true) {',
    '  $b = Get-CimInstance -Namespace root\\wmi -ClassName BatteryStatus | Select-Object -First 1;',
    '  $f = Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity | Select-Object -First 1;',
    '  $m = Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBrightness | Select-Object -First 1;',
    '  [ordered]@{',
    '    t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();',
    '    online = [int][bool]$b.PowerOnline;',
    '    charging = [int][bool]$b.Charging;',
    '    discharging = [int][bool]$b.Discharging;',
    '    voltage = [int]$b.Voltage;',
    '    discharge = [int]$b.DischargeRate;',
    '    charge = [int]$b.ChargeRate;',
    '    remaining = [int]$b.RemainingCapacity;',
    '    full = [int]$f.FullChargedCapacity;',
    '    brightness = [int]$m.CurrentBrightness',
    '  } | ConvertTo-Json -Compress;',
    '  Start-Sleep -Milliseconds ' + Math.max(500, intervalMs) + ';',
    '}',
  ].join('\n');
}

class BatteryStream extends EventEmitter {
  constructor({ intervalMs = 2000 } = {}) {
    super();
    this.intervalMs = intervalMs;
    this.child = null;
    this.buffer = '';
    this.stopped = false;
    this.restartTimer = null;
    this.backoff = 1000;
  }

  start() {
    this.stopped = false;
    this.spawnChild();
  }

  spawnChild() {
    if (this.stopped) return;
    const enc = Buffer.from(buildScript(this.intervalMs), 'utf16le').toString('base64');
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

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.onData(chunk));
    child.stderr.on('data', () => { /* PowerShell 的告警无关紧要 */ });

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
      const sample = this.normalize(raw);
      if (sample) {
        this.backoff = 1000;
        this.emit('sample', sample);
      }
    }
  }

  normalize(r) {
    if (!r || typeof r.t !== 'number' || !r.t) return null;
    const full = Number(r.full) || 0;
    const remaining = Number(r.remaining) || 0;
    return {
      t: r.t,
      online: !!r.online,
      charging: !!r.charging,
      discharging: !!r.discharging,
      voltageV: (Number(r.voltage) || 0) / 1000,
      dischargeW: (Number(r.discharge) || 0) / 1000,
      chargeW: (Number(r.charge) || 0) / 1000,
      remainingWh: remaining / 1000,
      fullWh: full / 1000,
      hasBattery: full > 0 && remaining >= 0,
      brightness: Number(r.brightness),
      brightnessKnown: Number.isFinite(Number(r.brightness)) && Number(r.brightness) > 0,
    };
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

module.exports = { BatteryStream };
