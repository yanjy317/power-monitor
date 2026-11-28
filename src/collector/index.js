'use strict';
/**
 * 采样聚合器：接收单进程采集引擎（engine-stream）推送的电池、RAPL 能量
 * 计数器、进程 CPU 时间、GPU 利用率、磁盘网络吞吐，叠加屏幕亮度与
 * （可选的）LHM 传感器，合成每秒一条的功耗采样，并写入历史记录。
 *
 * 功耗来源优先级：
 *   1. 电池放电 —— DischargeRate 是整机实测值（最准）。
 *   2. RAPL 能量计数器 —— CPU 封装功率实测（Windows 自带，无需管理员）。
 *   3. LibreHardwareMonitor —— CPU 封装功率实测（需要用户自己安装）。
 *   4. 估算模型 —— CPU 占用率 + 屏幕亮度 + 平台基础功耗。
 */
const os = require('os');
const { EventEmitter } = require('events');
const { EngineStream } = require('./engine-stream');
const { Attribution } = require('./attribution');
const { estimate, estimateIo, estimateGpu, estimateDesktop } = require('./estimator');
const sensors = require('./sensors');
const deviceProfile = require('./profile');

const RAPL_MAX_AGE_MS = 6000;
const PROC_MAX_AGE_MS = 8000;
const GPU_MAX_AGE_MS = 45000;
const IO_MAX_AGE_MS = 8000;

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const key of Object.keys(cpu.times)) total += cpu.times[key];
    idle += cpu.times.idle;
  }
  return { idle, total };
}

class Collector extends EventEmitter {
  constructor({ settings, history }) {
    super();
    this.settings = settings;
    this.history = history;
    this.engine = null;
    this.timer = null;
    this.lhm = null;
    this.lhmCheckedAt = 0;
    this.sessionWh = 0;
    this.sessionMs = 0;          // 会话内实际采样覆盖的时长（休眠不计）
    this.sessionStartedAt = null;
    this.lastError = null;
    this.lastBattery = null;
    this.lastWatts = null;
    this.lastUsed = 0;
    this.running = false;
    this.cpuPrev = cpuTimes();
    this.cpuUtil = 0;
    this.ema = null;
    this.silentTicks = 0;
    this.powerSource = 'estimate';

    this.rapl = null;
    this.raplAt = 0;
    this.raplSeen = false;
    this.raplWarned = false;
    this.procs = null;
    this.gpu = null;
    this.io = null;
    this.ioAt = 0;
    this.attribution = new Attribution();
    this.attrT = 0;           // 上一次喂给归因的进程样本时间
    this.attrRes = null;

    // 机型探测结果（台式机整机模型要用：独显 TDP / 显示器数量 / CPU TDP）
    this.device = null;
    this.deviceReq = null;
    this.deviceTriedAt = 0;
  }

  get raplAvailable() {
    return this.raplSeen;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const cfg = this.settings.get();
    const interval = cfg.intervalMs;

    // 五路采样共用一个 PowerShell 进程，避免 5 个常驻进程各占 60~90MB。
    this.engine = new EngineStream({ intervalMs: Math.max(1000, interval), perApp: !!cfg.perApp });
    this.engine.on('battery', (s) => this.tick(s));
    this.engine.on('rapl', (s) => this.onRapl(s));
    this.engine.on('io', (s) => { this.io = s; this.ioAt = s.t; });
    this.engine.on('procs', (s) => { this.procs = s; });
    this.engine.on('gpu', (s) => { this.gpu = s; });
    this.engine.on('error', (err) => this.reportError(err));
    this.engine.start();

    if (this.sessionStartedAt === null) this.sessionStartedAt = Date.now();
    this.startedAt = Date.now();
    this.ensureDevice();
    this.timer = setInterval(() => this.watchdog(), Math.max(1000, interval));
    setTimeout(() => this.watchdog(), Math.max(1000, interval) + 500);
  }

  stop() {
    this.running = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.engine) { this.engine.stop(); this.engine = null; }
    this.attribution.reset();
    this.attrT = 0;
    this.attrRes = null;
  }

  /** 设置变更后的重启：只重置会话统计（Wh 与时长同步归零），保留 EMA 平滑避免曲线跳变。 */
  restart() {
    this.stop();
    this.sessionWh = 0;
    this.sessionMs = 0;
    this.sessionStartedAt = null;
    this.lastWatts = null;
    this.lastError = null;
    this.start();
  }

  reportError(err) {
    const message = err && err.message ? err.message : String(err);
    this.lastError = { message, at: Date.now() };
    this.emit('error', err);
  }

  getHealth() {
    const now = Date.now();
    return {
      running: this.running,
      source: this.powerSource,
      rapl: this.raplSeen,
      intervalMs: this.settings.get().intervalMs,
      lastSampleAt: this.lastUsed || null,
      lastSampleAgeMs: this.lastUsed ? now - this.lastUsed : null,
      lastError: this.lastError,
    };
  }

  /** 机型探测：一次失败后每 60 秒重试，拿到结果前按笔记本模型处理。 */
  ensureDevice() {
    if (this.deviceReq) return this.deviceReq;
    if (this.device && Date.now() - this.device.detectedAt < 10 * 60 * 1000) return null;
    if (this.deviceTriedAt && Date.now() - this.deviceTriedAt < 60000) return null;
    this.deviceTriedAt = Date.now();
    this.deviceReq = deviceProfile.detect()
      .then((info) => {
        this.deviceReq = null;
        if (!info) return null;
        this.device = info;
        this.emit('device', info);
        return info;
      })
      .catch(() => {
        this.deviceReq = null;
        return null;
      });
    return this.deviceReq;
  }

  /** 设置里的机型（auto 时用探测结果；探测未完成时先按笔记本）。 */
  activeDevice(cfg) {
    const c = cfg || this.settings.get();
    const detected = this.device || null;
    const forced = c.deviceProfile;
    if (forced === 'desktop') return { ...(detected || {}), desktop: true };
    if (forced === 'laptop') return { ...(detected || {}), desktop: false };
    return detected || { desktop: false };
  }

  /** 给界面的机型/模型信息（设置抽屉里显示探测到了什么）。 */
  getProfile() {
    const cfg = this.settings.get();
    const d = this.activeDevice(cfg) || {};
    return {
      mode: cfg.deviceProfile,
      detected: !!this.device,
      desktop: !!d.desktop,
      cpuName: d.cpuName || '',
      cpuTdpW: d.cpuTdpW || 0,
      gpuName: d.gpuName || '',
      gpuTdpW: d.gpuTdpW || 0,
      discreteGpu: !!d.discreteGpu,
      monitors: d.monitors || 0,
      batteryPresent: !!d.batteryPresent,
      pcSystemType: Number.isFinite(d.pcSystemType) ? d.pcSystemType : null,
    };
  }

  /** GPU 引擎利用率（取当前最忙的一个引擎，0~100）。 */
  gpuUtilPct(t) {
    const gpu = this.freshGpu(t === undefined ? Date.now() : t);
    if (!gpu || !gpu.util || !gpu.util.size) return 0;
    let max = 0;
    for (const u of gpu.util.values()) max = Math.max(max, u);
    return Math.min(100, max);
  }

  onRapl(sample) {
    if (!sample) return;
    if (sample.unsupported) {
      this.rapl = null;
      this.raplAt = 0;
      if (!this.raplWarned) {
        this.raplWarned = true;
        console.warn('[collector] 未检测到 Energy Meter / RAPL 计数器，CPU 功耗使用估算模型');
      }
      return;
    }
    this.rapl = sample;
    this.raplAt = sample.t;
    if (!this.raplSeen) {
      this.raplSeen = true;
      this.emit('source', 'rapl');
    }
  }

  freshRapl(t) {
    if (!this.rapl) return null;
    if (t - this.raplAt > RAPL_MAX_AGE_MS) return null;
    return this.rapl;
  }

  freshProcs(t) {
    if (!this.procs) return null;
    if (t - this.procs.t > PROC_MAX_AGE_MS) return null;
    return this.procs;
  }

  freshGpu(t) {
    if (!this.gpu) return null;
    if (t - this.gpu.t > GPU_MAX_AGE_MS) return null;
    return this.gpu;
  }

  freshIo(t) {
    if (!this.io) return null;
    if (t - this.io.t > IO_MAX_AGE_MS) return null;
    return this.io;
  }

  /** 电池流没有数据（例如台式机）时，用定时器维持采样。 */
  watchdog() {
    if (!this.running) return;
    if (this.startedAt && Date.now() - this.startedAt < 3000) return;
    const interval = this.settings.get().intervalMs;
    if (Date.now() - this.lastUsed > interval * 2.5) {
      this.silentTicks += 1;
      this.tickFallback();
    }
  }

  readCpuUtil() {
    const now = cpuTimes();
    const totalDiff = now.total - this.cpuPrev.total;
    const idleDiff = now.idle - this.cpuPrev.idle;
    this.cpuPrev = now;
    if (totalDiff > 0) {
      this.cpuUtil = Math.min(1, Math.max(0, 1 - idleDiff / totalDiff));
    }
    return this.cpuUtil;
  }

  maybeProbeSensors() {
    const cfg = this.settings.get();
    if (!cfg.lhmEnabled) { this.lhm = null; return; }
    // RAPL 已可用时不需要 LHM。
    if (this.freshRapl(Date.now())) return;
    if (Date.now() - this.lhmCheckedAt < 15000) return;
    this.lhmCheckedAt = Date.now();
    sensors.probe(cfg.lhmUrl)
      .then((s) => {
        const changed = !this.lhm;
        this.lhm = s;
        if (changed) this.emit('source', 'sensor');
      })
      .catch(() => { this.lhm = null; });
  }

  tick(battery) {
    this.lastBattery = battery;
    this.silentTicks = 0;
    this.lastUsed = Date.now();
    this.compute(battery ? battery.t : Date.now(), battery);
  }

  tickFallback() {
    this.lastUsed = Date.now();
    const fallback = this.lastBattery || {
      t: Date.now(),
      hasBattery: false,
      online: true,
      charging: false,
      discharging: false,
      dischargeW: 0,
      chargeW: 0,
      remainingWh: 0,
      fullWh: 0,
      brightness: 50,
      brightnessKnown: false,
    };
    this.compute(Date.now(), fallback);
  }

  compute(t, battery) {
    const cfg = this.settings.get();
    const cpuUtil = this.readCpuUtil();
    this.maybeProbeSensors();
    this.ensureDevice();

    const device = this.activeDevice(cfg);
    const desktop = !!device.desktop;

    const brightness = battery && battery.brightnessKnown ? battery.brightness : 50;
    // 台式机的 CPU 上限取 CPU 公称 TDP（笔记本默认 28W 对 65W 的桌面 U 明显偏低），
    // 只在 RAPL 读不到需要估算时用到。
    const cpuMaxW = desktop && device.cpuTdpW ? Math.max(cfg.cpuMaxW, device.cpuTdpW) : cfg.cpuMaxW;
    const model = { cpuMaxW, screenMaxW: cfg.screenMaxW, baseW: cfg.baseW };
    const est = estimate({ cpuUtil, brightness, cpuPackageW: null }, model);

    const rapl = this.freshRapl(t);
    const lhmW = this.lhm && Number.isFinite(this.lhm.cpuPackageW) ? this.lhm.cpuPackageW : null;

    let cpuW;
    let pp0W = null;
    let pp1W = null;
    let cpuSource;
    if (rapl) {
      cpuW = rapl.pkgW;
      pp0W = rapl.pp0W;
      pp1W = rapl.pp1W;
      cpuSource = 'rapl';
    } else if (lhmW !== null) {
      cpuW = clamp(lhmW, 1, cpuMaxW * 2);
      cpuSource = 'lhm';
    } else {
      cpuW = est.parts.cpu;
      cpuSource = 'model';
    }

    let screenW = est.parts.screen;
    const uncoreW = pp0W !== null ? Math.max(0, cpuW - pp0W - pp1W) : 0;

    // 磁盘/网络功耗按吞吐量估算；平台基础功耗已包含它们的待机部分，先扣除再加，避免重复计数。
    const io = this.freshIo(t);
    const ioPow = io ? estimateIo(io) : null;
    const diskW = ioPow ? ioPow.diskW : 0;
    const netW = ioPow ? ioPow.netW : 0;
    const basePlatformW = desktop ? cfg.desktopBaseW : cfg.baseW;
    const platformW = ioPow
      ? Math.max(1, basePlatformW - ioPow.diskIdleW - ioPow.netIdleW)
      : basePlatformW;

    let watts;
    let source;
    let gpuPartW = pp1W !== null ? pp1W : null;   // 显示用的 GPU 分项
    let psuLossW = 0;                             // 台式机：电源转换损耗
    let monitorW = 0;                             // 台式机：显示器功耗（插座侧）
    let monitorCount = 0;
    let gpuTdpW = 0;
    let gpuUtil = 0;
    const onBattery = !!(battery && battery.discharging && battery.dischargeW > 0.3);
    if (onBattery) {
      watts = battery.dischargeW;
      source = 'battery';
    } else if (desktop) {
      // 独显：只有确认真有独立显卡时才单独计一份功耗；核显（pp1）已含在 CPU 封装里，
      // 重复相加会把整机抬高。
      gpuTdpW = cfg.dGpuMaxW > 0 ? cfg.dGpuMaxW : (device.gpuTdpW || 0);
      let addGpuW = 0;
      if (device.discreteGpu && gpuTdpW > 0) {
        gpuUtil = this.gpuUtilPct(t);
        addGpuW = estimateGpu(gpuUtil, { idleW: cfg.dGpuIdleW, maxW: gpuTdpW });
        gpuPartW = addGpuW;
      }
      monitorCount = Math.max(0, Math.round(cfg.monitorCount || device.monitors || 1));
      monitorW = monitorCount * Math.max(0, cfg.monitorW);

      const built = estimateDesktop({
        cpuW,
        gpuW: addGpuW,
        platformW,
        diskW,
        netW,
        monitorW,
        efficiency: cfg.psuEfficiency / 100,
      });
      watts = built.total;
      psuLossW = built.lossW;
      screenW = built.monitorW;
      source = cpuSource === 'rapl' ? 'rapl' : cpuSource === 'lhm' ? 'sensor' : 'estimate';
    } else {
      watts = cpuW + screenW + platformW + diskW + netW;
      source = cpuSource === 'rapl' ? 'rapl' : cpuSource === 'lhm' ? 'sensor' : 'estimate';
    }
    this.powerSource = source;

    // 「其他」= 平台基础 + CPU 非核心部分 + 台式机的电源转换损耗。
    const otherW = Math.round((platformW + uncoreW + psuLossW) * 10) / 10;

    // 按进程归因（分摊估算，不是逐进程实测）。
    let apps = null;
    let appsW = 0;
    let systemW = Math.round(watts * 10) / 10;
    if (cfg.perApp) {
      const procs = this.freshProcs(t);
      const gpu = this.freshGpu(t);
      let attrCpuW = pp0W !== null ? pp0W : cpuW;
      // 台式机：独显功耗已按利用率建模，按 GPU 引擎占用分摊到进程；
      // 笔记本：核显功率本身就在 CPU 封装里，只用于展示和摊分。
      let attrGpuW = desktop ? (gpuPartW || 0) : (pp1W !== null ? pp1W : 0);
      if (!desktop && pp1W === null && gpu && gpu.util.size) {
        let maxUtil = 0;
        for (const u of gpu.util.values()) maxUtil = Math.max(maxUtil, u);
        attrGpuW = clamp((maxUtil / 100) * cfg.gpuMaxW, 0, cfg.gpuMaxW);
      }
      // 进程流 2 秒更新一次，而整机采样仍是 1 秒；用同一份进程数据重复喂给
      // attribution 会让 EWMA 因 delta=0 逐轮衰减，所以只在样本更新时重算，
      // 中间沿用上一次结果（share 仍按当前 watts 刷新）。
      if (procs && procs.t !== this.attrT) {
        this.attrT = procs.t;
        this.attrRes = this.attribution.update({
          t,
          procs: procs.procs,
          gpuUtil: gpu ? gpu.util : null,
          cpuW: attrCpuW,
          gpuW: attrGpuW,
        });
      }
      const res = procs ? this.attrRes : null;
      if (res) {
        apps = res.apps.map((a) => ({
          ...a,
          share: watts > 0 ? Math.round((a.w / watts) * 1000) / 10 : 0,
        }));
        appsW = res.appsW;
        systemW = Math.max(0, Math.round((watts - appsW) * 10) / 10);
      }
    }

    // 平滑显示，避免读数抖动；积分也使用平滑值。
    this.ema = this.ema === null ? watts : this.ema + (watts - this.ema) * 0.4;
    const smooth = Math.max(0, Math.round(this.ema * 10) / 10);

    if (this.lastWatts !== null) {
      const dt = t - this.lastWatts.t;
      if (dt > 0 && dt <= 15000) {
        this.sessionWh += ((this.lastWatts.w + smooth) / 2) * dt / 3600000;
        this.sessionMs += dt;
      }
    }
    this.lastWatts = { t, w: smooth };

    const percent = battery && battery.hasBattery && battery.fullWh > 0
      ? Math.min(100, Math.max(0, (battery.remainingWh / battery.fullWh) * 100))
      : null;
    const timeRemainingSec = battery && battery.discharging && battery.dischargeW > 0.3 && battery.remainingWh > 0
      ? Math.round((battery.remainingWh / battery.dischargeW) * 3600)
      : null;

    const today = this.history.add({
      t,
      watts: smooth,
      source,
      cpu: cpuUtil,
      battery: percent === null ? null : Math.round(percent),
    });

    const parts = {
      cpu: Math.round((pp0W !== null ? pp0W : cpuW) * 10) / 10,
      gpu: gpuPartW !== null ? Math.round(gpuPartW * 10) / 10 : null,
      screen: Math.round(screenW * 10) / 10,
      disk: ioPow ? Math.round(diskW * 10) / 10 : null,
      net: ioPow ? Math.round(netW * 10) / 10 : null,
      other: otherW,
      cpuSource,
      // 合成方式（界面用来解释「其他」和整机口径）
      profile: desktop ? 'desktop' : 'laptop',
      cpuTdpW: Math.round(cpuMaxW),
      psuLossW: Math.round(psuLossW * 10) / 10,
      platformW: Math.round(platformW * 10) / 10,
      uncoreW: Math.round(uncoreW * 10) / 10,
      monitors: monitorCount,
      gpuTdpW,
      gpuUtil: Math.round(gpuUtil),
      monitorW: Math.round(monitorW * 10) / 10,
    };

    this.emit('sample', {
      t,
      watts: smooth,
      rawWatts: Math.round(watts * 10) / 10,
      source,
      cpu: Math.round(cpuUtil * 100),
      brightness: Math.round(brightness),
      est: parts,
      measured: {
        rapl: !!rapl,
        pkgW: rapl ? rapl.pkgW : null,
        pp0W: rapl ? rapl.pp0W : null,
        pp1W: rapl ? rapl.pp1W : null,
      },
      sessionWh: Math.round(this.sessionWh * 10) / 10,
      sessionSeconds: Math.round(this.sessionMs / 1000),
      today,
      apps,
      appsW,
      systemW,
      io: io ? {
        disk: { readBps: io.disk.readBps, writeBps: io.disk.writeBps, w: Math.round(diskW * 10) / 10 },
        net: { rxBps: io.net.rxBps, txBps: io.net.txBps, w: Math.round(netW * 10) / 10, wifi: !!io.net.wifi },
      } : null,
      battery: {
        present: !!(battery && battery.hasBattery),
        percent: percent === null ? null : Math.round(percent * 10) / 10,
        online: battery ? battery.online : true,
        charging: battery ? battery.charging : false,
        discharging: !!(battery && battery.discharging),
        rateW: source === 'battery' ? Math.round(watts * 10) / 10 : 0,
        chargeW: battery && battery.charging ? Math.round(battery.chargeW * 10) / 10 : 0,
        remainingWh: battery ? Math.round(battery.remainingWh * 10) / 10 : 0,
        timeRemainingSec,
      },
      sensors: this.lhm
        ? { available: true, cpuW: this.lhm.cpuPackageW, gpuW: this.lhm.gpuPackageW }
        : { available: false },
    });
  }
}

module.exports = { Collector };
