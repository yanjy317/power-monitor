'use strict';
/**
 * 功耗估算模型。
 *
 * 电池放电时整机功耗可以被直接测到；插电时 Windows 不公开整机功率，
 * 因此这里用「CPU 模型 + 屏幕模型 + 平台基础功耗」给出可解释的估算值。
 * 如果本机运行了 LibreHardwareMonitor，则会用 CPU Package 的真实读数替换 CPU 模型。
 */

const DEFAULT_MODEL = {
  cpuIdleW: 3.0,   // CPU 空闲时的封装功耗
  cpuMaxW: 28.0,   // CPU 持续负载功耗（Meteor Lake-H 的 PL1 量级）
  screenBaseW: 0.4,
  screenMaxW: 7.0, // 屏幕 100% 亮度时的额外功耗
  baseW: 4.5,      // 内存 / 硬盘 / 无线网卡 / 芯片组的平台功耗
};

/**
 * 磁盘与网络功耗模型：按吞吐量线性插值，属于估算（不是硬件实测）。
 * 平台基础功耗 baseW 已包含存储/网卡的待机部分，所以这里只计算「超出待机」的增量：
 * 计算整机功耗时用 baseW - diskIdleW - netIdleW 作为平台部分，避免重复计数。
 */
const DEFAULT_IO_MODEL = {
  diskIdleW: 0.25,
  diskMaxW: 6.0,      // NVMe 满载写入量级
  diskRefMBps: 300,   // 达到满载估算的等效吞吐（读 MB/s，写按 1.5 倍计权）
  diskWriteFactor: 1.5,
  netWifiIdleW: 0.9,
  netWifiMaxW: 4.0,
  netWifiRefMBps: 60,
  netWiredIdleW: 0.5,
  netWiredMaxW: 2.5,
  netWiredRefMBps: 500,
};

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * @param {object} input
 * @param {number} input.cpuUtil   0..1 的 CPU 使用率
 * @param {number} input.brightness 0..100 的屏幕亮度
 * @param {number|null} input.cpuPackageW LibreHardwareMonitor 的 CPU 封装功率（瓦）
 * @param {object} model 模型参数
 */
function estimate(input, model = DEFAULT_MODEL) {
  const cfg = { ...DEFAULT_MODEL, ...model };
  const util = clamp(Number(input.cpuUtil) || 0, 0, 1);
  const brightness = clamp(Number(input.brightness) || 0, 0, 100);

  const cpuModelW = cfg.cpuIdleW + Math.pow(util, 1.25) * Math.max(0, cfg.cpuMaxW - cfg.cpuIdleW);
  const cpuW = Number.isFinite(input.cpuPackageW)
    ? clamp(input.cpuPackageW, 1, cfg.cpuMaxW * 1.8)
    : cpuModelW;

  const screenW = cfg.screenBaseW + (brightness / 100) * cfg.screenMaxW;
  const total = cpuW + screenW + cfg.baseW;

  return {
    watts: Math.round(total * 10) / 10,
    parts: {
      cpu: Math.round(cpuW * 10) / 10,
      screen: Math.round(screenW * 10) / 10,
      base: cfg.baseW,
      cpuSource: Number.isFinite(input.cpuPackageW) ? 'sensor' : 'model',
    },
  };
}

/**
 * @param {{disk?:{readBps:number,writeBps:number}, net?:{rxBps:number,txBps:number,wifi:boolean}}} io
 * @param {object} model
 */
function estimateIo(io, model = DEFAULT_IO_MODEL) {
  const cfg = { ...DEFAULT_IO_MODEL, ...model };
  const toMB = (bps) => (Number.isFinite(bps) ? Math.max(0, bps) : 0) / (1024 * 1024);
  const disk = (io && io.disk) || {};
  const net = (io && io.net) || {};

  const diskMBps = toMB(disk.readBps) + cfg.diskWriteFactor * toMB(disk.writeBps);
  const diskLoad = clamp(diskMBps / cfg.diskRefMBps, 0, 1);
  const diskW = cfg.diskIdleW + diskLoad * (cfg.diskMaxW - cfg.diskIdleW);

  const wifi = !!net.wifi;
  const netIdleW = wifi ? cfg.netWifiIdleW : cfg.netWiredIdleW;
  const netMaxW = wifi ? cfg.netWifiMaxW : cfg.netWiredMaxW;
  const netRefMBps = wifi ? cfg.netWifiRefMBps : cfg.netWiredRefMBps;
  const netMBps = toMB(net.rxBps) + toMB(net.txBps);
  const netLoad = clamp(netMBps / netRefMBps, 0, 1);
  const netW = netIdleW + netLoad * (netMaxW - netIdleW);

  return {
    diskW: Math.round(diskW * 100) / 100,
    netW: Math.round(netW * 100) / 100,
    diskIdleW: cfg.diskIdleW,
    netIdleW,
    diskLoad: Math.round(diskLoad * 1000) / 1000,
    netLoad: Math.round(netLoad * 1000) / 1000,
  };
}

module.exports = { estimate, estimateIo, DEFAULT_MODEL, DEFAULT_IO_MODEL };
