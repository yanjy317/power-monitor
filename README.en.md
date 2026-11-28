# Power Monitor (功耗监视器)

[简体中文](README.md) | English · [Changelog](CHANGELOG.en.md)

A small desktop app that lives in the Windows tray: it shows your current power draw in real time, breaks power down by component and by app, shows disk I/O and network rates, tracks today's energy use and cost, and keeps history charts. Simplified Chinese / English UI.

- Electron 45 + vanilla JavaScript — no frontend framework, no runtime dependencies
- Collection uses just **one** resident PowerShell process (RAPL / battery / processes / GPU / disk & network sampled together); it stays around 100 MB, and the whole app in tray state is about 300 MB
- CPU power reads **real hardware counters** wherever possible: Windows' built-in RAPL "Energy Meter" performance counters, readable as a normal user with no driver and no admin rights
- Disk / network throughput also comes from Windows performance counters (again driver-free); their power draw is estimated from throughput
- Battery and brightness come from WMI; data never leaves this machine

![Dashboard](docs/screenshot-en.png)

<sub>中文界面: [docs/screenshot.png](docs/screenshot.png)</sub>

![System info page](docs/screenshot-info-en.png)

<sub>中文: [docs/screenshot-info.png](docs/screenshot-info.png)</sub>

## Features

- **Live power**: on battery the app reads the system's actual discharge power (measured); on AC power the CPU package power is measured via RAPL, while screen and platform are model estimates. Desktops automatically switch to the desktop whole-system model (measured CPU + dGPU + platform + PSU loss, plus monitors at the wall side), so a machine with a discrete GPU no longer shows only the CPU's 20–30 W. Readings can be further calibrated when LibreHardwareMonitor is detected
- **Power breakdown**: a real-time split into CPU / GPU / disk / network / screen / other
- **Disk & network**: disk read, disk write, download and upload rates, each with its estimated power draw
- **Power by app**: the measured total is apportioned across processes by CPU / GPU usage (the top three are immediately visible), with "System & screen" listed separately
- **Energy stats**: energy today (Wh / kWh), cost today, peak and average power, and energy used this session
- **Trend charts**: a live 5-minute chart, 24-hour average power, and 30-day daily energy; hover the chart to see the time and power at that point (the 30-day view shows that day's energy)
- **Smooth updates**: the per-app list reuses rows and animates both bar length and rank changes, so it does not flicker once a second
- **Battery info**: charge percentage, estimated time left, charge / discharge power
- **System info**: the top "Info" tab shows CPU / GPU / memory / OS / per-disk capacity / battery / display and other hardware and system details (read-only WMI queries, cached for 5 minutes)
- **Bilingual**: switch between Simplified Chinese and English in Settings; the tray menu and tooltip follow
- **Tray resident**: the tray tooltip shows current power and today's energy; closing the window does not quit. Window position / size / maximized state are remembered, and autostart with `--hidden` starts in the tray only
- **Visible collection problems**: if samples stop arriving past a threshold or the collector reports an error, the status dot at the bottom turns yellow / red with a banner, and you can retry collection or open the logs in one click
- **Low-overhead collection**: all data sources are merged into a single resident PowerShell process (the old version used five); whole-system power updates at the sample interval (1 s by default), while per-process attribution refreshes every 2 s, GPU utilization every 25 s, and battery full capacity every 60 s. Measured: the collector uses about 100 MB and about 6.7% of one core; the whole app is about 8% of one core (roughly 1% on an 8-core machine)
- **Adjustable settings**: language, electricity price (common residential rates by country/region, with the currency symbol filled in automatically, or a custom price and currency), sample interval, per-app attribution on/off, always-on-top, and launch at login (packaged builds). Estimate parameters live under "Advanced settings" and normally need no changes. Every numeric setting is range-validated on read and write, so a hand-edited config cannot set an illegal sample interval or price

## Data sources & accuracy

| Scenario | Source | Accuracy |
| --- | --- | --- |
| Battery discharge | WMI `BatteryStatus.DischargeRate` | Measured, whole system |
| AC · CPU | RAPL: `\Energy Meter(*)\Power` counters (pp0 cores / pp1 iGPU / pkg package) | CPU package measured, no admin needed |
| AC · iGPU | RAPL pp1, or apportioned by GPU Engine counter usage | iGPU measured / estimated |
| AC · laptop screen / platform | Screen brightness + platform baseline model | Estimated, tunable |
| AC · desktop whole system | CPU package + dGPU (model TDP scaled by usage) + platform + PSU loss, monitors added at the wall side; machine type from `PCSystemType` and battery presence | CPU part measured, rest estimated, tunable |
| Disk throughput | Windows performance counters, PhysicalDisk (_Total); rates from raw counter differences over time | Measured throughput (system counters) |
| Network throughput | Windows performance counters, Network Interface, summed over physical NICs | Measured throughput (system counters) |
| Disk / network power | Linear interpolation by throughput (writes weighted 1.5×) | Estimated, not hardware-measured |
| Per app | Measured total apportioned by process CPU time / GPU usage | Estimated attribution, not measured per process |

**About RAPL**: Windows exposes Intel / AMD RAPL energy metering points through performance counters (the `Energy Meter` counter set), and this app reads them with normal user rights — no driver installation required. If your machine lacks these counters (some older platforms / virtual machines), the CPU part automatically falls back to the estimation model, and the bottom-right corner of the window and the Settings page show the current data source.

Windows does not expose whole-system input power while plugged in, so there is no meter-grade whole-machine reading on AC power; the CPU package part is still measured.
A desktop has no battery, so its total is assembled from measured CPU + dGPU + platform + PSU loss: the dGPU is estimated from its model TDP and GPU engine usage, platform power and PSU efficiency come from your settings, and each monitor is added at the wall side.
All of these are tunable under "Settings → Advanced settings" — one reading against a wall meter is enough to bring the error down.
For fuller sensor data you can install [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor), enable *Web Server* under Options (port 8085 by default), and the app will detect it and calibrate with its readings.

> Estimate parameters live under "Settings → Advanced settings" and normally need no changes: CPU full-load power defaults to 28 W (Meteor Lake-H class),
> iGPU full load defaults to 12 W, screen at full brightness to 7 W, platform baseline to 4.5 W (already includes storage / NIC idle — disk and network power only add the part above idle).
> Desktops have their own set: platform power 18 W (board / RAM / drives / fans), dGPU idle 8 W, dGPU max taken from the GPU model's TDP
> (RX 6650 XT = 180 W, or override it), 30 W per monitor, monitor count auto-detected, PSU efficiency 88%.
> The total is the wall side: `(CPU + dGPU + platform + disk + network) ÷ PSU efficiency + monitors`, so "Other" includes the PSU conversion loss.
> The disk and network power model is fixed in DEFAULT_IO_MODEL in src/collector/estimator.js: disk idle 0.25 W, full load 6 W (300 MB/s equivalent throughput),
> Wi-Fi idle 0.9 W, full load 4 W (60 MB/s), wired idle 0.5 W, full load 2.5 W (500 MB/s).

## Resource usage

The app lives in the tray, so memory and CPU are the two costs that must stay under control. Since v0.3.4 the five collector processes were merged into one, and Chromium / V8 reservations were tightened. Measured on this machine (Windows 11 / 8-core laptop, steady state):

| State | Processes | Total working set |
| --- | --- | --- |
| Window open (steady) | Main ~157 MB + Network Service 50 MB + renderer ~143 MB + collector 107 MB | **≈ 477 MB** |
| Minimized to tray (window destroyed) | Main ~150 MB + Network Service 50 MB + collector ~100 MB | **≈ 300–315 MB** |

- **Collector process**: one PowerShell process, steady at 100–109 MB (no growth over minutes), about 6.7% of one core (~0.8% on an 8-core machine)
- **Whole app**: about 8% of one core (collector 6.7% / renderer 1% / main 0.5% / Network Service 0%)
- **Closing frees it**: minimizing to tray destroys the window (it is not hidden), so the renderer's ~140 MB is returned immediately; clicking the tray icon rebuilds the window
- **The Electron baseline**: a blank Electron window (zero app code) measured 514 MB with default settings on this machine, 459 MB with hardware acceleration off, and about 365 MB with hardware acceleration off plus in-process-gpu (the configuration this app uses). So "whole app < 50 MB" is unreachable on Electron — that tier requires switching to Tauri / a native Win32 stack
- Other switches are in main.js: `--max-semi-space-size=4` to tighten the renderer's young generation, HTTP cache and GPU shader cache disabled, single-instance lock, window destroyed on close

> The collector's 100 MB is mostly PowerShell 5.1's own baseline (an empty powershell.exe is about 60–90 MB).
> There used to be a hidden problem too: the old implementation called Get-Process every second, producing many temporary objects, and the working set climbed about 37 MB per minute until GC brought it back.
> It now calls Process.Dispose() on each process to release handles immediately and forces a GC every 10 ticks, so the working set stays flat.

## Running

Requires Windows 10/11 with the bundled PowerShell 5.1; no admin rights needed.

```bash
pnpm install
pnpm start
```

Headless self-check (samples for 12 seconds and prints the result):

```bash
pnpm probe
```

> If `ELECTRON_RUN_AS_NODE=1` is set in your terminal (some IDEs / toolchains do this), Electron degrades to Node.
> `scripts/launch-dev.js` already handles that case; when running `pnpm start` directly, make sure the variable is not set.

## Project layout

```
power-monitor/
├─ main.js                     Electron main process: window, tray, IPC, lifecycle, i18n
├─ preload.js                  API exposed to the renderer via contextBridge
├─ src/
│  ├─ i18n.js                  Chinese/English message tables and [data-i18n] translation (shared by main and renderer)
│  ├─ collector/
│  │  ├─ index.js              Sample aggregation: source selection, power synthesis, smoothing, attribution scheduling
│  │  ├─ engine-stream.js      Single-process collection engine: RAPL / battery / processes / GPU / disk & network
│  │  │                        merged into one resident PowerShell process (JSON lines, restart on disconnect)
│  │  ├─ attribution.js        CPU / GPU usage → per-app power apportioning
│  │  ├─ estimator.js          CPU + screen + platform + disk / network power model (incl. desktop total / dGPU)
│  │  ├─ profile.js            Machine detection: desktop / laptop, dGPU model & TDP, monitor count, CPU TDP
│  │  └─ sensors.js            LibreHardwareMonitor sensor reader (optional)
│  ├─ sysinfo.js               System info collection (read-only WMI queries + 5-minute cache)
│  ├─ history.js               History storage (minute aggregation + gzip), daily integration, aggregate queries
│  ├─ settings.js              Settings read/write (type + range validation, window position)
│  ├─ logger.js                Runtime logs (daily files, kept 7 days, crash hooks)
│  └─ icon.js                  Runtime generation of tray / app icons (PNG)
├─ renderer/
│  ├─ index.html
│  ├─ styles.css
│  └─ app.js                   Dashboard, system info page, Canvas charts, per-app power list, settings drawer
└─ scripts/
   ├─ probe.js                 Headless sampling self-check
   ├─ launch-dev.js            Background-launch Electron during development
   ├─ cdp-eval.js              CDP debugging helper
   └─ cdp-shot.js              CDP screenshot helper (`--tall` captures the whole dashboard)
```

## Data storage

- Windows: `%APPDATA%\功耗监视器\`
  - `settings.json`: user settings (including window position and maximized state)
  - `history\YYYY-MM-DD.jsonl`: the current day, one line per minute `[minute start, avg W, peak W, energy Wh, sample count, duration ms]`
  - `history\YYYY-MM-DD.jsonl.gz`: compressed automatically after the day ends (typically 10–20 KB per day)
  - `logs\app-YYYY-MM-DD.log`: runtime logs, kept for the last 7 days; "Open logs" in the settings drawer or the stale-data banner opens them directly
- History is kept for 90 days by default (30 / 60 / 90 / 180 / 365 available in Settings) and cleaned automatically at startup; Settings shows history usage and offers one-click clearing
- Browser cache and GPU shader cache are disabled, so the data folder holds only settings, logs and history (a few MB of leftover cache from older versions is cleaned at the next start)
- Sampler gaps longer than 15 seconds (sleep / shutdown) are not counted toward energy, so readings cannot drift high; "This session" Wh and duration come from the same integration and reset together when collection restarts, so the numbers always agree

> Why aggregate per minute: the original one-sample-per-second format was about 3 MB per day — over 250 MB for 90 days; one line per minute, gzipped, is typically just 1–2 MB for the same 90 days, and the dashboard only ever needs 5-minute granularity, so precision is essentially unchanged.

## Packaging & distribution

[electron-builder](https://www.electron.build/) is integrated; the output is a Windows x64 NSIS installer, and official installers are on [Releases](https://github.com/yanjy317/power-monitor/releases).

```bash
pnpm install
pnpm run dist    # outputs dist/power-monitor-Setup-<version>.exe
```

- The app icon is drawn at runtime by `src/icon.js`; `scripts/make-icon.js` reuses the same drawing code to generate `build/icon.png` and `build/icon.ico` for packaging (already committed — normally no need to re-run)
- The installer is not code-signed, so Windows SmartScreen may show a warning on first run ("More info → Run anyway")
- "Launch at login" only takes effect in installed builds (the switch is disabled in dev mode)

## Roadmap

- Automatic time-of-use (peak / off-peak) pricing
- History rankings and export of power by app
- Monthly report export to CSV / PDF
- One-click desktop / laptop presets for the estimate parameters
- Evaluate a Tauri / native rewrite to bring resident memory down to the 60 MB range
