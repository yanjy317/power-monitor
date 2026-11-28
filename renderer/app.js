'use strict';

const api = window.powerAPI;
const I18n = window.I18n;
const t = (key, vars) => I18n.t(key, vars);
const $ = (id) => document.getElementById(id);

const state = {
  settings: null,
  dataDir: '',
  isPackaged: false,
  last: null,
  live: [],
  range: 'live',
  gaugeTarget: 0,
  gaugeView: 0,
  gaugeMax: 80,
  sessionStart: null,
  history24h: null,
  history30d: null,
  lastHistoryAt: 0,
  autostartDisabled: false,
  raplAvailable: false,
  profile: null,          // 机型探测结果（台式机 / 笔记本 / 独显 / 显示器数量）
  desktopMode: null,      // 最近一次采样告诉我们的合成口径，null = 还没采样
  sampleGpuTdpW: 0,       // 采样里带来的独显 TDP（仪表量程用，早于机型探测完成）
  sampleCpuTdpW: 0,       // 采样里带来的 CPU 功耗上限
  appsSig: '',
  storage: null,
  view: 'dashboard',
  sysinfo: null,
  sysinfoAt: 0,
  hover: null,
  chartCtx: null,
  lastAt: 0,
  collectorError: null,
  lastStaleAlertAt: 0,
};

const COLOR = {
  green: '#4ade80',
  amber: '#fbbf24',
  red: '#fb7185',
  cyan: '#38bdf8',
  grid: 'rgba(148, 176, 208, 0.08)',
  text: '#8296ab',
  faint: '#5c6f84',
};

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function fmt(v, digits = 1) {
  if (!Number.isFinite(v)) return '--';
  return v.toFixed(digits);
}

function fmtKwh(v) {
  if (!Number.isFinite(v)) return '0.00';
  return v.toFixed(2);
}

function fmtMoney(v) {
  const cur = (state.settings && state.settings.currency) || '¥';
  if (!Number.isFinite(v)) return cur + '0.00';
  if (v > 0 && v < 0.1) return cur + v.toFixed(3);
  return cur + v.toFixed(2);
}

/** 吞吐量：MB/s 与 KB/s 自适应，避免出现 0.00 MB/s 这种难读的数字。 */
function fmtRate(bps) {
  const n = Number.isFinite(bps) ? Math.max(0, bps) : 0;
  const mb = n / 1048576;
  if (mb >= 100) return { v: String(Math.round(mb)), u: 'MB/s' };
  if (mb >= 10) return { v: mb.toFixed(1), u: 'MB/s' };
  if (mb >= 1) return { v: mb.toFixed(2), u: 'MB/s' };
  const kb = n / 1024;
  if (kb >= 10) return { v: String(Math.round(kb)), u: 'KB/s' };
  if (kb >= 1) return { v: kb.toFixed(1), u: 'KB/s' };
  return { v: '0', u: 'KB/s' };
}

function fmtDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  if (sec < 60) return t('duration.sec', { n: Math.round(sec) });
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  if (h > 0) return t('duration.hourMin', { h, m });
  return t('duration.min', { n: m });
}

function fmtClock(ts, withSeconds = false) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (!withSeconds) return hh + ':' + mm;
  return hh + ':' + mm + ':' + String(d.getSeconds()).padStart(2, '0');
}

function fmtDate(md) {
  const [, m, d] = md.split('-');
  return Number(m) + '/' + Number(d);
}

/** 跨天的曲线（近 24 小时）需要带上日期，否则只看时分秒会误会。 */
function fmtDayTime(ts) {
  const d = new Date(ts);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + fmtClock(ts);
}

function fitCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function levelColor(w) {
  if (w >= 55) return COLOR.red;
  if (w >= 30) return COLOR.amber;
  return COLOR.green;
}

/* ------------------------------------------------------------------ */
/* 环形仪表                                                            */
/* ------------------------------------------------------------------ */

const gaugeCanvas = $('gaugeCanvas');

function drawGauge() {
  const { ctx, w, h } = fitCanvas(gaugeCanvas);
  ctx.clearRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2 + 2;
  const radius = Math.min(w, h) / 2 - 20;
  const start = Math.PI * 0.75;
  const sweep = Math.PI * 1.5;
  const ratio = Math.min(1, Math.max(0, state.gaugeView / state.gaugeMax));
  const color = levelColor(state.gaugeView);

  ctx.lineCap = 'round';

  ctx.beginPath();
  ctx.arc(cx, cy, radius, start, start + sweep);
  ctx.lineWidth = 13;
  ctx.strokeStyle = 'rgba(148, 176, 208, 0.075)';
  ctx.stroke();

  for (let i = 0; i <= 4; i++) {
    const a = start + (sweep * i) / 4;
    const r1 = radius - 14;
    const r2 = radius - 19;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(148, 176, 208, 0.16)';
    ctx.stroke();
  }

  if (ratio > 0.002) {
    const gradient = ctx.createLinearGradient(0, h, w, 0);
    gradient.addColorStop(0, '#22c55e');
    gradient.addColorStop(0.55, color);
    gradient.addColorStop(1, color);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, start, start + sweep * ratio);
    ctx.lineWidth = 13;
    ctx.strokeStyle = gradient;
    ctx.shadowColor = color;
    ctx.shadowBlur = 16;
    ctx.stroke();
    ctx.shadowBlur = 0;

    const endA = start + sweep * ratio;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(endA) * radius, cy + Math.sin(endA) * radius, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

let gaugeFrame = 0;
let gaugeFramesLeft = 0;
const GAUGE_ANIM_FRAMES = 12; // 每次采样最多动画 12 帧（约 200ms），静止期完全不排帧

function animateGauge() {
  gaugeFrame = 0;
  const diff = state.gaugeTarget - state.gaugeView;
  if (Math.abs(diff) <= 0.02) return;
  gaugeFramesLeft -= 1;
  if (gaugeFramesLeft <= 0 || Math.abs(diff) < 0.15) {
    // 帧数用尽直接贴合目标，避免指针迟迟追不上而持续占用 rAF。
    state.gaugeView = state.gaugeTarget;
    drawGauge();
    return;
  }
  state.gaugeView += diff * 0.3;
  drawGauge();
  gaugeFrame = requestAnimationFrame(animateGauge);
}

function kickGauge() {
  gaugeFramesLeft = GAUGE_ANIM_FRAMES;
  if (!gaugeFrame) gaugeFrame = requestAnimationFrame(animateGauge);
}

/* ------------------------------------------------------------------ */
/* 折线 / 面积图                                                        */
/* ------------------------------------------------------------------ */

function niceMax(v) {
  if (v <= 5) return 5;
  const step = v > 100 ? 50 : v > 50 ? 20 : v > 20 ? 10 : 5;
  return Math.ceil(v / step) * step;
}

/**
 * 环形仪表的满量程：取设置里的硬件功耗上限之和（台式机还要算独显、显示器与电源损耗），
 * 启动和改设置时各算一次，之后固定不动。
 * 之前按最近 6 分钟窗口内的峰值动态缩放，同一个瓦数会随峰值滑出窗口而对应不同刻度
 * （30 W 一会儿半圈、一会儿四分之三），环形读数就没有可信的基准了。
 */
function isDesktopMode() {
  const s = state.settings || {};
  if (s.deviceProfile === 'desktop') return true;
  if (s.deviceProfile === 'laptop') return false;
  if (state.desktopMode !== null && state.desktopMode !== undefined) return !!state.desktopMode;
  return !!(state.profile && state.profile.desktop);
}

function gaugeFullScale(settings) {
  const pick = (key, fallback) => {
    const v = Number(settings && settings[key]);
    return Number.isFinite(v) ? Math.max(0, v) : fallback;
  };
  const prof = state.profile || {};
  let envelope;
  if (isDesktopMode()) {
    const cpuW = Math.max(pick('cpuMaxW', 28), state.sampleCpuTdpW, Number(prof.cpuTdpW) || 0);
    const gpuW = pick('dGpuMaxW', 0) || state.sampleGpuTdpW || Number(prof.gpuTdpW) || 150;
    const monitors = Math.max(1, pick('monitorCount', 0) || Number(prof.monitors) || 1);
    const eff = Math.min(1, Math.max(0.5, pick('psuEfficiency', 88) / 100));
    envelope = (cpuW + gpuW + pick('desktopBaseW', 18)) / eff + pick('monitorW', 30) * monitors;
  } else {
    envelope =
      pick('cpuMaxW', 28) + pick('gpuMaxW', 12) + pick('screenMaxW', 7) + pick('baseW', 4.5);
  }
  return Math.max(15, niceMax(envelope));
}

function drawAreaChart(canvas, points, opts = {}) {
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const pad = { l: 38, r: 12, t: 14, b: 22 };
  const plotW = Math.max(10, w - pad.l - pad.r);
  const plotH = Math.max(10, h - pad.t - pad.b);

  const valid = (points || []).filter((p) => p && Number.isFinite(p.w));
  if (!valid.length) return false;

  const now = opts.now || Date.now();
  const x0 = opts.x0 !== undefined ? opts.x0 : now - (opts.windowMs || 5 * 60000);
  const x1 = opts.x1 !== undefined ? opts.x1 : now;
  const maxW = Math.max(...valid.map((p) => p.w));
  const yMax = opts.yMax || niceMax(maxW * 1.25);
  const span = Math.max(1, x1 - x0);

  const xOf = (t) => pad.l + ((t - x0) / span) * plotW;
  const yOf = (v) => pad.t + plotH - (Math.min(v, yMax) / yMax) * plotH;

  ctx.font = '10px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 3; i++) {
    const v = (yMax / 3) * i;
    const y = yOf(v);
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLOR.grid;
    ctx.stroke();
    ctx.fillStyle = COLOR.faint;
    ctx.textAlign = 'right';
    ctx.fillText(String(Math.round(v)), pad.l - 7, y);
  }

  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const tt = x0 + (span * i) / 4;
    const x = xOf(tt);
    if (x < pad.l + 14 || x > w - pad.r - 14) continue;
    ctx.fillStyle = COLOR.faint;
    ctx.fillText(fmtClock(tt), x, h - pad.b + 7);
  }

  const visible = valid.filter((p) => p.t >= x0 - 60000 && p.t <= x1 + 60000);
  if (visible.length < 2) return false;

  const fill = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
  fill.addColorStop(0, 'rgba(74, 222, 128, 0.28)');
  fill.addColorStop(0.7, 'rgba(74, 222, 128, 0.05)');
  fill.addColorStop(1, 'rgba(74, 222, 128, 0)');
  ctx.beginPath();
  ctx.moveTo(xOf(visible[0].t), pad.t + plotH);
  visible.forEach((p) => ctx.lineTo(xOf(p.t), yOf(p.w)));
  ctx.lineTo(xOf(visible[visible.length - 1].t), pad.t + plotH);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();

  ctx.beginPath();
  visible.forEach((p, i) => {
    const x = xOf(p.t);
    const y = yOf(p.w);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineWidth = 2;
  ctx.strokeStyle = COLOR.green;
  ctx.lineJoin = 'round';
  ctx.stroke();

  const lastPoint = visible[visible.length - 1];
  const lx = xOf(lastPoint.t);
  const ly = yOf(lastPoint.w);
  ctx.beginPath();
  ctx.arc(lx, ly, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#eafff2';
  ctx.shadowColor = COLOR.green;
  ctx.shadowBlur = 12;
  ctx.fill();
  ctx.shadowBlur = 0;

  if (opts.showLast !== false && (opts.hover === undefined || opts.hover === null)) {
    const label = fmt(lastPoint.w) + ' W';
    ctx.font = '600 10.5px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    const tw = ctx.measureText(label).width;
    let bx = lx - tw / 2 - 7;
    bx = Math.min(Math.max(pad.l, bx), w - pad.r - tw - 14);
    const by = Math.max(2, ly - 24);
    ctx.fillStyle = 'rgba(9, 16, 24, 0.92)';
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.4)';
    ctx.lineWidth = 1;
    roundRect(ctx, bx, by, tw + 14, 18, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#cbffdd';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + 7, by + 9.5);
  }

  if (opts.hover !== undefined && opts.hover !== null) {
    const hx = Math.min(Math.max(pad.l, opts.hover), w - pad.r);
    let best = null;
    let bestGap = Infinity;
    visible.forEach((p) => {
      const gap = Math.abs(xOf(p.t) - hx);
      if (gap < bestGap) { bestGap = gap; best = p; }
    });
    if (best) {
      const px = xOf(best.t);
      const py = yOf(best.w);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, pad.t);
      ctx.lineTo(px, pad.t + plotH);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.4)';
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(px, py, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#eafff2';
      ctx.shadowColor = COLOR.green;
      ctx.shadowBlur = 10;
      ctx.fill();
      ctx.shadowBlur = 0;

      const timeText = opts.tooltipTime === 'daytime' ? fmtDayTime(best.t) : fmtClock(best.t, true);
      drawTooltip(ctx, px, py, timeText, fmt(best.w) + ' W', w, h);
    }
  }
  return true;
}

function drawBars(canvas, days, opts = {}) {
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const pad = { l: 40, r: 12, t: 16, b: 24 };
  const plotW = Math.max(10, w - pad.l - pad.r);
  const plotH = Math.max(10, h - pad.t - pad.b);
  if (!days || !days.length) return false;

  const maxKwh = Math.max(...days.map((d) => d.kwh), 0.0001);
  const exp = Math.floor(Math.log10(maxKwh * 1.2));
  const base = Math.pow(10, exp);
  const mult = [1, 2, 5, 10].find((m) => m * base >= maxKwh * 1.2) || 10;
  const yMax = Math.max(0.002, mult * base);

  ctx.font = '10px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 2; i++) {
    const v = (yMax / 2) * i;
    const y = pad.t + plotH - (v / yMax) * plotH;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.strokeStyle = COLOR.grid;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = COLOR.faint;
    ctx.textAlign = 'right';
    ctx.fillText(v.toFixed(v >= 0.1 ? 2 : 3), pad.l - 7, y);
  }

  const slot = plotW / days.length;
  const barW = Math.max(4, Math.min(22, slot * 0.56));
  days.forEach((d, i) => {
    const cx = pad.l + slot * (i + 0.5);
    const bh = Math.max(d.kwh > 0 ? 1.5 : 0, (d.kwh / yMax) * plotH);
    const y = pad.t + plotH - bh;
    const isToday = i === days.length - 1;
    const grad = ctx.createLinearGradient(0, y, 0, y + bh);
    if (isToday) {
      grad.addColorStop(0, '#86efac');
      grad.addColorStop(1, 'rgba(34, 197, 94, 0.35)');
    } else {
      grad.addColorStop(0, 'rgba(74, 222, 128, 0.75)');
      grad.addColorStop(1, 'rgba(34, 197, 94, 0.18)');
    }
    ctx.fillStyle = grad;
    roundRect(ctx, cx - barW / 2, y, barW, bh, Math.min(5, barW / 2));
    ctx.fill();
  });

  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  const labelEvery = Math.ceil(days.length / 7);
  days.forEach((d, i) => {
    if (i % labelEvery !== 0 && i !== days.length - 1) return;
    ctx.fillStyle = i === days.length - 1 ? '#9fb3c7' : COLOR.faint;
    ctx.fillText(fmtDate(d.date), pad.l + slot * (i + 0.5), h - pad.b + 7);
  });

  if (opts.hover !== undefined && opts.hover !== null) {
    const hx = Math.min(Math.max(pad.l, opts.hover), pad.l + plotW);
    const idx = Math.max(0, Math.min(days.length - 1, Math.floor((hx - pad.l) / slot)));
    const d = days[idx];
    const bh = Math.max(d.kwh > 0 ? 1.5 : 0, (d.kwh / yMax) * plotH);
    const y = pad.t + plotH - bh;
    const cx = pad.l + slot * (idx + 0.5);

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l + slot * idx, pad.t, slot, plotH);
    ctx.fillStyle = 'rgba(148, 176, 208, 0.06)';
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    roundRect(ctx, cx - barW / 2, y, barW, bh, Math.min(5, barW / 2));
    ctx.fillStyle = 'rgba(134, 239, 172, 0.55)';
    ctx.fill();

    const timeText = new Date(d.date + 'T00:00:00').toLocaleDateString(I18n.getLocale(), {
      month: 'short',
      day: 'numeric',
    });
    drawTooltip(ctx, cx, Math.min(y, pad.t + plotH - 8), timeText, fmt(d.kwh, 2) + ' ' + t('units.kwh'), w, h);
  }
  return true;
}

/** 图上的浮动提示：第一行时间，第二行功率。 */
function drawTooltip(ctx, x, y, timeText, valueText, w, h) {
  const f1 = '10.5px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  const f2 = '600 13px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.font = f1;
  const w1 = ctx.measureText(timeText).width;
  ctx.font = f2;
  const w2 = ctx.measureText(valueText).width;
  const padX = 10;
  const padY = 7;
  const boxW = Math.max(w1, w2) + padX * 2;
  const boxH = padY * 2 + 12 + 3 + 15;

  let bx = x + 13;
  if (bx + boxW > w - 6) bx = x - boxW - 13;
  if (bx < 6) bx = Math.max(6, Math.min(w - boxW - 6, bx));
  let by = y - boxH - 12;
  if (by < 4) by = y + 14;
  if (by + boxH > h - 4) by = h - boxH - 4;

  ctx.fillStyle = 'rgba(9, 16, 24, 0.94)';
  ctx.strokeStyle = 'rgba(74, 222, 128, 0.35)';
  ctx.lineWidth = 1;
  roundRect(ctx, bx, by, boxW, boxH, 8);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = f1;
  ctx.fillStyle = COLOR.text;
  ctx.fillText(timeText, bx + padX, by + padY + 6);
  ctx.font = f2;
  ctx.fillStyle = '#eafff2';
  ctx.fillText(valueText, bx + padX, by + padY + 6 + 15);
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/* ------------------------------------------------------------------ */
/* 图表渲染调度                                                        */
/* ------------------------------------------------------------------ */

const chartCanvas = $('chartCanvas');
const chartEmpty = $('chartEmpty');

/** 只重画、不拉数据：鼠标移动时用它刷新十字线，避免每次移动都请求历史接口。 */
function paintChart() {
  const ctx = state.chartCtx;
  if (!ctx) return false;
  const hover = state.hover;
  if (ctx.kind === 'bars') return drawBars(chartCanvas, ctx.days, { hover });
  return drawAreaChart(chartCanvas, ctx.points, { ...ctx.opts, hover });
}

async function renderChart(force = false) {
  let ok = false;
  if (state.range === 'live') {
    state.chartCtx = { kind: 'area', points: state.live, opts: { windowMs: 5 * 60000, yMax: null } };
    ok = paintChart();
    const seconds = Math.round((state.settings ? state.settings.intervalMs : 2000) / 1000);
    $('chartFoot').textContent = t('chart.footLive', { n: seconds });
  } else if (state.range === '24h') {
    const stale = Date.now() - state.lastHistoryAt > 60000;
    if (force || !state.history24h || stale) {
      try {
        const res = await api.history({ mode: '24h', hours: 24 });
        state.history24h = res.points;
        state.lastHistoryAt = Date.now();
      } catch { /* ignore */ }
    }
    state.chartCtx = {
      kind: 'area',
      points: state.history24h,
      opts: { windowMs: 24 * 3600000, tooltipTime: 'daytime' },
    };
    ok = paintChart();
    $('chartFoot').textContent = t('chart.foot24h');
  } else {
    if (force || !state.history30d) {
      try {
        const res = await api.history({ mode: '30d' });
        state.history30d = res.daily;
      } catch { /* ignore */ }
    }
    state.chartCtx = { kind: 'bars', days: state.history30d };
    ok = paintChart();
    $('chartFoot').textContent = t('chart.foot30d', { unit: t('units.kwh') });
  }
  chartEmpty.classList.toggle('show', !ok);
  chartEmpty.textContent = state.range === 'live' ? t('chart.emptyLive') : t('chart.empty');
}

/* ------------------------------------------------------------------ */
/* 应用功耗列表                                                        */
/* ------------------------------------------------------------------ */

const appRows = new Map();

function createAppRow(system) {
  const row = document.createElement('div');
  row.className = 'app-row' + (system ? ' system' : '');

  const meta = document.createElement('div');
  meta.className = 'app-meta';
  const nameEl = document.createElement('span');
  nameEl.className = 'app-name';
  const val = document.createElement('span');
  val.className = 'app-val';
  const wEl = document.createElement('b');
  const shareEl = document.createElement('span');
  val.append(wEl, shareEl);
  meta.append(nameEl, val);

  const bar = document.createElement('div');
  bar.className = 'app-bar';
  let cpuSeg = null;
  let gpuSeg = null;
  let sysSeg = null;
  if (system) {
    sysSeg = document.createElement('i');
    sysSeg.className = 'seg-system';
    bar.append(sysSeg);
  } else {
    cpuSeg = document.createElement('i');
    cpuSeg.className = 'seg-cpu';
    gpuSeg = document.createElement('i');
    gpuSeg.className = 'seg-gpu';
    bar.append(cpuSeg, gpuSeg);
  }

  row.append(meta, bar);
  return { row, nameEl, wEl, shareEl, cpuSeg, gpuSeg, sysSeg };
}

function updateAppRow(el, item, maxW) {
  if (el.nameEl.textContent !== item.name) {
    el.nameEl.textContent = item.name;
    el.nameEl.title = item.name;
  }
  const wText = fmt(item.w) + ' W';
  if (el.wEl.textContent !== wText) el.wEl.textContent = wText;
  const shareText = fmt(item.share, 1) + '%';
  if (el.shareEl.textContent !== shareText) el.shareEl.textContent = shareText;

  const totalPct = Math.min(100, Math.max(1.5, (item.w / maxW) * 100));
  if (item.system) {
    el.sysSeg.style.width = totalPct + '%';
  } else {
    el.cpuSeg.style.width = (item.w > 0 ? (item.cpuW / item.w) * totalPct : 0) + '%';
    el.gpuSeg.style.width = (item.w > 0 ? (item.gpuW / item.w) * totalPct : 0) + '%';
  }
}

/**
 * 应用列表每秒刷新一次，重建 DOM 会让条形图与顺序「跳」，这里改成：
 * 按应用名复用行 → 尺寸变化交给 CSS 过渡 → 名次变化用 FLIP 动画补间。
 */
function renderApps(s) {
  const list = $('appsList');
  const empty = $('appsEmpty');
  const apps = s.apps || [];
  const enabled = state.settings ? state.settings.perApp : true;

  const sig = enabled + '|' + apps.map((a) => a.name + ':' + a.w).join(',') + '|' + s.systemW;
  if (sig === state.appsSig) return;
  state.appsSig = sig;

  const reset = (text) => {
    appRows.forEach((el) => el.row.remove());
    appRows.clear();
    empty.textContent = text;
    empty.style.display = 'grid';
  };

  if (!enabled) return reset(t('apps.disabled'));
  if (!apps.length) return reset(t('apps.collecting'));
  empty.style.display = 'none';

  const maxW = Math.max(...apps.map((a) => a.w), 0.1);
  const wanted = [];
  for (const a of apps) {
    wanted.push({
      key: a.other ? '#other' : a.name,
      name: a.other ? t('apps.other') : a.name,
      cpuW: a.cpuW || 0,
      gpuW: a.gpuW || 0,
      w: a.w || 0,
      share: a.share || 0,
      system: false,
    });
  }
  if (s.systemW > 0.05) {
    wanted.push({
      key: '#system',
      name: t('apps.system'),
      cpuW: 0,
      gpuW: 0,
      w: s.systemW,
      share: s.watts > 0 ? (s.systemW / s.watts) * 100 : 0,
      system: true,
    });
  }

  const before = new Map();
  appRows.forEach((el, key) => {
    if (el.row.isConnected) before.set(key, el.row.getBoundingClientRect().top);
  });

  const keep = new Set(wanted.map((w) => w.key));
  appRows.forEach((el, key) => {
    if (!keep.has(key)) {
      el.row.remove();
      appRows.delete(key);
    }
  });

  const nodes = [];
  wanted.forEach((item) => {
    let el = appRows.get(item.key);
    if (!el) {
      el = createAppRow(item.system);
      appRows.set(item.key, el);
    }
    updateAppRow(el, item, maxW);
    nodes.push(el.row);
  });

  nodes.forEach((row, index) => {
    if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
  });

  nodes.forEach((row, index) => {
    const prevTop = before.get(wanted[index].key);
    if (prevTop === undefined) {
      row.animate(
        [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 240, easing: 'cubic-bezier(.22,.61,.36,1)' },
      );
      return;
    }
    const dy = prevTop - row.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) {
      row.animate(
        [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'translateY(0)' }],
        { duration: 320, easing: 'cubic-bezier(.22,.61,.36,1)' },
      );
    }
  });
}

/* ------------------------------------------------------------------ */
/* 界面更新                                                            */
/* ------------------------------------------------------------------ */

function drawSessionSpark() {
  const canvas = $('sessionSpark');
  const pts = state.live.slice(-120);
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  if (pts.length < 2) return;
  const peak = Math.max(5, ...pts.map((p) => p.w));
  const pad = 4;
  const xOf = (i) => (i / (pts.length - 1)) * w;
  const yOf = (v) => h - pad - Math.max(0, Math.min(1, v / peak)) * (h - pad * 2);
  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(pts[0].w));
  for (let i = 1; i < pts.length; i++) ctx.lineTo(xOf(i), yOf(pts[i].w));
  ctx.strokeStyle = 'rgba(74, 222, 128, 0.75)';
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(74, 222, 128, 0.24)');
  g.addColorStop(1, 'rgba(74, 222, 128, 0)');
  ctx.fillStyle = g;
  ctx.fill();
}

function applySample(s) {
  state.last = s;
  state.lastAt = Date.now();
  state.collectorError = null;
  // 机型探测是异步的：第一条采样可能才告诉我们这是台式机，这时把仪表量程补正一次。
  if (s.est && Number.isFinite(s.est.gpuTdpW) && s.est.gpuTdpW > 0) state.sampleGpuTdpW = s.est.gpuTdpW;
  if (s.est && Number.isFinite(s.est.cpuTdpW) && s.est.cpuTdpW > 0) state.sampleCpuTdpW = s.est.cpuTdpW;
  const mode = s.est && s.est.profile;
  if (mode) {
    const desktop = mode === 'desktop';
    if (state.desktopMode !== desktop) {
      state.desktopMode = desktop;
      state.gaugeMax = gaugeFullScale(state.settings);
      updateDesktopModelNote();
    }
  }
  if (!state.sessionStart) state.sessionStart = s.t;
  state.live.push({ t: s.t, w: s.watts });
  const cutoff = s.t - 6 * 60000;
  while (state.live.length > 400 || (state.live.length && state.live[0].t < cutoff)) state.live.shift();
  renderSample(s);
  drawSessionSpark();
  if (state.range === 'live') renderChart();
}

function renderSample(s) {
  if (s.measured && s.measured.rapl) state.raplAvailable = true;
  state.gaugeTarget = s.watts;
  kickGauge();

  $('wattsValue').textContent = fmt(s.watts, 1);
  const sourceKey = { battery: 'source.battery', rapl: 'source.rapl', sensor: 'source.sensor', estimate: 'source.estimate' }[s.source] || 'source.estimate';
  const desktopNow = !!(s.est && s.est.profile === 'desktop');
  $('wattsSub').textContent = (desktopNow
    ? t('source.desktopTotal')
    : t(sourceKey)) + ' · ' + fmtClock(s.t, true);

  const b = s.battery;
  let status;
  if (b && !b.present) status = t('status.noBattery');
  else if (b && b.charging) status = t('status.charging');
  else if (b && b.discharging) status = t('status.discharging', { d: fmtDuration(b.timeRemainingSec) });
  else if (b && b.online) status = t('status.plugged');
  else status = t('status.monitoring');
  $('statusText').textContent = status;
  $('gaugeHint').textContent =
    t('gauge.updated', { time: fmtClock(s.t, true) }) + ' · ' + t('gauge.range', { max: Math.round(state.gaugeMax) });

  const badge = $('sourceBadge');
  badge.dataset.source = s.source;
  $('sourceText').textContent = t(sourceKey);

  const est = s.est || {};
  $('partCpu').textContent = Number.isFinite(est.cpu) ? fmt(est.cpu) + ' W' : '--';
  $('partGpu').textContent = Number.isFinite(est.gpu) ? fmt(est.gpu) + ' W' : '--';
  $('partDisk').textContent = Number.isFinite(est.disk) ? fmt(est.disk) + ' W' : '--';
  $('partNet').textContent = Number.isFinite(est.net) ? fmt(est.net) + ' W' : '--';
  $('partScreen').textContent = Number.isFinite(est.screen) ? fmt(est.screen) + ' W' : '--';
  $('partOther').textContent = Number.isFinite(est.other) ? fmt(est.other) + ' W' : '--';

  // 台式机的「屏幕」是显示器（插座侧），「其他」还含电源转换损耗，用悬停提示讲清楚。
  $('partScreen').title = desktopNow && est.monitors
    ? t('parts.screenTipDesktop', { n: est.monitors })
    : '';
  $('partOther').title = desktopNow
    ? t('parts.otherTipDesktop', { p: fmt(est.platformW || 0), w: fmt(est.psuLossW || 0) })
    : '';
  $('partGpu').title = desktopNow && est.gpuTdpW
    ? t('parts.gpuTipDesktop', { w: Math.round(est.gpuTdpW), u: Math.round(est.gpuUtil || 0) })
    : '';

  renderIo(s.io);

  const today = s.today;
  if (today) {
    const kwhUnit = t('units.kwh');
    if (today.wh < 1000) {
      $('todayKwh').textContent = fmt(today.wh, today.wh < 10 ? 1 : 0);
      $('todayUnit').textContent = t('units.wh');
      $('todayWh').textContent = fmtKwh(today.kwh) + ' ' + kwhUnit;
    } else {
      $('todayKwh').textContent = fmtKwh(today.kwh);
      $('todayUnit').textContent = kwhUnit;
      $('todayWh').textContent = Math.round(today.wh) + ' ' + t('units.wh');
    }
    $('todayCost').textContent = fmtMoney(today.cost);
    $('todayPeak').textContent = fmt(today.peakW, 1);
    $('todayAvg').textContent = t('stats.avg', { v: fmt(today.avgW, 1) });
    $('todaySamples').textContent = t('stats.samples', { n: today.samples });
  }

  $('sessionWh').textContent = fmt(s.sessionWh, 1);
  const elapsed = Number.isFinite(s.sessionSeconds)
    ? s.sessionSeconds
    : Math.max(0, (s.t - state.sessionStart) / 1000);
  $('sessionNote').textContent = t('stats.running', { d: fmtDuration(elapsed) });

  $('cpuNow').textContent = String(Math.round(s.cpu));
  $('cpuMeter').style.width = Math.max(2, Math.min(100, s.cpu)) + '%';
  const measured = est.cpuSource === 'rapl' || est.cpuSource === 'lhm';
  $('cpuNote').textContent = measured ? t('stats.measuredInput') : t('stats.modelInput');

  updateBattery(s.battery, s);

  updateFooter();

  renderApps(s);
}

function renderIo(io) {
  if (!io) {
    for (const id of ['ioDiskRead', 'ioDiskWrite', 'ioDown', 'ioUp']) {
      $(id).textContent = '--';
      $(id + 'Unit').textContent = '';
    }
    $('ioDiskW').textContent = t('io.diskW', { v: '--' });
    $('ioNetW').textContent = t('io.netW', { v: '--' });
    return;
  }
  const setRate = (id, bps) => {
    const rate = fmtRate(bps);
    $(id).textContent = rate.v;
    $(id + 'Unit').textContent = rate.u;
  };
  setRate('ioDiskRead', io.disk.readBps);
  setRate('ioDiskWrite', io.disk.writeBps);
  setRate('ioDown', io.net.rxBps);
  setRate('ioUp', io.net.txBps);
  $('ioDiskW').textContent = t('io.diskW', { v: fmt(io.disk.w) });
  $('ioNetW').textContent = t('io.netW', { v: fmt(io.net.w) });
}

function updateBattery(b, sample) {
  const pct = b && b.percent !== null ? b.percent : null;
  $('battPercent').textContent = pct === null ? '--' : String(Math.round(pct));
  $('battFill').style.width = (pct === null ? 0 : Math.min(100, pct)) + '%';

  const bar = document.querySelector('.battery-bar');
  bar.classList.toggle('charging', !!b.charging);
  bar.classList.toggle('low', pct !== null && pct < 20 && !b.charging);
  bar.classList.toggle('critical', pct !== null && pct < 10 && !b.charging);

  let status = '—';
  if (!b) status = '—';
  else if (!b.present) status = t('battery.noBattery');
  else if (b.charging) status = t('battery.charging');
  else if (b.discharging) status = t('battery.onBattery');
  else if (b.online) status = t('battery.plugged');
  else status = t('battery.inUse');
  $('battStatus').textContent = status;

  $('battRemain').textContent = b && b.timeRemainingSec ? fmtDuration(b.timeRemainingSec) : '—';
  $('battWh').textContent = b && b.remainingWh ? fmt(b.remainingWh, 1) + ' Wh' : '—';
  if (b && b.discharging && b.rateW > 0) $('battRate').textContent = t('battery.discharging', { v: fmt(b.rateW) });
  else if (b && b.charging && b.chargeW > 0) $('battRate').textContent = t('battery.chargingW', { v: fmt(b.chargeW) });
  else $('battRate').textContent = '—';

  if (b && b.discharging) $('battNote').textContent = t('battery.noteDischarge');
  else if (sample && sample.measured && sample.measured.rapl) $('battNote').textContent = t('battery.noteRapl');
  else $('battNote').textContent = t('battery.notePlugged');
}

/* ------------------------------------------------------------------ */
/* 数据健康状态                                                        */
/* ------------------------------------------------------------------ */

function setHealth(stateName, text) {
  const pill = $('footHealth');
  if (pill) pill.dataset.state = stateName;
  const label = $('footHealthText');
  if (label) label.textContent = text;
}

function showAlert(kind, text) {
  const bar = $('alertBar');
  if (!bar) return;
  bar.hidden = false;
  bar.dataset.kind = kind;
  $('alertText').textContent = text;
  document.body.classList.add('has-alert');
}

function hideAlert() {
  const bar = $('alertBar');
  if (bar && !bar.hidden) bar.hidden = true;
  document.body.classList.remove('has-alert');
}

/** 每秒检查一次采样是否还在更新：比“永远停在正在连接”更能说明问题。 */
function updateHealth() {
  const interval = (state.settings && state.settings.intervalMs) || 2000;
  const staleAfter = Math.max(8, (interval / 1000) * 2.5);

  if (state.collectorError) {
    setHealth('error', t('health.error'));
    showAlert('error', t('alert.error', { msg: state.collectorError }));
    return;
  }
  if (!state.last || !state.lastAt) {
    setHealth('idle', t('health.waiting'));
    return;
  }

  const age = (Date.now() - state.lastAt) / 1000;
  if (age > staleAfter) {
    const n = Math.max(1, Math.round(age));
    setHealth('stale', t('health.stale', { n }));
    if (!state.lastStaleAlertAt || Date.now() - state.lastStaleAlertAt > 15000) {
      state.lastStaleAlertAt = Date.now();
      showAlert('stale', t('alert.stale', { n }));
    }
    return;
  }

  setHealth('ok', t('health.ok'));
  state.lastStaleAlertAt = 0;
  hideAlert();
}

function updateFooter() {
  const s = state.last;
  const labels = {
    battery: t('source.battery'),
    rapl: t('source.rapl'),
    sensor: t('source.sensor'),
    estimate: t('source.estimate'),
  };
  $('footSource').textContent = s
    ? t('foot.source', { v: labels[s.source] || s.source })
      + (s.est && s.est.profile === 'desktop' ? ' · ' + t('foot.desktopModel') : '')
    : t('app.connecting');
  const seconds = Math.round((state.settings ? state.settings.intervalMs : 2000) / 1000);
  $('footIntervalText').textContent = t('foot.interval', { n: seconds });
}

/* ------------------------------------------------------------------ */
/* 设置抽屉                                                            */
/* ------------------------------------------------------------------ */

function openDrawer() {
  updateRaplStatus();
  refreshProfile();
  $('drawer').classList.add('show');
  $('drawerMask').classList.add('show');
  $('drawer').setAttribute('aria-hidden', 'false');
}

/** 机型探测是异步的（要跑一次 WMI 查询），启动时可能还没结果，打开设置时补一次。 */
async function refreshProfile() {
  try {
    const p = await api.profile();
    if (!p) return;
    state.profile = p;
    updateDesktopModelNote();
    const next = gaugeFullScale(state.settings);
    if (next !== state.gaugeMax) {
      state.gaugeMax = next;
      drawGauge();
    }
  } catch { /* 忽略：探测失败就继续用默认值 */ }
}

function closeDrawer() {
  $('drawer').classList.remove('show');
  $('drawerMask').classList.remove('show');
  $('drawer').setAttribute('aria-hidden', 'true');
}

function updateRaplStatus() {
  const el = $('raplStatus');
  if (!el) return;
  const on = state.raplAvailable || !!(state.last && state.last.measured && state.last.measured.rapl);
  el.textContent = on ? t('settings.raplDetected') : t('settings.raplMissing');
  el.classList.toggle('ok', on);
}

/**
 * 机型一行 + 台式机/笔记本两套模型参数：按当前口径（自动识别 / 强制指定）切换，
 * 并在识别的机型与硬件信息上写明依据，避免用户不知道自己填的参数在算哪一套模型。
 */
function updateDesktopModelNote() {
  const desktop = isDesktopMode();
  const prof = state.profile || {};
  const forced = (state.settings || {}).deviceProfile || 'auto';
  const info = $('profileInfo');
  if (info) {
    if (forced === 'auto' && !prof.detected) {
      info.textContent = t('settings.profileUnknown');
    } else {
      const seg = [desktop ? t('settings.deviceDesktop') : t('settings.deviceLaptop')];
      if (desktop) {
        if (prof.gpuName) seg.push(t('settings.profileGpu', { v: prof.gpuName, w: Math.round(prof.gpuTdpW || 0) }));
        seg.push(t('settings.profileMonitors', { n: prof.monitors || 1 }));
      }
      if (prof.cpuTdpW) seg.push(t('settings.profileCpu', { w: Math.round(prof.cpuTdpW) }));
      info.textContent = t('settings.profileDetected', { v: seg.join(' · ') });
    }
  }
  const desktopRows = $('desktopModelRows');
  const laptopRows = $('laptopModelRows');
  if (desktopRows) desktopRows.hidden = !desktop;
  if (laptopRows) laptopRows.hidden = desktop;
}

// 固定列表：国家/地区 + 常见居民电价，不随界面语言变化。
// 中国数值：全国一档均价约 0.55；二档 = 一档 +0.05，三档 = 一档 +0.30；
// 分省为一档价（北京 0.4883、上海 0.617、广东 0.58886875、浙江 0.538、四川 0.5224、江苏约 0.5283）。
const PRICE_PRESETS = [
  { id: 'cn1', price: 0.55, currency: '¥', key: 'price.cn1' },
  { id: 'cn2', price: 0.6, currency: '¥', key: 'price.cn2' },
  { id: 'cn3', price: 0.85, currency: '¥', key: 'price.cn3' },
  { id: 'cnBj', price: 0.49, currency: '¥', key: 'price.cnBj' },
  { id: 'cnSh', price: 0.62, currency: '¥', key: 'price.cnSh' },
  { id: 'cnGd', price: 0.59, currency: '¥', key: 'price.cnGd' },
  { id: 'cnZj', price: 0.54, currency: '¥', key: 'price.cnZj' },
  { id: 'cnJs', price: 0.53, currency: '¥', key: 'price.cnJs' },
  { id: 'cnSc', price: 0.52, currency: '¥', key: 'price.cnSc' },
  { id: 'us', price: 0.16, currency: '$', key: 'price.us' },
  { id: 'ca', price: 0.18, currency: 'C$', key: 'price.ca' },
  { id: 'gb', price: 0.26, currency: '£', key: 'price.gb' },
  { id: 'de', price: 0.38, currency: '€', key: 'price.de' },
  { id: 'fr', price: 0.23, currency: '€', key: 'price.fr' },
  { id: 'jp', price: 30, currency: 'JP¥', key: 'price.jp' },
  { id: 'kr', price: 130, currency: '₩', key: 'price.kr' },
  { id: 'au', price: 0.3, currency: 'A$', key: 'price.au' },
  { id: 'sg', price: 0.3, currency: 'S$', key: 'price.sg' },
];

function presetPriceText(p) {
  const amount = p.price < 10 ? p.price.toFixed(2) : String(p.price);
  return `${p.currency}${amount}/${t('price.perUnit')}`;
}

function fillPricePreset() {
  const sel = $('setPricePreset');
  if (!sel) return;
  const s = state.settings || {};
  const current = Number(s.pricePerKwh);
  const currency = s.currency || '¥';
  const match = PRICE_PRESETS.find((p) => p.currency === currency && Math.abs(p.price - current) < 0.0005);

  sel.textContent = '';
  for (const p of PRICE_PRESETS) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${t(p.key)} · ${presetPriceText(p)}`;
    sel.appendChild(opt);
  }
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = t('price.custom');
  sel.appendChild(custom);

  sel.value = match ? match.id : 'custom';
  $('priceCustomRow').hidden = !!match;
}

function fillKeepDays() {
  const sel = $('setKeepDays');
  if (!sel || !state.settings) return;
  const cur = String(state.settings.keepDays || 90);
  sel.textContent = '';
  for (const n of [30, 60, 90, 180, 365]) {
    const opt = document.createElement('option');
    opt.value = String(n);
    opt.textContent = t('data.days', { n });
    sel.appendChild(opt);
  }
  sel.value = cur;
}

function fillSettingsForm() {
  const s = state.settings;
  fillKeepDays();
  document.querySelectorAll('[data-setting]').forEach((el) => {
    const key = el.dataset.setting;
    if (!(key in s)) return;
    if (el.type === 'checkbox') el.checked = !!s[key];
    else if (el.tagName === 'SELECT') el.value = String(s[key]);
    else el.value = String(s[key]);
  });
  fillPricePreset();

  if (!state.isPackaged) {
    const input = document.querySelector('#autostartRow input');
    input.disabled = true;
    state.autostartDisabled = true;
    $('autostartHelp').textContent = t('settings.autostartDev');
  } else {
    $('autostartHelp').textContent = '';
  }
  updateRaplStatus();
  updateDesktopModelNote();
}

function fmtSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function renderStorage() {
  const el = $('dataUsage');
  if (!el) return;
  const s = state.storage;
  if (!s || !s.files) {
    el.textContent = t('data.usageEmpty');
    return;
  }
  el.textContent = t('data.usage', { days: s.days, files: s.files, size: fmtSize(s.bytes) });
}

async function refreshStorage() {
  try {
    state.storage = await api.storage();
    renderStorage();
  } catch { /* ignore */ }
}

async function saveSettings(patch) {
  const before = state.settings ? state.settings.locale : '';
  state.settings = await api.saveSettings(patch);
  state.gaugeMax = gaugeFullScale(state.settings);
  if (state.settings.locale !== before) {
    applyLocale(state.settings.locale);
  }
  fillSettingsForm();
  updateFooter();
  state.appsSig = '';
  state.history24h = null;
  state.history30d = null;
  if (state.range !== 'live') renderChart(true);
  if (state.last) renderSample(state.last);
  drawGauge();
  refreshStorage();
}

function saveSetting(key, value) {
  return saveSettings({ [key]: value });
}

function applyLocale(locale) {
  I18n.setLocale(locale);
  I18n.apply(document);
  state.appsSig = '';
  if (state.last) renderSample(state.last);
  updateFooter();
  fillSettingsForm();
  renderChart(true);
  if (state.sysinfo) renderSysinfo();
}


/* ------------------------------------------------------------------ */
/* 电脑信息视图                                                        */
/* ------------------------------------------------------------------ */

const INFO_ICONS = {
  cpu: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2.5"/><path d="M9.5 2.5V6M14.5 2.5V6M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5"/></svg>',
  gpu: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="9" cy="12" r="2.6"/><path d="M14.5 9.5H18M14.5 12H18M14.5 14.5H18"/></svg>',
  memory: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 7V4.5M12 7V4.5M17 7V4.5M7 17v2.5M12 17v2.5M17 17v2.5"/></svg>',
  system: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 20.5h8M12 17v3.5"/></svg>',
  disk: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M4 14h16"/><circle cx="16.5" cy="17.5" r="1"/><path d="M8 7h8"/></svg>',
  battery: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="16" height="10" rx="2.5"/><path d="M21 10.5v3"/><path d="M6 10.5v3M9 10.5v3M12 10.5v3"/></svg>',
  display: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4.5" width="19" height="12.5" rx="2"/><path d="M9 21h6M12 17v4"/></svg>',
};

function fmtGB(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return t('info.unknown');
  const gb = bytes / 1073741824;
  return (gb >= 100 ? gb.toFixed(1) : gb.toFixed(2)) + ' GB';
}

function fmtMHz(mhz) {
  if (!Number.isFinite(mhz) || mhz <= 0) return t('info.unknown');
  return (mhz / 1000).toFixed(2).replace(/\.?0+$/, '') + ' GHz';
}

function infoRow(label, value) {
  const row = document.createElement('div');
  row.className = 'info-row';
  const l = document.createElement('span');
  l.textContent = label;
  const v = document.createElement('b');
  v.textContent = value;
  row.append(l, v);
  return row;
}

function infoCard({ icon, title, subtitle, rows, meter }) {
  const card = document.createElement('article');
  card.className = 'card info-card';

  const head = document.createElement('div');
  head.className = 'info-card-head';
  const ico = document.createElement('span');
  ico.className = 'info-ico';
  ico.innerHTML = INFO_ICONS[icon] || '';
  const headText = document.createElement('div');
  const h = document.createElement('h3');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = subtitle || '';
  headText.append(h, p);
  head.append(ico, headText);

  const body = document.createElement('div');
  body.className = 'info-rows';
  (rows || []).forEach(([label, value]) => body.append(infoRow(label, value)));

  if (meter) {
    const wrap = document.createElement('div');
    wrap.className = 'info-meter';
    const bar = document.createElement('div');
    bar.className = 'info-meter-bar';
    const fill = document.createElement('i');
    fill.style.width = Math.max(0, Math.min(100, meter.pct)) + '%';
    if (meter.pct >= 90) fill.classList.add('high');
    bar.append(fill);
    const note = document.createElement('span');
    note.textContent = meter.note;
    wrap.append(bar, note);
    body.append(wrap);
  }

  card.append(head, body);
  return card;
}

function renderSysinfo() {
  const grid = $('infoGrid');
  if (!grid) return;
  const d = state.sysinfo;
  grid.replaceChildren();

  if (!d || d.ok === false) {
    const p = document.createElement('p');
    p.className = 'info-empty';
    p.textContent = t('info.failed');
    grid.append(p);
    $('infoUpdated').textContent = '';
    return;
  }

  const cpu = d.cpu || {};
  const cpuRows = [[t('info.model'), cpu.name || t('info.unknown')]];
  if (cpu.cores || cpu.threads) {
    cpuRows.push([t('info.cores'), t('info.coresValue', { c: cpu.cores || '—', th: cpu.threads || '—' })]);
  }
  if (cpu.baseMhz) cpuRows.push([t('info.baseClock'), fmtMHz(cpu.baseMhz)]);
  grid.append(infoCard({ icon: 'cpu', title: 'CPU', subtitle: t('info.cpuSub'), rows: cpuRows }));

  const gpus = Array.isArray(d.gpus) ? d.gpus : [];
  const gpuRows = [];
  if (gpus.length) {
    gpus.forEach((g) => {
      gpuRows.push([t('info.model'), g.name || t('info.unknown')]);
      if (g.driver) gpuRows.push([t('info.driver'), g.driver]);
    });
  } else {
    gpuRows.push([t('info.model'), t('info.unknown')]);
  }
  grid.append(infoCard({ icon: 'gpu', title: 'GPU', subtitle: t('info.gpuSub'), rows: gpuRows }));

  const mem = d.memory || {};
  const memRows = [[t('info.totalMem'), fmtGB(mem.totalBytes)]];
  if (mem.pageFileBytes) memRows.push([t('info.pageFile'), fmtGB(mem.pageFileBytes)]);
  grid.append(infoCard({ icon: 'memory', title: t('info.memoryTitle'), subtitle: t('info.memSub'), rows: memRows }));

  const sys = d.system || {};
  const sysRows = [];
  if (sys.osName) sysRows.push([t('info.os'), sys.osName + (sys.build ? ' (' + sys.build + ')' : '')]);
  if (sys.osVersion) sysRows.push([t('info.version'), sys.osVersion]);
  if (sys.hostname) sysRows.push([t('info.hostname'), sys.hostname]);
  const machine = [sys.manufacturer, sys.model].filter(Boolean).join(' ');
  if (machine) sysRows.push([t('info.machine'), machine]);
  grid.append(infoCard({ icon: 'system', title: t('info.systemTitle'), subtitle: t('info.sysSub'), rows: sysRows }));

  const disks = Array.isArray(d.disks) ? d.disks : [];
  disks.forEach((disk) => {
    const total = Number(disk.totalBytes) || 0;
    const free = Number(disk.freeBytes) || 0;
    const used = Math.max(0, total - free);
    const pct = total ? Math.round((used / total) * 100) : 0;
    const subtitle = disk.label ? disk.letter + ': ' + disk.label : disk.letter + ':';
    grid.append(infoCard({
      icon: 'disk',
      title: t('info.storageTitle'),
      subtitle,
      rows: [[t('info.space'), fmtGB(used) + ' / ' + fmtGB(total)]],
      meter: { pct, note: t('info.free', { v: fmtGB(free) }) },
    }));
  });

  const batt = d.battery || {};
  const battRows = [];
  if (batt.fullWh) battRows.push([t('info.capacity'), fmt(batt.fullWh, 1) + ' Wh']);
  if (batt.designedWh) battRows.push([t('info.designCapacity'), fmt(batt.designedWh, 1) + ' Wh']);
  if (batt.cycles !== null && batt.cycles !== undefined) {
    battRows.push([t('info.cycles'), t('info.cyclesValue', { n: batt.cycles })]);
  }
  if (!battRows.length) battRows.push([t('info.model'), t('info.noBattery')]);
  grid.append(infoCard({ icon: 'battery', title: t('info.batteryTitle'), subtitle: t('info.battSub'), rows: battRows }));

  const displays = Array.isArray(d.displays) ? d.displays : [];
  displays.forEach((disp, index) => {
    const name = disp.monitorName || disp.model
      || (disp.internal ? t('info.internalDisplay') : t('info.displayName', { n: index + 1 }));
    const mode = (disp.width || 0) + '×' + (disp.height || 0) + (disp.refreshHz ? ' @ ' + disp.refreshHz + ' Hz' : '');
    const rows = [[t('info.model'), name], [t('info.mode'), mode]];
    if (disp.year) rows.push([t('info.year'), String(disp.year)]);
    grid.append(infoCard({
      icon: 'display',
      title: t('info.displayTitle'),
      subtitle: disp.internal ? t('info.internalDisplay') : t('info.dispSub'),
      rows,
    }));
  });

  $('infoUpdated').textContent = t('info.updated', { time: fmtClock(state.sysinfoAt) });
}

async function loadSysinfo(force) {
  const grid = $('infoGrid');
  if (!state.sysinfo && grid) {
    grid.replaceChildren();
    const p = document.createElement('p');
    p.className = 'info-empty';
    p.textContent = t('info.loading');
    grid.append(p);
  }
  try {
    const info = await api.sysinfo(!!force);
    state.sysinfo = info;
    state.sysinfoAt = Date.now();
  } catch {
    state.sysinfo = { ok: false };
  }
  renderSysinfo();
}

function setView(view) {
  state.view = view;
  document.querySelectorAll('.view-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  $('dashView').hidden = view !== 'dashboard';
  $('infoView').hidden = view !== 'info';
  if (view === 'info') {
    if (!state.sysinfo) loadSysinfo(false);
    else renderSysinfo();
  } else {
    drawGauge();
    renderChart(true);
  }
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function bootstrap() {
  const info = await api.bootstrap();
  state.settings = info.settings;
  state.profile = info.profile || null;
  state.gaugeMax = gaugeFullScale(state.settings);
  state.dataDir = info.dataDir;
  state.isPackaged = info.isPackaged;
  state.raplAvailable = !!info.raplAvailable;
  I18n.setLocale(info.locale || state.settings.locale || 'zh-CN');
  I18n.apply(document);
  $('footVersion').textContent = 'v' + info.version;
  fillSettingsForm();
  updateFooter();
  updateDesktopModelNote();
  if (!state.profile || !state.profile.detected) refreshProfile();

  state.history30d = info.daily || null;
  if (info.lastSample) {
    applySample(info.lastSample);
    // 首帧不能把启动时就已过期的样本当成"刚刚收到"
    const age = info.health && info.health.lastSampleAgeMs;
    if (Number.isFinite(age)) state.lastAt = Date.now() - age;
  }
  if (info.health && info.health.lastError) state.collectorError = info.health.lastError;

  api.onSample((sample) => applySample(sample));
  api.onError((payload) => {
    state.collectorError = (payload && payload.message) || 'unknown';
    updateHealth();
  });
  updateHealth();
  setInterval(updateHealth, 1000);

  const ro = new ResizeObserver(() => {
    drawGauge();
    renderChart();
  });
  ro.observe($('chartCanvas').parentElement);
  ro.observe($('gaugeCanvas').parentElement);

  renderChart(true);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      drawGauge();
      if (state.range !== 'live') renderChart(true);
    }
  });

  chartCanvas.addEventListener('mousemove', (event) => {
    const rect = chartCanvas.getBoundingClientRect();
    state.hover = event.clientX - rect.left;
    paintChart();
  });
  chartCanvas.addEventListener('mouseleave', () => {
    state.hover = null;
    paintChart();
  });

  $('btnSettings').addEventListener('click', openDrawer);
  $('btnCloseDrawer').addEventListener('click', closeDrawer);
  $('drawerMask').addEventListener('click', closeDrawer);
  $('btnOpenData2').addEventListener('click', () => api.openData());
  $('btnQuit').addEventListener('click', () => api.quit());

  $('btnOpenLogs').addEventListener('click', () => api.openLogs());
  $('btnOpenLogs2').addEventListener('click', () => api.openLogs());
  $('btnRetryCollector').addEventListener('click', async () => {
    const btn = $('btnRetryCollector');
    btn.disabled = true;
    try {
      await api.restartCollector();
      state.collectorError = null;
      state.lastAt = 0;
      hideAlert();
      updateHealth();
    } catch (err) {
      state.collectorError = String(err && err.message ? err.message : err);
      updateHealth();
    } finally {
      setTimeout(() => {
        btn.disabled = false;
      }, 1500);
    }
  });

  state.storage = info.storage || null;
  renderStorage();
  $('btnClearHistory').addEventListener('click', async () => {
    if (!window.confirm(t('data.confirm'))) return;
    state.storage = await api.clearHistory();
    state.history24h = null;
    state.history30d = null;
    renderStorage();
    if (state.range !== 'live') renderChart(true);
  });

  document.querySelectorAll('.view-tab').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });
  $('btnRefreshInfo').addEventListener('click', () => loadSysinfo(true));

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((el) => el.classList.remove('active'));
      tab.classList.add('active');
      state.range = tab.dataset.range;
      renderChart(true);
    });
  });

  document.querySelectorAll('[data-setting]').forEach((el) => {
    const key = el.dataset.setting;
    const apply = () => {
      let value;
      if (el.type === 'checkbox') value = el.checked;
      else if (typeof state.settings[key] === 'string') value = el.value.trim();
      else value = Number(el.value);
      if (typeof value === 'number' && !Number.isFinite(value)) return;
      saveSetting(key, value);
    };
    el.addEventListener('change', apply);
  });

  const priceSelect = $('setPricePreset');
  if (priceSelect) {
    priceSelect.addEventListener('change', () => {
      if (priceSelect.value === 'custom') {
        $('priceCustomRow').hidden = false;
        $('setPrice').focus();
        return;
      }
      const preset = PRICE_PRESETS.find((p) => p.id === priceSelect.value);
      if (!preset) return;
      $('priceCustomRow').hidden = true;
      saveSettings({ pricePerKwh: preset.price, currency: preset.currency });
    });
  }

  setInterval(() => {
    if (state.range === 'live') renderChart();
  }, 3000);

  kickGauge();
}

bootstrap().catch((err) => {
  console.error(err);
  $('statusText').textContent = t('app.initializing', { msg: err.message });
});