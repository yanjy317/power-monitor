'use strict';
/**
 * 磁盘与网络吞吐数据流。
 *
 * 数据来自 Windows 性能计数器（Win32_PerfFormattedData_*，普通用户可读，无需驱动）：
 *   - 磁盘：Win32_PerfFormattedData_PerfDisk_PhysicalDisk 的 _Total 实例
 *           （DiskReadBytesPersec / DiskWriteBytesPersec），
 *           取不到时退回 PerfDisk_LogicalDisk。
 *   - 网络：Win32_PerfFormattedData_Tcpip_NetworkInterface，汇总所有物理网卡，
 *           过滤回环 / 隧道 / 虚拟网卡，避免重复计数。
 *
 * 输出：{ t, dr, dw, rx, tx, wifi }
 */
const { LoopStream } = require('./loop-stream');

class IoStream extends LoopStream {
  constructor({ intervalMs = 1000 } = {}) {
    super({ intervalMs: Math.max(1000, intervalMs) });
  }

  script() {
    // 数字一律用 InvariantCulture 格式化，避免非英文区域设置下小数逗号破坏 JSON。
    return `
$ErrorActionPreference = 'SilentlyContinue'
$inv = [Globalization.CultureInfo]::InvariantCulture
while ($true) {
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $dr = [double]0
  $dw = [double]0
  $disk = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -eq '_Total' }
  if (-not $disk) {
    $disk = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfDisk_LogicalDisk | Where-Object { $_.Name -eq '_Total' }
  }
  if ($disk) {
    $dr = [double]$disk.DiskReadBytesPersec
    $dw = [double]$disk.DiskWriteBytesPersec
  }
  $rx = [double]0
  $tx = [double]0
  $wifi = $false
  $nics = Get-CimInstance -ClassName Win32_PerfFormattedData_Tcpip_NetworkInterface
  foreach ($nic in $nics) {
    $name = [string]$nic.Name
    if ($name -match 'Loopback|isatap|Teredo|Pseudo|Bluetooth|Wi-Fi Direct|vEthernet|Kernel Debug') { continue }
    $rx += [double]$nic.BytesReceivedPersec
    $tx += [double]$nic.BytesSentPersec
    if ($name -match 'Wi-Fi|WLAN|Wireless|802\\.11') { $wifi = $true }
  }
  $wv = 'false'
  if ($wifi) { $wv = 'true' }
  '{"t":' + $t + ',"dr":' + $dr.ToString('F0', $inv) + ',"dw":' + $dw.ToString('F0', $inv) + ',"rx":' + $rx.ToString('F0', $inv) + ',"tx":' + $tx.ToString('F0', $inv) + ',"wifi":' + $wv + '}'
  Start-Sleep -Milliseconds ${this.intervalMs}
}
`;
  }

  normalize(raw) {
    const t = Number(raw.t);
    if (!Number.isFinite(t)) return null;
    const num = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    return {
      t,
      disk: { readBps: num(raw.dr), writeBps: num(raw.dw) },
      net: { rxBps: num(raw.rx), txBps: num(raw.tx), wifi: raw.wifi === true },
    };
  }
}

module.exports = { IoStream };
