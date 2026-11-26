'use strict';
/**
 * 单进程采集引擎：把电池 / RAPL / 磁盘网络 / 进程 / GPU 五路采样合并到
 * 同一个常驻 PowerShell 进程里，按时间片分派。
 *
 * 之前每个数据流各起一个 powershell.exe（5 个进程），PowerShell 5.1 的
 * 基础内存约 60~90MB，5 个进程合计 470~570MB，是本应用最大的内存来源。
 * 合并后只有 1 个进程，输出仍然是一行一个 JSON，用 k 字段区分来源：
 *   b=电池  r=RAPL  i=磁盘网络  p=进程  g=GPU
 *
 * 时间片：每个 tick 都采集电池 / RAPL / IO（默认 1s）；
 * 进程每 2s 一次、GPU 每 25s 一次（都按 tick 数折算）。
 */
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

function buildScript({ tickMs = 1000, perApp = false } = {}) {
  const tick = Math.max(1000, Math.round(tickMs || 1000));
  const procEvery = Math.max(1, Math.round(2000 / tick));
  const gpuEvery = Math.max(1, Math.round(25000 / tick));
  const enable = perApp ? 1 : 0;

  return String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$inv = [Globalization.CultureInfo]::InvariantCulture
$diskCat = $null
$netCat = $null
$gpuCat = $null
try { $diskCat = New-Object System.Diagnostics.PerformanceCounterCategory('PhysicalDisk') } catch { $diskCat = $null }
try { $netCat = New-Object System.Diagnostics.PerformanceCounterCategory('Network Interface') } catch { $netCat = $null }
try { $gpuCat = New-Object System.Diagnostics.PerformanceCounterCategory('GPU Engine') } catch { $gpuCat = $null }
# RAPL：直接持有 PerformanceCounter，每次 NextValue() 只花几毫秒。
# 用 Get-Counter 的话每次要阻塞 ~1.2s，并且烧掉约 190ms CPU（整个循环最贵的一步）。
$raplPkg = $null; $raplPp0 = $null; $raplPp1 = $null; $raplDram = $null
try {
  $raplCat = New-Object System.Diagnostics.PerformanceCounterCategory('Energy Meter')
  $raplInst = @($raplCat.GetInstanceNames())
  $pkgName = @($raplInst | Where-Object { $_ -like '*_pkg*' })[0]
  if ($pkgName) {
    $raplPkg = New-Object System.Diagnostics.PerformanceCounter('Energy Meter', 'Power', $pkgName, $true)
    $pp0Name = @($raplInst | Where-Object { $_ -like '*_pp0*' })[0]
    if ($pp0Name) { $raplPp0 = New-Object System.Diagnostics.PerformanceCounter('Energy Meter', 'Power', $pp0Name, $true) }
    $pp1Name = @($raplInst | Where-Object { $_ -like '*_pp1*' })[0]
    if ($pp1Name) { $raplPp1 = New-Object System.Diagnostics.PerformanceCounter('Energy Meter', 'Power', $pp1Name, $true) }
    $dramName = @($raplInst | Where-Object { $_ -like '*_dram*' })[0]
    if ($dramName) { $raplDram = New-Object System.Diagnostics.PerformanceCounter('Energy Meter', 'Power', $dramName, $true) }
    # 第一次 NextValue() 只建立采样基线，结果丢弃
    $null = $raplPkg.NextValue()
    if ($raplPp0) { $null = $raplPp0.NextValue() }
    if ($raplPp1) { $null = $raplPp1.NextValue() }
    if ($raplDram) { $null = $raplDram.NextValue() }
  }
} catch { $raplPkg = $null }
$full = 0; $fullAt = 0
$bright = 0; $brightAt = 0
$diskPrev = @(); $diskTicks = 0
$rxPrev = @{}; $txPrev = @{}
$netTicks = 0
$keep = @{}; $keepAt = 0
$gpuPrev = @{}; $gpuPrevTicks = 0
$tickMs = ${tick}
$procEvery = ${procEvery}
$gpuEvery = ${gpuEvery}
$enableProc = ${enable}
$enableGpu = ${enable}
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$n = 0
while ($true) {
  $sw.Restart()
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $ticks = [DateTime]::UtcNow.Ticks

  # ---- RAPL：CPU 封装功耗（直读 PerformanceCounter，~3ms） ----
  if ($raplPkg) {
    try {
      $pkg = [double]$raplPkg.NextValue()
      $pp0 = 0.0; if ($raplPp0) { $pp0 = [double]$raplPp0.NextValue() }
      $pp1 = 0.0; if ($raplPp1) { $pp1 = [double]$raplPp1.NextValue() }
      $dram = 0.0; if ($raplDram) { $dram = [double]$raplDram.NextValue() }
      if ($pkg -gt 0) {
        '{"k":"r","t":' + $now + ',"pkg":' + $pkg.ToString('F1', $inv) + ',"pp0":' + $pp0.ToString('F1', $inv) + ',"pp1":' + $pp1.ToString('F1', $inv) + ',"dram":' + $dram.ToString('F1', $inv) + '}'
      } else {
        '{"k":"r","t":' + $now + ',"unsupported":1}'
      }
    } catch { '{"k":"r","t":' + $now + ',"unsupported":1}' }
  } elseif (($n % 30) -eq 0) {
    '{"k":"r","t":' + $now + ',"unsupported":1}'
  }

  # ---- 磁盘 / 网络吞吐 ----
  $dr = [double]0; $dw = [double]0; $rx = [double]0; $tx = [double]0; $wifi = $false
  $diskOk = $false
  if ($diskCat) {
    try {
      $data = $diskCat.ReadCategory()
      $rcol = $null; $wcol = $null
      foreach ($k in $data.Keys) {
        if ($k -ieq 'Disk Read Bytes/sec') { $rcol = $data[$k] }
        elseif ($k -ieq 'Disk Write Bytes/sec') { $wcol = $data[$k] }
      }
      if ($rcol -and $wcol) {
        $inst = $null
        foreach ($k in $rcol.Keys) { if ($k -ieq '_Total') { $inst = $k; break } }
        if ($inst) {
          $rv = [double]$rcol[$inst].RawValue
          $wv = [double]$wcol[$inst].RawValue
          if ($diskTicks -gt 0 -and $diskPrev.Count -eq 2) {
            $el = [double]($ticks - $diskTicks) / 10000000.0
            if ($el -gt 0) {
              $dr = ($rv - [double]$diskPrev[0]) / $el
              $dw = ($wv - [double]$diskPrev[1]) / $el
              if ($dr -lt 0) { $dr = 0 }
              if ($dw -lt 0) { $dw = 0 }
            }
          }
          $diskPrev = @($rv, $wv)
          $diskTicks = $ticks
          $diskOk = $true
        }
      }
    } catch { $diskOk = $false }
  }
  if (-not $diskOk) {
    $disk = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -eq '_Total' }
    if (-not $disk) {
      $disk = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfDisk_LogicalDisk | Where-Object { $_.Name -eq '_Total' }
    }
    if ($disk) {
      $dr = [double]$disk.DiskReadBytesPersec
      $dw = [double]$disk.DiskWriteBytesPersec
    }
  }
  $netOk = $false
  if ($netCat) {
    try {
      $ndata = $netCat.ReadCategory()
      $nrx = $null; $ntx = $null
      foreach ($k in $ndata.Keys) {
        if ($k -ieq 'Bytes Received/sec') { $nrx = $ndata[$k] }
        elseif ($k -ieq 'Bytes Sent/sec') { $ntx = $ndata[$k] }
      }
      if ($nrx -and $ntx) {
        if (($keep.Count -eq 0) -or (($now - $keepAt) -gt 30000)) {
          $keep = @{}
          foreach ($k in $nrx.Keys) {
            if ($k -match 'Loopback|isatap|Teredo|Pseudo|Bluetooth|Wi-Fi Direct|vEthernet|Kernel Debug') { continue }
            $keep[$k] = $true
            if ($k -match 'Wi-Fi|WLAN|Wireless|802\.11') { $wifi = $true }
          }
          $keepAt = $now
        }
        $el = 0.0
        if ($netTicks -gt 0) { $el = [double]($ticks - $netTicks) / 10000000.0 }
        foreach ($k in $keep.Keys) {
          $rv = [double]$nrx[$k].RawValue
          $wv2 = [double]$ntx[$k].RawValue
          if ($el -gt 0) {
            if ($rxPrev.ContainsKey($k)) { $d = ($rv - [double]$rxPrev[$k]) / $el; if ($d -gt 0) { $rx += $d } }
            if ($txPrev.ContainsKey($k)) { $d = ($wv2 - [double]$txPrev[$k]) / $el; if ($d -gt 0) { $tx += $d } }
          }
          $rxPrev[$k] = $rv
          $txPrev[$k] = $wv2
        }
        $netTicks = $ticks
        $netOk = $true
        if (-not $wifi) {
          foreach ($k in $keep.Keys) { if ($k -match 'Wi-Fi|WLAN|Wireless|802\.11') { $wifi = $true; break } }
        }
      }
    } catch { $netOk = $false }
  }
  if (-not $netOk) {
    $nics = Get-CimInstance -ClassName Win32_PerfFormattedData_Tcpip_NetworkInterface
    foreach ($nic in $nics) {
      $name = [string]$nic.Name
      if ($name -match 'Loopback|isatap|Teredo|Pseudo|Bluetooth|Wi-Fi Direct|vEthernet|Kernel Debug') { continue }
      $rx += [double]$nic.BytesReceivedPersec
      $tx += [double]$nic.BytesSentPersec
      if ($name -match 'Wi-Fi|WLAN|Wireless|802\.11') { $wifi = $true }
    }
  }
  $wvOut = 'false'
  if ($wifi) { $wvOut = 'true' }
  '{"k":"i","t":' + $now + ',"dr":' + $dr.ToString('F0', $inv) + ',"dw":' + $dw.ToString('F0', $inv) + ',"rx":' + $rx.ToString('F0', $inv) + ',"tx":' + $tx.ToString('F0', $inv) + ',"wifi":' + $wvOut + '}'

  # ---- 电池 / 电源 ----
  $b = Get-CimInstance -Namespace root\wmi -ClassName BatteryStatus | Select-Object -First 1
  if (($now - $fullAt) -gt 60000) {
    $f = Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity | Select-Object -First 1
    if ($f) { $full = [int]$f.FullChargedCapacity; $fullAt = $now }
  }
  if (($now - $brightAt) -gt 5000) {
    $m = Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBrightness | Select-Object -First 1
    if ($m) { $bright = [int]$m.CurrentBrightness; $brightAt = $now }
  }
  [ordered]@{
    k = 'b';
    t = $now;
    online = [int][bool]$b.PowerOnline;
    charging = [int][bool]$b.Charging;
    discharging = [int][bool]$b.Discharging;
    voltage = [int]$b.Voltage;
    discharge = [int]$b.DischargeRate;
    charge = [int]$b.ChargeRate;
    remaining = [int]$b.RemainingCapacity;
    full = $full;
    brightness = $bright
  } | ConvertTo-Json -Compress

  # ---- 进程 CPU 时间（每 2s） ----
  if ($enableProc -eq 1 -and (($n % $procEvery) -eq 0)) {
    # GetProcesses + 逐个 Dispose：立即释放句柄，避免 .NET 终结器队列堆积拖高工作集
    $rows = New-Object System.Collections.Generic.List[string]
    foreach ($p in [System.Diagnostics.Process]::GetProcesses()) {
      try {
        $c = [double]$p.TotalProcessorTime.TotalSeconds
        if ($c -gt 0) {
          $m = [double]$p.WorkingSet64 / 1048576.0
          $n2 = [string]$p.ProcessName
          if (-not ($n2 -match '^[A-Za-z0-9_.\-+ ]+$')) { $n2 = 'b64:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($n2)) }
          $rows.Add('{"i":' + $p.Id + ',"n":"' + $n2 + '","c":' + $c.ToString('F3', $inv) + ',"m":' + $m.ToString('F1', $inv) + '}')
        }
      } catch { } finally { try { $p.Dispose() } catch { } }
    }
    '{"k":"p","t":' + $now + ',"p":[' + ($rows -join ',') + ']}'
  }

  # ---- GPU 利用率（每 25s） ----
  if ($enableGpu -eq 1 -and (($n % $gpuEvery) -eq 0)) {
    $agg = @{}
    $ok = $false
    if ($gpuCat) {
      try {
        $data = $gpuCat.ReadCategory()
        $col = $null
        foreach ($k in $data.Keys) { if ($k -ieq 'Utilization Percentage') { $col = $data[$k]; break } }
        if ($col) {
          $gt = [DateTime]::UtcNow.Ticks
          $elapsed = [double]($gt - $gpuPrevTicks)
          if ($gpuPrevTicks -gt 0 -and $elapsed -gt 0) {
            foreach ($inst in $col.Keys) {
              if ($inst -match '^pid_(\d+)_') {
                $key = [int]$Matches[1]
                $raw = [double]$col[$inst].RawValue
                if ($gpuPrev.ContainsKey($inst)) {
                  $d = $raw - [double]$gpuPrev[$inst]
                  if ($d -gt 0) { $agg[$key] = [double]$agg[$key] + 100.0 * $d / $elapsed }
                }
              }
            }
          }
          $gpuPrev = @{}
          foreach ($inst in $col.Keys) { $gpuPrev[$inst] = [double]$col[$inst].RawValue }
          $gpuPrevTicks = $gt
          $ok = $true
        }
      } catch { }
    }
    if (-not $ok) {
      try {
        $gs = Get-Counter '\GPU Engine(*)\Utilization Percentage' -MaxSamples 1 -ErrorAction Stop
        foreach ($x in $gs.CounterSamples) {
          $gn = [string]$x.InstanceName
          if ($gn -match '^pid_(\d+)_') {
            $key = [int]$Matches[1]
            $agg[$key] = [double]$agg[$key] + [double]$x.CookedValue
          }
        }
      } catch { }
    }
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($k in $agg.Keys) {
      $parts.Add('{"i":' + $k + ',"u":' + ([double]$agg[$k]).ToString('F1', $inv) + '}')
    }
    '{"k":"g","t":' + $now + ',"u":[' + ($parts -join ',') + ']}'
  }

  $n++
  if (($n % 10) -eq 0) { [System.GC]::Collect() }
  $sleep = $tickMs - $sw.ElapsedMilliseconds
  if ($sleep -gt 0) { Start-Sleep -Milliseconds $sleep }
}
`;
}

function normBattery(r) {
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

function normRapl(r) {
  if (!r || typeof r.t !== 'number') return null;
  if (r.unsupported) return { t: r.t, unsupported: true };
  const pkg = Number(r.pkg) / 1000;
  const pp0 = Number(r.pp0) / 1000;
  const pp1 = Number(r.pp1) / 1000;
  const dram = Number(r.dram) / 1000;
  if (!(pkg > 0)) return null;
  return {
    t: r.t,
    pkgW: Math.round(pkg * 100) / 100,
    pp0W: Math.round(pp0 * 100) / 100,
    pp1W: Math.round(pp1 * 100) / 100,
    dramW: Math.round(dram * 100) / 100,
  };
}

function normIo(r) {
  const t = Number(r.t);
  if (!Number.isFinite(t)) return null;
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  return {
    t,
    disk: { readBps: num(r.dr), writeBps: num(r.dw) },
    net: { rxBps: num(r.rx), txBps: num(r.tx), wifi: r.wifi === true },
  };
}

function normProcs(r) {
  if (!r || typeof r.t !== 'number' || !Array.isArray(r.p)) return null;
  const procs = [];
  for (const item of r.p) {
    const pid = Number(item.i);
    if (!Number.isFinite(pid)) continue;
    const rawName = String(item.n || '');
    let name = rawName;
    if (rawName.startsWith('b64:')) {
      try { name = Buffer.from(rawName.slice(4), 'base64').toString('utf8'); } catch { name = ''; }
    }
    procs.push({
      pid,
      name: name || 'unknown',
      cpuSec: Number(item.c) || 0,
      memMB: Number(item.m) || 0,
    });
  }
  return { t: r.t, procs };
}

function normGpu(r) {
  if (!r || typeof r.t !== 'number' || !Array.isArray(r.u)) return null;
  const util = new Map();
  for (const item of r.u) {
    const pid = Number(item.i);
    const u = Number(item.u);
    if (Number.isFinite(pid) && Number.isFinite(u) && u > 0) util.set(pid, u);
  }
  return { t: r.t, util };
}

class EngineStream extends EventEmitter {
  constructor({ intervalMs = 1000, perApp = false } = {}) {
    super();
    this.intervalMs = intervalMs;
    this.perApp = perApp;
    this.child = null;
    this.buffer = '';
    this.stopped = false;
    this.restartTimer = null;
    this.backoff = 1000;
    this.scriptLength = 0;
  }

  script() {
    return buildScript({ tickMs: this.intervalMs, perApp: this.perApp });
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
    this.scriptLength = enc.length;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.onData(chunk));
    child.stderr.on('data', () => { /* PowerShell 告警无关紧要 */ });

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
      let kind = null;
      let sample = null;
      try {
        switch (raw.k) {
          case 'b': kind = 'battery'; sample = normBattery(raw); break;
          case 'r': kind = 'rapl'; sample = normRapl(raw); break;
          case 'i': kind = 'io'; sample = normIo(raw); break;
          case 'p': kind = 'procs'; sample = normProcs(raw); break;
          case 'g': kind = 'gpu'; sample = normGpu(raw); break;
          default: break;
        }
      } catch { sample = null; }
      if (kind && sample) {
        this.backoff = 1000;
        this.emit(kind, sample);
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

module.exports = { EngineStream, buildScript };