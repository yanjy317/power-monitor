'use strict';
/**
 * 每进程 GPU 占用流（Windows GPU Engine 性能计数器）。
 *
 * 计数器实例名形如 pid_1234_luid_0x..._engtype_3D，按 pid 汇总各引擎利用率。
 * 计数器枚举比较慢（本机 700+ 实例，单次约 5 秒），因此用较长间隔采样，
 * 只用于把核显功耗按占用比例分给进程，不参与整机功率计算。
 */
const { LoopStream } = require('./loop-stream');

class GpuStream extends LoopStream {
  script() {
    const interval = Math.max(5000, this.intervalMs || 25000);
    return [
      '$ErrorActionPreference="SilentlyContinue";',
      'while ($true) {',
      '  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();',
      '  $agg = @{};',
      '  try {',
      "    $s = Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -MaxSamples 1 -ErrorAction Stop;",
      '    foreach ($x in $s.CounterSamples) {',
      '      $n = [string]$x.InstanceName;',
      "      if ($n -match '^pid_(\\d+)_') {",
      '        $key = [int]$Matches[1];',
      '        $agg[$key] = [double]$agg[$key] + [double]$x.CookedValue;',
      '      }',
      '    }',
      '  } catch { }',
      '  $parts = New-Object System.Collections.Generic.List[string];',
      '  foreach ($k in $agg.Keys) {',
      '    $parts.Add(\'{"i":\' + $k + \',"u":\' + [math]::Round([double]$agg[$k], 1) + \'}\');',
      '  }',
      '  \'{"t":\' + $t + \',"u":[\' + ($parts -join \',\') + \']}\';',
      '  Start-Sleep -Milliseconds ' + interval + ';',
      '}',
    ].join('\n');
  }

  normalize(raw) {
    if (!raw || typeof raw.t !== 'number' || !Array.isArray(raw.u)) return null;
    const util = new Map();
    for (const item of raw.u) {
      const pid = Number(item.i);
      const u = Number(item.u);
      if (Number.isFinite(pid) && Number.isFinite(u) && u > 0) util.set(pid, u);
    }
    return { t: raw.t, util };
  }
}

module.exports = { GpuStream };
