'use strict';
/**
 * RAPL 实测数据流（无需管理员）。
 *
 * Windows 自带「Energy Meter」性能计数器，暴露 Intel RAPL 的能量计量：
 *   \Energy Meter(rapl_package0_pkg)\Power   封装功率（毫瓦）
 *   \Energy Meter(rapl_package0_pp0)\Power   核心（CPU 核）功率
 *   \Energy Meter(rapl_package0_pp1)\Power   核显（GT）功率
 *   \Energy Meter(rapl_package0_dram)\Power  内存控制器功率
 * 计数器由操作系统的 energy meter 驱动提供，普通用户即可读取，
 * 相比装内核驱动读 MSR 更安全。
 */
const { LoopStream } = require('./loop-stream');

class RaplStream extends LoopStream {
  script() {
    return [
      "$ErrorActionPreference='SilentlyContinue';",
      'while ($true) {',
      '  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();',
      "  try {",
      "    $s = Get-Counter '\\Energy Meter(*)\\Power' -MaxSamples 1 -ErrorAction Stop;",
      '    $pkg = 0.0; $pp0 = 0.0; $pp1 = 0.0; $dram = 0.0; $found = $false;',
      '    foreach ($x in $s.CounterSamples) {',
      '      $n = [string]$x.InstanceName;',
      "      if ($n -like '*_pkg*') { $pkg += [double]$x.CookedValue; $found = $true }",
      "      elseif ($n -like '*_pp0*') { $pp0 += [double]$x.CookedValue }",
      "      elseif ($n -like '*_pp1*') { $pp1 += [double]$x.CookedValue }",
      "      elseif ($n -like '*_dram*') { $dram += [double]$x.CookedValue }",
      '    }',
      '    if ($found) {',
      '      \'{"t":\' + $t + \',"pkg":\' + [math]::Round($pkg, 1) + \',"pp0":\' + [math]::Round($pp0, 1) + \',"pp1":\' + [math]::Round($pp1, 1) + \',"dram":\' + [math]::Round($dram, 1) + \'}\'',
      '    } else {',
      '      \'{"t":\' + $t + \',"unsupported":1}\'',
      '    }',
      '  } catch {',
      '    \'{"t":\' + $t + \',"unsupported":1}\'',
      '  }',
      '  Start-Sleep -Milliseconds 300;',
      '}',
    ].join('\n');
  }

  normalize(raw) {
    if (!raw || typeof raw.t !== 'number') return null;
    if (raw.unsupported) return { t: raw.t, unsupported: true };
    const pkg = Number(raw.pkg) / 1000;
    const pp0 = Number(raw.pp0) / 1000;
    const pp1 = Number(raw.pp1) / 1000;
    const dram = Number(raw.dram) / 1000;
    if (!(pkg > 0)) return null; // 第一个采样窗口可能还没算出速率
    return {
      t: raw.t,
      pkgW: Math.round(pkg * 100) / 100,
      pp0W: Math.round(pp0 * 100) / 100,
      pp1W: Math.round(pp1 * 100) / 100,
      dramW: Math.round(dram * 100) / 100,
    };
  }
}

module.exports = { RaplStream };
