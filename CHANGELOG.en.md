# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and version numbers follow [Semantic Versioning](https://semver.org/).

[简体中文](CHANGELOG.md) | English

## [0.3.6] - 2026-11-28

### Added

- **Desktop whole-system model**: desktops and laptops are told apart automatically (`Win32_ComputerSystem.PCSystemType` plus battery presence). On a desktop the system total is built from measured CPU package + discrete GPU + platform (board / RAM / drives / fans) + PSU conversion loss, then the monitor(s) are added at the wall side. Laptops keep the previous model. Before this, a desktop with a dGPU showed only the CPU package — roughly one third of the real draw.
- **Machine type setting**: Advanced settings now has *Machine type* (auto / desktop / laptop) and shows what was detected (CPU cap, dGPU model and TDP, monitor count).
- **Desktop parameters**: platform power, dGPU idle / max power (set 0 to take the TDP from the GPU model), per-monitor power, monitor count (0 = auto-detect), PSU efficiency.
- **dGPU recognition**: built-in TDP table for common AMD / NVIDIA / Intel Arc cards (e.g. RX 6650 XT = 180 W); dGPU power is split across processes by GPU engine usage, while the iGPU (pp1) stays measured so power already inside the CPU package is not double counted.

### Fixed

- **Desktop total read far too low**: `baseW`, `screenMaxW` and `gpuMaxW` were all laptop values (4.5 W / 7 W / 12 W iGPU); a desktop has no battery, and its dGPU and monitor(s) were not counted at all.
- **Desktop CPU estimate cap**: with no RAPL counters the CPU was estimated against 28 W (Meteor Lake-H); desktops now use the CPU's nominal TDP, and the gauge range accounts for the dGPU, monitors and PSU loss instead of saturating.

### Changed

- Settings `schemaVersion` is now 3; old configs are read and filled with the new fields automatically (nothing is reset).

## [0.3.5] - 2026-11-27

### Documentation

- Added English documentation: README.en.md and CHANGELOG.en.md, cross-linked with the Chinese versions.
- `package.json` description is now in English.

## [0.3.4] - 2026-11-27

First distributable release. (Earlier internal iterations predate the repository, so the entries below describe what this release actually contains.)

### Added

- **Live power**: on battery the system's actual discharge power is read from WMI `BatteryStatus.DischargeRate`; on AC power CPU package power is read from the RAPL `\Energy Meter(*)\Power` performance counters, with screen and platform estimated by model
- **Power breakdown**: a real-time split into CPU / GPU / disk / network / screen / other; disk read/write and download/upload rates are listed separately with their estimated power draw
- **Power by app**: the measured total is apportioned by process CPU time / GPU usage, with "System & screen" listed separately
- **Energy stats**: energy today (Wh / kWh), cost today, peak and average power, and energy used this session; charts cover the live last 5 minutes, 24-hour averages and 30-day daily energy, with hover readouts
- **Battery & system info**: charge, estimated time left, charge / discharge power; read-only WMI queries for CPU / GPU / memory / OS / disks / battery / display (cached for 5 minutes)
- **Bilingual UI**: Simplified Chinese / English, with the tray menu and tooltip following the setting
- **Tray resident**: window position / size / maximized state are remembered; launch at login (packaged builds only), starting in the tray when `--hidden` is passed
- **Visible collection problems**: a status dot turns yellow / red with a banner when samples stop or the collector errors, with one-click retry or log opening; daily logs are kept for 7 days
- **Settings**: price presets (common residential rates by country/region with automatic currency symbol, or a custom price and currency), sample interval, per-app attribution switch, always-on-top; all numeric settings are range-validated on read and write
- **History storage**: minute-level aggregation + gzip, kept for 90 days by default (30 / 60 / 90 / 180 / 365 selectable), with usage display and one-click clearing in Settings

### Changed

- **Single collector process**: five resident PowerShell collectors were merged into one (`src/collector/engine-stream.js`) that emits JSON lines and restarts on disconnect; whole-system power follows the sample interval (1 s by default), while per-app attribution refreshes every 2 s, GPU utilization every 25 s and battery full capacity every 60 s
- **Memory and CPU optimization**: the whole app went from about 1.1 GB to about 477 MB with the window open / about 300 MB in the tray. The window is destroyed on close (not hidden), the V8 young generation is tightened (`--max-semi-space-size=4`), HTTP cache and GPU shader cache are disabled, and a single-instance lock is used
- **Handles and GC**: the collector now calls `Process.Dispose()` on each process to release handles immediately and forces a GC every 10 ticks, fixing a working-set increase of about 37 MB per minute

### Fixed

- **Gauge scale drift**: the ring gauge used the peak seen in the window as its full scale, so the reading drifted; it now uses a fixed full scale with an explicit 0–60 W range hint

### Build

- Integrated [electron-builder](https://www.electron.build/) to produce a Windows x64 NSIS installer (`pnpm run dist`)
- Added `scripts/make-icon.js`, which reuses the runtime drawing code to generate `build/icon.png` / `build/icon.ico` for packaging
- Added the MIT LICENSE and pnpm workspace configuration; the README now documents the real packaging flow and links to Releases
