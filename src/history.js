'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const MAX_GAP_MS = 15000;   // 采样中断超过 15s 不计入电量，避免休眠时长被算进用电
const DEFAULT_KEEP_DAYS = 90;

function dayKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

function round(v, n = 3) {
  const p = Math.pow(10, n);
  return Math.round(v * p) / p;
}

function tryUnlink(file) {
  try { fs.unlinkSync(file); } catch { /* ignore */ }
}

/**
 * 一天一个文件的历史存储。
 *
 * 原始采样按 1 秒一条，一天能到几 MB；这里改为【每分钟一行】聚合：
 *   [分钟起点, 平均功率, 峰值功率, 电量 Wh, 采样数, 有数据时长 ms]
 * 旧的天文件再用 gzip 压缩（约 1/6 大小），最近 90 天通常只有 1~2 MB。
 * 旧版逐条采样的 .jsonl 会在启动时自动迁移成新格式。
 */
class History {
  constructor(dir, settings) {
    this.dir = dir;
    this.settings = settings;
    this.todayKey = dayKey(Date.now());
    this.today = { kwh: 0, samples: 0, sumW: 0, peakW: 0, measuredMs: 0 };
    this.todayLoaded = false;
    this.queue = Promise.resolve();
    this.minute = null;       // 当前这一分钟的累加器
    this.minutePrev = null;   // 当前分钟内上一个采样
    this.lastSample = null;
  }

  file(key) {
    return path.join(this.dir, key + '.jsonl');
  }

  gzFile(key) {
    return path.join(this.dir, key + '.jsonl.gz');
  }

  readDay(key) {
    for (const file of [this.file(key), this.gzFile(key)]) {
      if (!fs.existsSync(file)) continue;
      const rows = parseFile(file);
      if (rows.length) return rows;
    }
    return [];
  }

  async init() {
    fs.mkdirSync(this.dir, { recursive: true });
    this.migrate();
    await this.loadToday();
    this.prune();
  }

  /** 把旧版逐条采样（对象行）迁移成每分钟一行的紧凑格式，非当天的文件顺手 gzip。 */
  migrate() {
    let names = [];
    try { names = fs.readdirSync(this.dir).sort(); } catch { return; }
    const today = dayKey(Date.now());
    for (const name of names) {
      const m = name.match(/^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/);
      if (!m) continue;
      const key = m[1];
      const file = path.join(this.dir, name);
      const rows = parseFile(file);
      const legacy = rows.some((r) => !Array.isArray(r));
      if (!legacy && name.endsWith('.gz')) continue;        // 已经是新格式压缩文件

      if (!legacy) {
        // 新格式但还没压缩：非当天直接压缩，当天保持可追加
        if (key === today) continue;
        const body = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
        try { fs.writeFileSync(this.gzFile(key), zlib.gzipSync(body, { level: 9 })); } catch { continue; }
        tryUnlink(this.file(key));
        if (file !== this.gzFile(key)) tryUnlink(file);
        continue;
      }

      const minutes = aggregateMinutes(rows);
      if (!minutes.length) { tryUnlink(file); continue; }
      const body = minutes.map((r) => JSON.stringify(r)).join('\n') + '\n';
      if (key === today) {
        try { fs.writeFileSync(this.file(key), body); } catch { continue; }
        tryUnlink(this.gzFile(key));    // 旧版残留的压缩文件优先让位于可追加的当天文件
        if (file !== this.file(key)) tryUnlink(file);
      } else {
        try { fs.writeFileSync(this.gzFile(key), zlib.gzipSync(body, { level: 9 })); } catch { continue; }
        tryUnlink(this.file(key));
        if (file !== this.gzFile(key)) tryUnlink(file);
      }
    }
  }

  async loadToday(key = dayKey(Date.now())) {
    this.todayKey = key;
    this.today = { kwh: 0, samples: 0, sumW: 0, peakW: 0, measuredMs: 0 };
    for (const row of toMinuteRows(this.readDay(key))) {
      this.today.samples += row.n;
      this.today.sumW += row.w * row.n;
      if (row.p > this.today.peakW) this.today.peakW = row.p;
      this.today.kwh += row.e / 1000;   // 行里 e 存 Wh，累计用 kWh
      this.today.measuredMs += row.d;
    }
    this.todayLoaded = true;
    return this.snapshotToday();
  }

  /** 追加一个采样点，并更新今日累计。 */
  add(sample) {
    const key = dayKey(sample.t);
    if (key !== this.todayKey) this.rotate(key);

    this.today.samples += 1;
    this.today.sumW += sample.watts;
    if (sample.watts > this.today.peakW) this.today.peakW = sample.watts;

    if (this.lastSample) {
      const dt = sample.t - this.lastSample.t;
      if (dt > 0 && dt <= MAX_GAP_MS) {
        this.today.kwh += ((this.lastSample.watts + sample.watts) / 2) * dt / 3600000 / 1000;
        this.today.measuredMs += dt;
      }
    }
    this.lastSample = { t: sample.t, watts: sample.watts };

    this.addMinute(sample);
    return this.snapshotToday();
  }

  addMinute(sample) {
    const m = Math.floor(sample.t / MINUTE_MS) * MINUTE_MS;
    if (this.minute && this.minute.t !== m) this.flushMinute(sample.t, sample.watts);
    if (!this.minute) {
      this.minute = { t: m, wsum: 0, n: 0, peak: 0, e: 0, d: 0 };
      this.minutePrev = null;
    }
    this.minute.wsum += sample.watts;
    this.minute.n += 1;
    if (sample.watts > this.minute.peak) this.minute.peak = sample.watts;
    if (this.minutePrev) {
      const dt = sample.t - this.minutePrev.t;
      if (dt > 0 && dt <= MAX_GAP_MS) {
        this.minute.e += ((this.minutePrev.w + sample.watts) / 2) * dt / 3600000;
        this.minute.d += dt;
      }
    }
    this.minutePrev = { t: sample.t, w: sample.watts };
  }

  /** 把当前分钟写成一行；nextT/nextW 用于补上跨分钟那 1 秒的电量。 */
  flushMinute(nextT, nextW) {
    const m = this.minute;
    if (!m) return;
    if (nextT != null && nextW != null && this.minutePrev) {
      const dt = nextT - this.minutePrev.t;
      if (dt > 0 && dt <= MAX_GAP_MS) {
        m.e += ((this.minutePrev.w + nextW) / 2) * dt / 3600000;
        m.d += dt;
      }
    }
    const line = JSON.stringify([
      m.t,
      round(m.wsum / m.n, 1),
      round(m.peak, 1),
      round(m.e, 3),
      m.n,
      Math.round(m.d),
    ]) + '\n';
    const key = dayKey(m.t);
    this.queue = this.queue.then(() => fs.promises.appendFile(this.file(key), line)).catch(() => {});
    this.minute = null;
    this.minutePrev = null;
  }

  /** 跨天：写完旧分钟，压缩旧文件，重置累计。 */
  rotate(key) {
    const oldKey = this.todayKey;
    this.flushMinute();
    if (oldKey !== key) {
      const plain = this.file(oldKey);
      this.queue = this.queue.then(() => {
        try {
          if (fs.existsSync(plain)) {
            fs.writeFileSync(this.gzFile(oldKey), zlib.gzipSync(fs.readFileSync(plain), { level: 9 }));
            tryUnlink(plain);
          }
        } catch { /* ignore */ }
      }).catch(() => {});
    }
    this.todayKey = key;
    this.today = { kwh: 0, samples: 0, sumW: 0, peakW: 0, measuredMs: 0 };
    this.lastSample = null;
    this.minute = null;
    this.minutePrev = null;
  }

  flush() {
    this.flushMinute();
    return this.queue;
  }

  snapshotToday() {
    const price = this.settings.get().pricePerKwh;
    return {
      kwh: round(this.today.kwh, 3),
      wh: round(this.today.kwh * 1000, 1),
      cost: round(this.today.kwh * price, 4),
      avgW: this.today.measuredMs > 0 ? round((this.today.kwh * 3600000 * 1000) / this.today.measuredMs, 1) : 0,
      peakW: round(this.today.peakW, 1),
      samples: this.today.samples,
      date: this.todayKey,
    };
  }

  /** 最近 n 天的每日汇总（含今天）。 */
  daily(days = 30) {
    const price = this.settings.get().pricePerKwh;
    const out = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * DAY_MS);
      const key = dayKey(d.getTime());
      let kwh = 0, peak = 0, measuredMs = 0, samples = 0;
      for (const row of toMinuteRows(this.readDay(key))) {
        kwh += row.e / 1000;   // 行里 e 存 Wh
        samples += row.n;
        if (row.p > peak) peak = row.p;
        measuredMs += row.d;
      }
      out.push({
        date: key,
        kwh: round(kwh, 3),
        cost: round(kwh * price, 4),
        peakW: round(peak, 1),
        avgW: measuredMs > 0 ? round((kwh * 3600000 * 1000) / measuredMs, 1) : 0,
        samples,
      });
    }
    const last = out[out.length - 1];
    const snap = this.snapshotToday();
    if (last && last.date === snap.date) {
      last.kwh = snap.kwh;
      last.cost = snap.cost;
      last.peakW = snap.peakW;
      last.avgW = snap.avgW;
      last.samples = snap.samples;
    }
    return out;
  }

  /** 最近 hours 小时的平均功率曲线（按 bucketMinutes 聚合）。 */
  intraday(hours = 24, bucketMinutes = 5) {
    const now = Date.now();
    const start = now - hours * 3600000;
    const bucketMs = bucketMinutes * 60000;
    const buckets = new Map();
    for (const key of [dayKey(start), dayKey(now)]) {
      for (const row of toMinuteRows(this.readDay(key))) {
        if (row.t < start || row.t > now) continue;
        const b = Math.floor(row.t / bucketMs) * bucketMs;
        const cur = buckets.get(b) || { sum: 0, n: 0 };
        cur.sum += row.w * row.n;
        cur.n += row.n;
        buckets.set(b, cur);
      }
    }
    return [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([t, v]) => ({ t, w: round(v.sum / v.n, 1) }));
  }

  /** 历史数据占用情况（设置里展示）。 */
  stats() {
    let files = 0, bytes = 0, oldest = null;
    try {
      for (const name of fs.readdirSync(this.dir)) {
        const m = name.match(/^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/);
        if (!m) continue;
        try {
          bytes += fs.statSync(path.join(this.dir, name)).size;
        } catch { continue; }
        files += 1;
        if (!oldest || m[1] < oldest) oldest = m[1];
      }
    } catch { /* ignore */ }
    const days = oldest ? Math.floor((Date.now() - new Date(oldest + 'T00:00:00').getTime()) / DAY_MS) + 1 : 0;
    return { files, bytes, days };
  }

  /** 清空全部历史（保留设置）。 */
  async clear() {
    await this.queue.catch(() => {});
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (/^\d{4}-\d{2}-\d{2}\.jsonl(\.gz)?$/.test(name)) tryUnlink(path.join(this.dir, name));
      }
    } catch { /* ignore */ }
    this.today = { kwh: 0, samples: 0, sumW: 0, peakW: 0, measuredMs: 0 };
    this.lastSample = null;
    this.minute = null;
    this.minutePrev = null;
    return this.stats();
  }

  prune() {
    let keep = DEFAULT_KEEP_DAYS;
    try {
      const v = Number(this.settings.get().keepDays);
      if (Number.isFinite(v) && v >= 7) keep = Math.min(3650, Math.round(v));
    } catch { /* ignore */ }
    const cutoff = Date.now() - keep * DAY_MS;
    const today = dayKey(Date.now());
    try {
      for (const name of fs.readdirSync(this.dir)) {
        const m = name.match(/^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/);
        if (!m) continue;
        const file = path.join(this.dir, name);
        const ts = new Date(m[1] + 'T00:00:00').getTime();
        if (ts < cutoff) { tryUnlink(file); continue; }
        // 同一天同时有明文和压缩文件时，非当天保留压缩版本
        if (m[1] !== today && name.endsWith('.jsonl') && fs.existsSync(this.gzFile(m[1]))) tryUnlink(file);
      }
    } catch { /* ignore */ }
  }
}

function toMinuteRows(rows) {
  const out = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const [t, w, p, e, n, d] = r;
    if (!Number.isFinite(t) || !Number.isFinite(w)) continue;
    out.push({
      t,
      w,
      p: Number.isFinite(p) ? p : w,
      e: Number.isFinite(e) ? e : 0,
      n: Number.isFinite(n) && n > 0 ? n : 1,
      d: Number.isFinite(d) ? d : 0,
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

function aggregateMinutes(rows) {
  const map = new Map();
  let prev = null;
  for (const r of rows) {
    if (!r || typeof r.t !== 'number' || typeof r.w !== 'number') continue;
    const k = Math.floor(r.t / MINUTE_MS) * MINUTE_MS;
    let b = map.get(k);
    if (!b) { b = { t: k, wsum: 0, n: 0, peak: 0, e: 0, d: 0 }; map.set(k, b); }
    b.wsum += r.w;
    b.n += 1;
    if (r.w > b.peak) b.peak = r.w;
    if (prev) {
      const dt = r.t - prev.t;
      if (dt > 0 && dt <= MAX_GAP_MS) {
        b.e += ((prev.w + r.w) / 2) * dt / 3600000;
        b.d += dt;
      }
    }
    prev = { t: r.t, w: r.w };
  }
  return [...map.values()]
    .sort((a, b) => a.t - b.t)
    .map((b) => [b.t, round(b.wsum / b.n, 1), round(b.peak, 1), round(b.e, 3), b.n, Math.round(b.d)]);
}

function parseFile(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return []; }
  let text;
  if (file.endsWith('.gz')) {
    try { text = zlib.gunzipSync(buf).toString('utf8'); } catch { return []; }
  } else {
    text = buf.toString('utf8');
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === 'object') out.push(r);
    } catch { /* 跳过坏行 */ }
  }
  return out;
}

module.exports = { History, dayKey };
