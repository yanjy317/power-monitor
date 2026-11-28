'use strict';
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, powerMonitor, session, screen } = require('electron');
const { Settings } = require('./src/settings');
const { History } = require('./src/history');
const { Collector } = require('./src/collector');
const i18n = require('./src/i18n');
const icon = require('./src/icon');
const sysinfo = require('./src/sysinfo');
const logger = require('./src/logger');

const APP_ID = 'com.local.powermonitor';
let mainWindow = null;
let tray = null;
let settings = null;
let history = null;
let collector = null;
let lastSample = null;
let isQuitting = false;
let trayTooltipAt = 0;
let trayMenuAt = 0;
let boundsSaveTimer = null;
// 开机自启时带 --hidden：只创建窗口，不主动弹出。
const startHidden = process.argv.includes('--hidden');
let showOnReady = !startHidden;

const t = (key, vars) => i18n.t(key, vars);

app.setAppUserModelId(APP_ID);

// 这个应用不加载任何网页，也不需要可复用的 GPU 程序缓存：
// 关掉后 Chromium 不会再往数据目录写几十 MB 的 Cache / GrShaderCache。
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-gpu-program-cache');

// 界面只有一块自绘图表，用不上独立的 GPU 进程与硬件合成：
// 关掉硬件加速 + GPU 进程内联，直接省掉一个 150~250 MB 的进程。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('in-process-gpu');
// 界面数据量很小，收紧 V8 新生代空间，避免每个进程预留十几 MB 的半空间。
app.commandLine.appendSwitch('js-flags', '--max-semi-space-size=4');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    const userData = app.getPath('userData');
    try { session.defaultSession.setSpellCheckerEnabled(false); } catch { /* 老版本忽略 */ }
    cleanCaches(userData);
    logger.init(path.join(userData, 'logs'));
    logger.capture(app);
    settings = new Settings(path.join(userData, 'settings.json'));
    const savedLocale = settings.get().locale;
    i18n.setLocale(savedLocale || app.getLocale());
    if (!savedLocale) settings.update({ locale: i18n.getLocale() });

    history = new History(path.join(userData, 'history'), settings);
    await history.init();
    collector = new Collector({ settings, history });
    collector.on('sample', onSample);
    collector.on('error', (err) => {
      logger.error('collector', err && err.message ? err.message : err);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('power:error', {
          message: err && err.message ? err.message : String(err),
        });
      }
    });

    createTray();
    // 开机自启（--hidden）时先不建窗口，托盘点击时再建，省下整个 renderer。
    if (showOnReady) createWindow();
    collector.start();
    applyAlwaysOnTop(settings.get().alwaysOnTop);
    applyAutostart(settings.get().autostart);

    powerMonitor.on('suspend', () => collector && collector.stop());
    powerMonitor.on('resume', () => {
      if (!collector) return;
      collector.start();
      history.loadToday().catch(() => {});
    });
  });

  // 最小化到托盘会把窗口整个销毁，此时绝不能退出；只有 app:quit / 托盘退出才放行。
  app.on('window-all-closed', () => {
    if (isQuitting) app.quit();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    saveWindowState();
    if (collector) collector.stop();
    if (history) history.flush();
  });
}

/** 删除 Chromium 自动生成的缓存目录（可随时重建，不含设置和历史）。 */
function cleanCaches(userData) {
  const names = [
    'Cache', 'Code Cache', 'GPUCache', 'GrShaderCache', 'ShaderCache',
    'DawnGraphiteCache', 'DawnWebGPUCache', 'GPUPersistentCache',
    'blob_storage',
  ];
  for (const name of names) {
    try { fs.rmSync(path.join(userData, name), { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** 恢复上次的窗口位置；若已不在任何显示器范围内（拔掉外接屏），退回默认尺寸。 */
function restoreBounds() {
  const saved = settings.get().windowBounds;
  const fallback = { width: 1120, height: 800 };
  if (!saved) return fallback;
  try {
    const visible = screen.getAllDisplays().some((d) => {
      const wa = d.workArea;
      return saved.x < wa.x + wa.width && saved.x + saved.width > wa.x
        && saved.y < wa.y + wa.height && saved.y + saved.height > wa.y;
    });
    return visible ? saved : fallback;
  } catch {
    return fallback;
  }
}

/** 防抖保存窗口位置/尺寸；最大化时记录还原后的 bounds。 */
function scheduleSaveBounds() {
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(saveWindowState, 500);
}

function saveWindowState() {
  if (boundsSaveTimer) { clearTimeout(boundsSaveTimer); boundsSaveTimer = null; }
  if (!settings || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    const maximized = mainWindow.isMaximized();
    const bounds = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    settings.update({ windowBounds: bounds, windowMaximized: maximized });
  } catch (err) {
    logger.error('window-state', err);
  }
}

function createWindow() {
  const bounds = restoreBounds();
  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 940,
    minHeight: 680,
    show: false,
    title: t('app.title'),
    backgroundColor: '#070b11',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#070b11', symbolColor: '#94a6ba', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.setAlwaysOnTop(!!settings.get().alwaysOnTop);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (!showOnReady) return;
    if (settings.get().windowMaximized) mainWindow.maximize();
    mainWindow.show();
  });
  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) {
    mainWindow.on(event, scheduleSaveBounds);
  }
  mainWindow.on('close', (event) => {
    saveWindowState();
    if (!isQuitting && settings.get().minimizeToTray) {
      event.preventDefault();
      // 只 hide 的话 renderer 依旧占着 100 MB 以上；直接销毁，托盘点击时重建。
      const win = mainWindow;
      mainWindow = null;
      try { win.destroy(); } catch { /* 忽略 */ }
      refreshTrayMenu();
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createTray() {
  const image = nativeImage.createFromBuffer(icon.png(32)).resize({ width: 16, height: 16 });
  tray = new Tray(image);
  tray.setToolTip(t('app.title'));
  tray.on('click', () => toggleWindow());
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  const snap = history ? history.snapshotToday() : null;
  const cur = settings.get().currency || '¥';

  let todayLabel;
  if (snap) {
    const useKwh = snap.wh >= 1000;
    const value = useKwh ? snap.kwh.toFixed(2) : snap.wh.toFixed(0);
    const unit = useKwh ? t('units.kwh') : t('units.wh');
    todayLabel = t('tray.today', { v: value, unit, cost: cur + snap.cost.toFixed(2) });
  } else {
    todayLabel = t('tray.noData');
  }

  const menu = Menu.buildFromTemplate([
    {
      label: lastSample ? t('tray.current', { v: lastSample.watts.toFixed(1) }) : t('tray.collecting'),
      enabled: false,
    },
    { label: todayLabel, enabled: false },
    { type: 'separator' },
    { label: mainWindow && mainWindow.isVisible() ? t('tray.hide') : t('tray.show'), click: () => toggleWindow() },
    { label: t('tray.openData'), click: () => shell.openPath(app.getPath('userData')) },
    { type: 'separator' },
    { label: t('tray.quit'), click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

function toggleWindow() {
  if (!mainWindow) { showOnReady = true; return createWindow(); }
  if (mainWindow.isVisible()) mainWindow.hide();
  else { mainWindow.show(); mainWindow.focus(); }
}

function showWindow() {
  showOnReady = true;
  if (!mainWindow) createWindow();
  else { mainWindow.show(); mainWindow.focus(); }
}

function onSample(sample) {
  lastSample = sample;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('power:sample', sample);
  }
  const now = Date.now();
  if (now - trayTooltipAt > 4000 && tray) {
    trayTooltipAt = now;
    const percent = sample.battery && sample.battery.percent !== null
      ? t('tray.battery', { p: Math.round(sample.battery.percent) })
      : '';
    tray.setToolTip(t('app.title') + ' · ' + t('tray.current', { v: sample.watts.toFixed(1) }) + percent);
  }
  // 重建托盘菜单比更新 tooltip 贵得多（每项都要走 i18n + 操作系统菜单对象），
  // 而菜单内容变化很慢：30 秒刷新一次足够。
  if (now - trayMenuAt > 30000 && tray) {
    trayMenuAt = now;
    refreshTrayMenu();
  }
}

function applyAlwaysOnTop(flag) {
  if (mainWindow) mainWindow.setAlwaysOnTop(!!flag);
}

function applyAutostart(flag) {
  if (!app.isPackaged) return;
  try {
    app.setLoginItemSettings({ openAtLogin: !!flag, path: process.execPath, args: ['--hidden'] });
  } catch (err) {
    console.error('设置开机自启失败:', err.message);
  }
}

ipcMain.handle('app:bootstrap', () => ({
  version: app.getVersion(),
  dataDir: app.getPath('userData'),
  isPackaged: app.isPackaged,
  platform: process.platform,
  locale: i18n.getLocale(),
  raplAvailable: collector ? collector.raplAvailable : false,
  health: collector ? collector.getHealth() : null,
  profile: collector ? collector.getProfile() : null,
  settings: settings.get(),
  lastSample,
  today: history.snapshotToday(),
  daily: history.daily(30),
  storage: history.stats(),
}));

ipcMain.handle('app:sysinfo', async (_event, force) => {
  const base = await sysinfo.collect(!!force);
  if (!base) return { ok: false, displays: [] };
  return { ok: true, ...base, displays: mapDisplays(base.monitors) };
});

/** DIP × 缩放 常有 ±0.5px 抖动（如 1707×1.5=2560.5），贴近偶数时取偶数，避免 2561×1601。 */
function physicalPixels(value) {
  const rounded = Math.round(value);
  const even = Math.round(value / 2) * 2;
  return Math.abs(rounded - even) <= 1 ? even : rounded;
}

function mapDisplays(monitors) {
  let list = [];
  try { list = screen.getAllDisplays(); } catch { list = []; }
  const primaryId = (() => {
    try { return screen.getPrimaryDisplay().id; } catch { return null; }
  })();
  const used = new Set();
  return list.map((d) => {
    const scale = d.scaleFactor || 1;
    const size = d.size || { width: 0, height: 0 };
    const width = physicalPixels(size.width * scale);
    const height = physicalPixels(size.height * scale);
    const key = width + 'x' + height;
    // 先用「当前分辨率出现在该显示器的支持模式表里」配对，比设备名可靠。
    let match = monitors.find((m) => !used.has(m) && m.modes.includes(key));
    if (!match) {
      const label = String(d.label || '');
      match = monitors.find((m) => !used.has(m) && m.code && label.includes(m.code));
    }
    if (!match) match = monitors.find((m) => !used.has(m));
    if (match) used.add(match);
    return {
      id: d.id,
      primary: d.id === primaryId,
      width,
      height,
      refreshHz: Math.round(d.displayFrequency || 0),
      internal: !!d.internal,
      monitorName: match ? match.name : '',
      manufacturer: match ? match.manufacturer : '',
      model: match ? match.code : '',
      year: match ? match.year : null,
    };
  });
}

ipcMain.handle('app:profile', () => (collector ? collector.getProfile() : null));

ipcMain.handle('app:storage', () => history.stats());

ipcMain.handle('app:clear-history', async () => {
  const stats = await history.clear();
  if (tray) refreshTrayMenu();
  return stats;
});

ipcMain.handle('app:history', (_event, opts) => {
  const mode = (opts && opts.mode) || '24h';
  if (mode === '30d') return { mode, daily: history.daily(30) };
  const hours = (opts && opts.hours) || 24;
  return { mode: '24h', points: history.intraday(hours, 5) };
});

ipcMain.handle('app:save-settings', (_event, patch) => {
  const before = settings.get();
  const next = settings.update(patch);
  if (next.intervalMs !== before.intervalMs || next.perApp !== before.perApp) {
    if (collector) collector.restart();
  }
  if (next.alwaysOnTop !== before.alwaysOnTop) applyAlwaysOnTop(next.alwaysOnTop);
  if (next.autostart !== before.autostart) applyAutostart(next.autostart);
  if (next.keepDays !== before.keepDays && history) history.prune();
  if (next.locale !== before.locale) {
    i18n.setLocale(next.locale);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(t('app.title'));
    refreshTrayMenu();
    if (tray && lastSample) {
      tray.setToolTip(t('app.title') + ' · ' + t('tray.current', { v: lastSample.watts.toFixed(1) }));
    }
  }
  return next;
});

ipcMain.handle('app:open-data', () => shell.openPath(app.getPath('userData')));

ipcMain.handle('app:open-logs', () => {
  const dir = logger.getDir();
  if (!dir) return null;
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  return shell.openPath(dir);
});

ipcMain.handle('app:restart-collector', () => {
  if (collector) collector.restart();
  return collector ? collector.getHealth() : null;
});

ipcMain.handle('app:open-external', (_event, url) => {
  if (typeof url === 'string' && /^https?:/.test(url)) return shell.openExternal(url);
  return null;
});

ipcMain.handle('app:quit', () => { isQuitting = true; app.quit(); });
