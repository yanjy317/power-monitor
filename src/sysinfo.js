'use strict';
/**
 * 电脑硬件 / 系统信息采集（只读，一次性查询，结果缓存）。
 * 全部字段来自 WMI，普通用户权限即可读取；显示器分辨率由主进程用 Electron screen 补充。
 */
const { spawn } = require('child_process');
const os = require('os');

const SCRIPT = [
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "$ErrorActionPreference = 'SilentlyContinue'",
  "function Decode($arr) { if (-not $arr) { return '' }; $s = ''; foreach ($ch in $arr) { if ($ch -eq 0) { break }; $s += [char]$ch }; return $s }",
  "$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed",
  "$gpus = @(Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion)",
  "$cs = Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory, Manufacturer, Model, PCSystemType",
  "$os = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber",
  "$pf = Get-CimInstance Win32_PageFileUsage | Select-Object -First 1 AllocatedBaseSize",
  "$disks = @(Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | Select-Object DeviceID, VolumeName, Size, FreeSpace)",
  "$batt = Get-CimInstance Win32_Battery | Select-Object -First 1 Name, Chemistry",
  "$full = Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity | Select-Object -First 1 FullChargedCapacity",
  "$static = Get-CimInstance -Namespace root\\wmi -ClassName BatteryStaticData | Select-Object -First 1 DesignedCapacity",
  "$cycles = Get-CimInstance -Namespace root\\wmi -ClassName BatteryCycleCount | Select-Object -First 1 CycleCount",
  "$modeMap = @{}; Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorListedSupportedSourceModes | ForEach-Object { $mi = $_; $modeMap[$mi.InstanceName] = (@($mi.MonitorSourceModes | ForEach-Object { \"$($_.HorizontalActivePixels)x$($_.VerticalActivePixels)\" }) -join ',') }",
  "$mons = @(Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID | ForEach-Object { [pscustomobject]@{ name = (Decode $_.UserFriendlyName); mfg = (Decode $_.ManufacturerName); year = $_.YearOfManufacture; instance = $_.InstanceName; modes = $modeMap[$_.InstanceName] } })",
  "$res = [pscustomobject]@{ cpu = $cpu; gpus = $gpus; cs = $cs; os = $os; pageFileMb = $pf.AllocatedBaseSize; disks = $disks; batteryName = $batt.Name; chemistry = $batt.Chemistry; fullMw = $full.FullChargedCapacity; designedMw = $static.DesignedCapacity; cycles = $cycles.CycleCount; monitors = $mons }",
  "$res | ConvertTo-Json -Depth 5 -Compress",
].join("\r\n");

const VIRTUAL_GPU = /virtual|remote|basic render|mirror|indirect|warp/i;

let cache = null;
let cacheAt = 0;
let inflight = null;
const TTL = 5 * 60 * 1000;

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function runPowerShell() {
  return new Promise((resolve) => {
    const enc = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    let out = '';
    let done = false;
    const finish = (raw) => {
      if (done) return;
      done = true;
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
      resolve(parsed);
    };
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(out.trim());
    }, 20000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', () => { clearTimeout(timer); finish(out.trim()); });
    child.on('exit', () => { clearTimeout(timer); finish(out.trim()); });
  });
}

function normalize(raw) {
  if (!raw) return null;
  const cpu = raw.cpu || {};
  const cs = raw.cs || {};
  const osInfo = raw.os || {};
  const gpus = (raw.gpus || [])
    .map((g) => ({ name: String(g.Name || '').trim(), driver: String(g.DriverVersion || '').trim() }))
    .filter((g) => g.name && !VIRTUAL_GPU.test(g.name));
  const disks = (raw.disks || [])
    .map((d) => ({
      letter: String(d.DeviceID || '').replace(/:$/, ''),
      label: String(d.VolumeName || '').trim(),
      totalBytes: toNumber(d.Size),
      freeBytes: toNumber(d.FreeSpace),
    }))
    .filter((d) => d.totalBytes);
  const fullMw = toNumber(raw.fullMw);
  const designedMw = toNumber(raw.designedMw);
  const cycles = toNumber(raw.cycles);
  return {
    cpu: {
      name: String(cpu.Name || '').trim() || 'CPU',
      cores: toNumber(cpu.NumberOfCores),
      threads: toNumber(cpu.NumberOfLogicalProcessors),
      baseMhz: toNumber(cpu.MaxClockSpeed),
    },
    gpus,
    memory: {
      totalBytes: toNumber(cs.TotalPhysicalMemory),
      pageFileBytes: toNumber(raw.pageFileMb) ? toNumber(raw.pageFileMb) * 1024 * 1024 : null,
    },
    system: {
      osName: cleanOsName(osInfo.Caption),
      osVersion: String(osInfo.Version || ''),
      build: String(osInfo.BuildNumber || ''),
      hostname: os.hostname(),
      manufacturer: String(cs.Manufacturer || '').trim(),
      model: String(cs.Model || '').trim(),
      // Win32_ComputerSystem.PCSystemType：1 = 台式机，2 = 笔记本，3 = 工作站 …
      pcSystemType: toNumber(cs.PCSystemType),
      arch: os.arch(),
    },
    disks,
    battery: {
      present: !!(raw.batteryName || fullMw),
      name: String(raw.batteryName || '').trim(),
      chemistry: String(raw.chemistry || '').trim(),
      fullWh: fullMw ? fullMw / 1000 : null,
      designedWh: designedMw ? designedMw / 1000 : null,
      cycles,
    },
    monitors: (raw.monitors || []).map((m) => {
      const instance = String(m.instance || '');
      const parts = instance.split(String.fromCharCode(92));
      return {
        name: String(m.name || '').trim(),
        manufacturer: String(m.mfg || '').trim(),
        year: toNumber(m.year),
        code: parts[1] || '',
        instance,
        modes: String(m.modes || '').split(',').filter(Boolean),
      };
    }),
  };
}

/** Win32_OperatingSystem.Caption 常带「Microsoft 」前缀，界面上不需要。 */
function cleanOsName(caption) {
  return String(caption || '').replace(/^Microsoft\s+/i, '').trim();
}

async function collect(force) {
  const now = Date.now();
  if (!force && cache && now - cacheAt < TTL) return cache;
  if (inflight) return inflight;
  inflight = runPowerShell().then((raw) => {
    inflight = null;
    const info = normalize(raw);
    if (info) {
      cache = info;
      cacheAt = Date.now();
    }
    return info || cache;
  });
  return inflight;
}

module.exports = { collect };
