'use strict';
/**
 * 机型探测：判断当前是台式机还是笔记本，并识别独立显卡型号（含 TDP）、
 * 显示器数量、CPU TDP。台式机的整机功耗模型需要这些信息才能把
 * 「独立显卡 + 主板/内存/硬盘 + 显示器 + 电源转换损耗」算进去。
 *
 * 探测来源只有 WMI（Win32_ComputerSystem / Win32_VideoController /
 * WmiMonitorID），普通用户权限即可，结果与 sysinfo 共用 5 分钟缓存。
 * 探测失败时返回 null，调用方退回原来的笔记本估算模型。
 */
const sysinfo = require('../sysinfo');

/** 显卡型号 → 典型功耗（W）。公称 TDP，用于满载估算，不是逐卡实测。 */
const GPU_TDP = [
  // AMD RDNA2 / RDNA3
  [/RX\s*7900\s*XTX/i, 355],
  [/RX\s*7900\s*XT/i, 315],
  [/RX\s*7800\s*XT/i, 263],
  [/RX\s*7700\s*XT/i, 245],
  [/RX\s*7600/i, 165],
  [/RX\s*6950\s*XT/i, 300],
  [/RX\s*6900\s*XT/i, 300],
  [/RX\s*6800\s*XT/i, 300],
  [/RX\s*6800/i, 250],
  [/RX\s*6750\s*XT/i, 250],
  [/RX\s*6700\s*XT/i, 230],
  [/RX\s*6700/i, 175],
  [/RX\s*6650\s*XT/i, 180],
  [/RX\s*6600\s*XT/i, 160],
  [/RX\s*6600/i, 132],
  [/RX\s*5700\s*XT/i, 225],
  [/RX\s*5700/i, 180],
  [/RX\s*580/i, 185],
  [/RX\s*570/i, 150],
  // NVIDIA
  [/RTX\s*4090/i, 450],
  [/RTX\s*4080/i, 320],
  [/RTX\s*4070\s*Ti/i, 285],
  [/RTX\s*4070/i, 200],
  [/RTX\s*4060\s*Ti/i, 160],
  [/RTX\s*4060/i, 115],
  [/RTX\s*3090/i, 350],
  [/RTX\s*3080/i, 320],
  [/RTX\s*3070/i, 220],
  [/RTX\s*3060\s*Ti/i, 200],
  [/RTX\s*3060/i, 170],
  [/RTX\s*2080/i, 250],
  [/RTX\s*2070/i, 185],
  [/RTX\s*2060/i, 160],
  [/GTX\s*1660/i, 120],
  [/GTX\s*1080/i, 180],
  [/GTX\s*1060/i, 120],
  // Intel Arc
  [/Arc\s*A770/i, 225],
  [/Arc\s*A750/i, 225],
  [/Arc\s*A580/i, 185],
];

/** 核显（而非独立显卡）的名字特征。 */
const IGPU_RE = /(UHD|HD Graphics|Iris|Radeon\(TM\) Graphics|Radeon Graphics|Vega\s*\d+|Radeon\s+\d+M?\s*Graphics|Graphics\s+\d{3})/i;

/** 只有名字里带这些厂商/品牌特征的才算真显卡，避免把虚拟显示器适配器当成独显。 */
const GPU_BRAND_RE = /(NVIDIA|AMD|Radeon|GeForce|RTX|GTX|Quadro|Arc\s*A\d{3}|Intel.*(Arc|Iris|UHD|Graphics))/i;

const FALLBACK_GPU_TDP = 150;

function gpuTdpW(name) {
  const n = String(name || '');
  for (const [re, w] of GPU_TDP) {
    if (re.test(n)) return w;
  }
  return FALLBACK_GPU_TDP;
}

function isDiscreteGpu(name) {
  const n = String(name || '').trim();
  if (!n) return false;
  return !IGPU_RE.test(n);
}

/**
 * CPU 的持续功耗（PL1 量级）。只在 RAPL 读不到时用于估算，
 * 以及计算环形仪表量程，取公称值即可。
 */
function cpuTdpW(name) {
  const n = String(name || '');
  if (/Ryzen\s*[3579]\s*\d{4}\s*X3D/i.test(n)) return 120;
  if (/Ryzen\s*[3579]\s*\d{4}\s*X/i.test(n)) return 105;
  if (/Ryzen\s*[3579]/i.test(n)) return 65;
  // Intel：T = 35W 节能版，K/KF = 125W 不锁频，H/HX = 移动版，其余桌面 U 系列按 65W
  if (/i[3579]-\d{4,5}[A-Z]*T\b/i.test(n)) return 35;
  if (/i[3579]-\d{4,5}[A-Z]*H(X)?\b/i.test(n)) return 45;
  if (/i[3579]-\d{4,5}[A-Z]*K(F)?\b/i.test(n)) return 125;
  if (/i[3579]-\d{4,5}/i.test(n)) return 65;
  return 65;
}

/**
 * @returns {Promise<null|{desktop:boolean, pcSystemType:number|null, batteryPresent:boolean,
 *   cpuName:string, cpuTdpW:number, gpuName:string, gpuTdpW:number, discreteGpu:boolean,
 *   monitors:number, detectedAt:number}>}
 */
async function detect() {
  let info = null;
  try { info = await sysinfo.collect(false); } catch { info = null; }
  if (!info) return null;

  const pcSystemType = info.system ? info.system.pcSystemType : null;
  const batteryPresent = !!(info.battery && info.battery.present);
  // PCSystemType：1 台式机 / 3 工作站 / 4-7 服务器；2 笔记本；8、9 平板。
  // 有电池的一律按笔记本处理，避免个别整机的 WMI 字段不准。
  let desktop;
  if (batteryPresent) desktop = false;
  else if (pcSystemType === 1 || pcSystemType === 3) desktop = true;
  else if (pcSystemType === 2 || pcSystemType === 8 || pcSystemType === 9) desktop = false;
  else desktop = !batteryPresent;

  const gpus = (info.gpus || []).map((g) => String(g.name || '').trim()).filter(Boolean);
  const realGpus = gpus.filter((g) => GPU_BRAND_RE.test(g));
  const discrete = realGpus.filter(isDiscreteGpu);
  const gpuName = discrete[0] || realGpus[0] || '';

  const cpuName = info.cpu ? String(info.cpu.name || '') : '';

  return {
    desktop,
    pcSystemType,
    batteryPresent,
    cpuName,
    cpuTdpW: cpuTdpW(cpuName),
    gpuName,
    gpuTdpW: isDiscreteGpu(gpuName) ? gpuTdpW(gpuName) : 0,
    discreteGpu: isDiscreteGpu(gpuName),
    monitors: Math.max(1, (info.monitors || []).length),
    detectedAt: Date.now(),
  };
}

module.exports = { detect, gpuTdpW, cpuTdpW, isDiscreteGpu };
