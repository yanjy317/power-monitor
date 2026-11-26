'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  intervalMs: 2000,      // 采样间隔
  pricePerKwh: 0.55,     // 电价（每度）
  currency: '¥',         // 货币符号
  locale: 'zh-CN',       // 界面语言
  cpuMaxW: 28,           // CPU 持续负载功率（估算模型）
  gpuMaxW: 12,           // 核显满载功率（估算模型）
  screenMaxW: 7,         // 屏幕 100% 亮度时的功耗
  baseW: 4.5,            // 平台基础功耗
  lhmEnabled: true,      // 自动探测 LibreHardwareMonitor
  lhmUrl: 'http://127.0.0.1:8085/data.json',
  perApp: true,          // 按进程归因
  keepDays: 90,          // 历史数据保留天数
  minimizeToTray: true,  // 关闭窗口时最小化到托盘
  alwaysOnTop: false,
  autostart: false,
};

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
    return this.values;
  }

  get() {
    return { ...this.values };
  }

  update(patch) {
    this.values = { ...this.values, ...sanitize(patch || {}) };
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
    if (typeof DEFAULTS[key] === 'number') {
      const n = Number(value);
      if (Number.isFinite(n)) out[key] = n;
    } else if (typeof DEFAULTS[key] === 'boolean') {
      out[key] = Boolean(value);
    } else if (typeof DEFAULTS[key] === 'string') {
      if (typeof value === 'string') out[key] = value.trim().slice(0, 128);
    }
  }
  return out;
}

module.exports = { Settings, DEFAULTS };
