# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and version numbers follow [Semantic Versioning](https://semver.org/).

[简体中文](CHANGELOG.md) | English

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
