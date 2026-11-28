'use strict';
const fs = require('fs');
const path = require('path');

const SCHEMA_VERSION = 3;

const DEFAULTS = {
  schemaVersion: SCHEMA_VERSION,
  intervalMs: 2000,      // 采样间隔
  pricePerKwh: 0.55,     // 电价（每度）
  currency: '¥',         // 货币符号
  locale: 'zh-CN',       // 界面语言
  deviceProfile: 'auto', // 机型：auto 自动识别 / laptop 笔记本 / desktop 台式机
  cpuMaxW: 28,           // CPU 持续负载功率（估算模型）
  gpuMaxW: 12,           // 核显满载功率（估算模型）
  screenMaxW: 7,         // 屏幕 100% 亮度时的功耗
  baseW: 4.5,            // 笔记本平台基础功耗
  desktopBaseW: 18,      // 台式机平台基础功耗（主板 / 内存 / 硬盘 / 风扇）
  dGpuIdleW: 8,          // 独立显卡空闲功耗
  dGpuMaxW: 0,           // 独立显卡满载功耗；0 = 按显卡型号自动取 TDP
  monitorW: 30,          // 单台显示器功耗（插座侧）
  monitorCount: 0,       // 显示器数量；0 = 自动检测
  psuEfficiency: 88,     // 电源转换效率（%），DC → 插座侧 AC
  lhmEnabled: true,      // 自动探测 LibreHardwareMonitor
  lhmUrl: 'http://127.0.0.1:8085/data.json',
  perApp: true,          // 按进程归因
  keepDays: 90,          // 历史数据保留天数
  minimizeToTray: true,  // 关闭窗口时最小化到托盘
  alwaysOnTop: false,
  autostart: false,
  windowBounds: null,    // 上次退出时的窗口位置与尺寸
  windowMaximized: false,
};

/** 数值设置的合法区间：配置被改坏或 IPC 被直接调用时兜底，避免 0 秒采样、负电价等情况。 */
const RANGES = {
  intervalMs: [1000, 60000],
  pricePerKwh: [0, 50],
  cpuMaxW: [5, 500],
  gpuMaxW: [0, 200],
  screenMaxW: [0, 100],
  baseW: [0, 100],
  desktopBaseW: [0, 200],
  dGpuIdleW: [0, 100],
  dGpuMaxW: [0, 600],
  monitorW: [0, 200],
  monitorCount: [0, 8],
  psuEfficiency: [50, 100],
  keepDays: [1, 3650],
};

const DEVICE_PROFILES = ['auto', 'laptop', 'desktop'];

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

function normalizeLocale(value) {
  const s = String(value || '').toLowerCase();
  if (s.startsWith('zh')) return 'zh-CN';
  if (s.startsWith('en')) return 'en-US';
  return null;
}

/** 窗口位置允许为负（多显示器布局），但需要是合理范围内的整数。 */
function sanitizeBounds(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const width = Number(value.width);
  const height = Number(value.height);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 640 || height < 480) return null;
  return {
    x: Math.round(clamp(x, -32000, 32000)),
    y: Math.round(clamp(y, -32000, 32000)),
    width: Math.round(clamp(width, 640, 10000)),
    height: Math.round(clamp(height, 480, 10000)),
  };
}

class Settings {
  constructor(file) {
    this.file = file;
    this.values = { ...DEFAULTS };
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.values = { ...DEFAULTS, ...sanitize(raw) };
    } catch {
      this.values = { ...DEFAULTS };
    }
    this.values.schemaVersion = SCHEMA_VERSION;
    return this.values;
  }

  get() {
    return { ...this.values };
  }

  update(patch) {
    this.values = { ...this.values, ...sanitize(patch || {}) };
    this.values.schemaVersion = SCHEMA_VERSION;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.values, null, 2));
    } catch (err) {
      console.error('保存设置失败:', err.message);
    }
    return this.get();
  }
}

function sanitize(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!(key in DEFAULTS)) continue;
    const def = DEFAULTS[key];

    if (key === 'schemaVersion') continue;
    if (key === 'windowBounds') {
      const bounds = sanitizeBounds(value);
      if (bounds) out[key] = bounds;
      continue;
    }

    if (typeof def === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n)) continue;
      const range = RANGES[key];
      const clamped = range ? clamp(n, range[0], range[1]) : n;
      // 采样间隔、保留天数、显示器数量必须是整数。
      out[key] = (key === 'intervalMs' || key === 'keepDays' || key === 'monitorCount')
        ? Math.round(clamped)
        : clamped;
    } else if (typeof def === 'boolean') {
      out[key] = Boolean(value);
    } else if (typeof def === 'string') {
      if (typeof value !== 'string') continue;
      const s = value.trim();
      if (key === 'locale') {
        const locale = normalizeLocale(s);
        if (locale) out[key] = locale;
        continue;
      }
      if (key === 'deviceProfile') {
        if (DEVICE_PROFILES.includes(s)) out[key] = s;
        continue;
      }
      if (key === 'currency') {
        out[key] = Array.from(s).slice(0, 3).join('');
        continue;
      }
      if (key === 'lhmUrl') {
        try {
          const url = new URL(s);
          if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
        } catch {
          continue;
        }
        out[key] = s.slice(0, 300);
        continue;
      }
      out[key] = s.slice(0, 128);
    }
  }
  return out;
}

module.exports = { Settings, DEFAULTS, SCHEMA_VERSION, RANGES, DEVICE_PROFILES };
