'use strict';
/**
 * 进程 CPU 时间流：每 2 秒列出所有进程的累计 CPU 秒数。
 * Node 侧对相邻两次采样做差，得到各进程在采样窗口内的 CPU 时间，
 * 再按比例分摊实测功率。进程名以 Base64 输出，避免编码问题。
 */
const { LoopStream } = require('./loop-stream');

class ProcStream extends LoopStream {
  script() {
    const interval = Math.max(1000, this.intervalMs);
    return [
      "$ErrorActionPreference='SilentlyContinue';",
      'while ($true) {',
      '  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();',
      '  $rows = New-Object System.Collections.Generic.List[string];',
      '  foreach ($p in Get-Process) {',
      '    $c = 0.0;',
      '    try { $c = [double]$p.CPU } catch { $c = 0.0 }',
      '    $m = 0.0;',
      '    try { $m = [double]$p.WorkingSet64 / 1048576.0 } catch { $m = 0.0 }',
      "    $n = '';",
      '    try { $n = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$p.ProcessName)) } catch { $n = \'\' }',
      '    $rows.Add(\'{"i":\' + $p.Id + \',"n":"\' + $n + \'","c":\' + [math]::Round($c, 3) + \',"m":\' + [math]::Round($m, 1) + \'}\');',
      '  }',
      '  \'{"t":\' + $t + \',"p":[\' + ($rows -join \',\') + \']}\';',
      '  Start-Sleep -Milliseconds ' + interval + ';',
      '}',
    ].join('\n');
  }

  normalize(raw) {
    if (!raw || typeof raw.t !== 'number' || !Array.isArray(raw.p)) return null;
    const procs = [];
    for (const item of raw.p) {
      const pid = Number(item.i);
      if (!Number.isFinite(pid)) continue;
      let name = '';
      try { name = Buffer.from(String(item.n || ''), 'base64').toString('utf8'); } catch { name = ''; }
      procs.push({
        pid,
        name: name || 'unknown',
        cpuSec: Number(item.c) || 0,
        memMB: Number(item.m) || 0,
      });
    }
    return { t: raw.t, procs };
  }
}

module.exports = { ProcStream };
