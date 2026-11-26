'use strict';
/**
 * 按进程归因：把实测/估算的 CPU、GPU 功率按各进程的占用比例分摊。
 *
 * 这不是逐进程实测，而是「总量实测 + 占用比例分摊」，和任务管理器
 * 里“电源使用情况”的思路一致。CPU 用相邻两次采样的 CPU 时间差，
 * GPU 用 GPU Engine 计数器的利用率。
 */

class Attribution {
  constructor({ alpha = 0.45, keepMs = 25000, maxApps = 8 } = {}) {
    this.alpha = alpha;
    this.keepMs = keepMs;
    this.maxApps = maxApps;
    this.prev = new Map();      // pid -> { cpuSec, name }
    this.smoothed = new Map();  // pid -> { name, cpuW, gpuW, seenAt }
    this.lastGpu = null;
  }

  reset() {
    this.prev.clear();
    this.smoothed.clear();
    this.lastGpu = null;
  }

  /**
   * @param {object} input
   * @param {number} input.t            当前时间戳
   * @param {Array}  input.procs        [{ pid, name, cpuSec }]
   * @param {Map|null} input.gpuUtil    pid -> 利用率
   * @param {number} input.cpuW         可分摊的 CPU 功率（瓦）
   * @param {number|null} input.gpuW    可分摊的 GPU 功率（瓦）
   */
  update({ t, procs, gpuUtil, cpuW, gpuW }) {
    if (!Array.isArray(procs) || !procs.length) return null;

    const deltas = new Map();
    let totalDelta = 0;
    const seen = new Set();

    for (const p of procs) {
      seen.add(p.pid);
      const prev = this.prev.get(p.pid);
      if (prev) {
        const d = p.cpuSec - prev.cpuSec;
        if (d > 0 && d < 60 * 60) {
          deltas.set(p.pid, d);
          totalDelta += d;
        }
      }
      this.prev.set(p.pid, { cpuSec: p.cpuSec, name: p.name });
    }

    const gpuShares = new Map();
    let totalGpu = 0;
    if (gpuUtil && gpuUtil.size) {
      for (const p of procs) {
        const u = gpuUtil.get(p.pid);
        if (u > 0) {
          gpuShares.set(p.pid, u);
          totalGpu += u;
        }
      }
    }

    const cpuPower = Math.max(0, Number(cpuW) || 0);
    const gpuPower = Math.max(0, Number(gpuW) || 0);

    for (const p of procs) {
      const rawCpu = totalDelta > 0.02 && deltas.has(p.pid)
        ? cpuPower * (deltas.get(p.pid) / totalDelta)
        : 0;
      const rawGpu = totalGpu > 0 && gpuShares.has(p.pid)
        ? gpuPower * (gpuShares.get(p.pid) / totalGpu)
        : 0;
      const prev = this.smoothed.get(p.pid);
      if (!prev) {
        if (rawCpu + rawGpu <= 0) continue;
        this.smoothed.set(p.pid, { name: p.name, cpuW: rawCpu, gpuW: rawGpu, seenAt: t });
      } else {
        prev.cpuW += (rawCpu - prev.cpuW) * this.alpha;
        prev.gpuW += (rawGpu - prev.gpuW) * this.alpha;
        prev.name = p.name;
        prev.seenAt = t;
      }
    }

    for (const [pid, entry] of this.smoothed) {
      if (t - entry.seenAt > this.keepMs) this.smoothed.delete(pid);
    }
    for (const [pid, entry] of this.prev) {
      if (!seen.has(pid) && t - (entry.seenAt || 0) > 120000) this.prev.delete(pid);
    }

    const byName = new Map();
    let appsW = 0;
    for (const entry of this.smoothed.values()) {
      const w = entry.cpuW + entry.gpuW;
      if (w < 0.02) continue;
      let row = byName.get(entry.name);
      if (!row) {
        row = { name: entry.name, cpuW: 0, gpuW: 0, count: 0 };
        byName.set(entry.name, row);
      }
      row.cpuW += entry.cpuW;
      row.gpuW += entry.gpuW;
      row.count += 1;
      appsW += w;
    }

    const rows = [...byName.values()]
      .map((r) => ({
        name: r.name,
        cpuW: Math.round(r.cpuW * 100) / 100,
        gpuW: Math.round(r.gpuW * 100) / 100,
        w: Math.round((r.cpuW + r.gpuW) * 100) / 100,
        count: r.count,
      }))
      .sort((a, b) => b.w - a.w);

    const apps = rows.slice(0, this.maxApps);
    if (rows.length > this.maxApps) {
      const rest = rows.slice(this.maxApps).reduce((acc, r) => {
        acc.cpuW += r.cpuW; acc.gpuW += r.gpuW; acc.w += r.w;
        return acc;
      }, { cpuW: 0, gpuW: 0, w: 0 });
      if (rest.w > 0.02) {
        apps.push({
          name: null,
          other: true,
          cpuW: Math.round(rest.cpuW * 100) / 100,
          gpuW: Math.round(rest.gpuW * 100) / 100,
          w: Math.round(rest.w * 100) / 100,
          count: rows.length - this.maxApps,
        });
      }
    }

    return {
      apps,
      appsW: Math.round(appsW * 100) / 100,
      gpuTotalW: Math.round(gpuPower * 100) / 100,
    };
  }
}

module.exports = { Attribution };
