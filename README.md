# 功耗监视器 (Power Monitor)

一个常驻 Windows 托盘的桌面小应用：实时显示电脑当前功耗、按部件与应用拆分功耗、查看磁盘读写与网络上下行速率，统计今日用电量与电费，并保留历史曲线。支持简体中文 / English。

- Electron 45 + 原生 JavaScript，无前端框架、无运行时依赖
- CPU 功耗尽量读**真实硬件计数器**：Windows 自带的 RAPL「Energy Meter」性能计数器，普通用户即可读取，不需要驱动或管理员
- 磁盘 / 网络吞吐来自 Windows 性能计数器（同样无需驱动），功耗按吞吐量估算
- 通过 WMI 读取电池 / 亮度信息；数据只保存在本机

![界面预览](docs/screenshot.png)

<sub>English UI: [docs/screenshot-en.png](docs/screenshot-en.png)</sub>

![电脑信息页](docs/screenshot-info.png)

<sub>English: [docs/screenshot-info-en.png](docs/screenshot-info-en.png)</sub>

## 功能

- **实时功耗**：电池供电时读取系统的整机放电功率（实测）；插电时 CPU 封装功率来自 RAPL 实测，屏幕与平台按模型估算。检测到 LibreHardwareMonitor 时可进一步校准
- **功耗构成**：CPU / GPU / 磁盘 / 网络 / 屏幕 / 其他六部分实时拆分
- **磁盘与网络**：磁盘读取、磁盘写入、网络下载、网络上传四项速率实时显示，并给出各自的估算功耗
- **按应用功耗**：按各进程的 CPU / GPU 占用比例，把实测总功率分摊到应用（前三名一眼可见），并单列「系统与屏幕」
- **用电统计**：今日用电（Wh / 度）、今日电费、峰值、平均功率、本次会话用电
- **历史曲线**：最近 5 分钟实时曲线、近 24 小时平均功率、近 30 天每日用电；鼠标移到曲线上可查看该点的时间与功率（30 天视图显示当天用电量）
- **顺滑更新**：应用功耗列表按应用复用行，条形长度与名次变化都带过渡动画，不会每秒闪一下
- **电池信息**：电量百分比、预计可用时间、充放电功率
- **电脑信息**：顶部「信息」页展示 CPU / GPU / 内存 / 系统 / 各磁盘容量 / 电池 / 显示器等硬件与系统配置（WMI 只读查询，5 分钟缓存）
- **多语言**：设置里切换简体中文 / English，托盘菜单与提示同步切换
- **托盘常驻**：托盘提示显示当前功耗与今日用电，关闭窗口不退出
- **可调参数**：语言、电价（按国家/地区内置常见居民电价，选中即自动带上货币符号，也可自定义电价与货币）、采样间隔、按进程归因开关、窗口置顶、开机自启（打包后）；估算参数收在「高级设置」里，一般无需改动

## 数据来源与精度

| 场景 | 数据来源 | 精度 |
| --- | --- | --- |
| 电池放电 | WMI `BatteryStatus.DischargeRate` | 整机实测 |
| 插电 · CPU | RAPL：`\Energy Meter(*)\Power` 计数器（pp0 核心 / pp1 核显 / pkg 封装） | CPU 封装实测，无需管理员 |
| 插电 · GPU | RAPL pp1，或按 GPU Engine 计数器占用比例分摊 | 核显实测 / 估算 |
| 插电 · 屏幕 / 平台 | 屏幕亮度 + 平台基础功耗模型 | 估算，可调参数 |
| 磁盘吞吐 | Win32_PerfFormattedData_PerfDisk_PhysicalDisk（_Total） | 吞吐实测（系统计数器） |
| 网络吞吐 | Win32_PerfFormattedData_Tcpip_NetworkInterface 汇总物理网卡 | 吞吐实测（系统计数器） |
| 磁盘 / 网络功耗 | 按吞吐量线性插值（写操作按 1.5 倍计权） | 估算，不是硬件实测 |
| 按应用 | 按进程 CPU 时间 / GPU 占用比例分摊实测总量 | 估算归因，不是逐进程实测 |

**关于 RAPL**：Windows 会通过性能计数器暴露 Intel / AMD 处理器的 RAPL 能量计量点（`Energy Meter` 计数器集），
本应用可用普通用户权限读取，无需安装驱动。若你的机器没有这组计数器（部分旧平台 / 虚拟机），
CPU 部分会自动退回估算模型，界面右下角与设置里会注明当前数据源。

Windows 不公开插电状态下的整机输入功率，因此插电时无法给出仪表级整机读数；CPU 封装部分仍是实测值。
若需要更完整的传感器数据，可安装 [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)，
在 Options 中打开 *Web Server*（默认端口 8085），应用会自动探测并用其读数校准。

> 估算参数收在「设置 → 高级设置」里，一般无需改动：CPU 满载功耗默认 28 W（Meteor Lake-H 级别），
> 核显满载默认 12 W，屏幕满亮度默认 7 W，平台基础功耗默认 4.5 W（已含存储 / 网卡待机，磁盘与网络功耗只叠加超出待机的部分）。
> 磁盘、网络功耗模型固定在 src/collector/estimator.js 的 DEFAULT_IO_MODEL：磁盘待机 0.25 W、满载 6 W（300 MB/s 等效吞吐），
> Wi-Fi 待机 0.9 W、满载 4 W（60 MB/s 等效吞吐），有线待机 0.5 W、满载 2.5 W（500 MB/s 等效吞吐）。

## 运行

要求 Windows 10/11，自带 PowerShell 5.1 即可，不需要管理员权限。

```bash
pnpm install
pnpm start
```

无界面自检（采样 12 秒并打印结果）：

```bash
pnpm probe
```

> 如果终端里设置了 `ELECTRON_RUN_AS_NODE=1`（某些 IDE / 工具链会这样做），Electron 会退化成 Node 运行。
> `scripts/launch-dev.js` 已经处理了这种情况；直接用 `pnpm start` 时请确认该变量未设置。

## 目录结构

```
power-monitor/
├─ main.js                     Electron 主进程：窗口、托盘、IPC、生命周期、多语言
├─ preload.js                  contextBridge 暴露给渲染进程的 API
├─ src/
│  ├─ i18n.js                  中英文案表与 [data-i18n] 翻译（主进程 / 渲染进程共用）
│  ├─ collector/
│  │  ├─ index.js              采样聚合：数据源选择、功耗合成、平滑、归因调度
│  │  ├─ loop-stream.js        常驻 PowerShell 子进程基类（JSON 行输出、断线重启）
│  │  ├─ battery-stream.js     WMI 电池数据
│  │  ├─ rapl-stream.js        RAPL「Energy Meter」性能计数器（CPU 实测）
│  │  ├─ proc-stream.js        进程 CPU 时间 / 内存采样
│  │  ├─ gpu-stream.js         GPU Engine 计数器（按进程 GPU 占用）
│  │  ├─ io-stream.js          磁盘 / 网络吞吐性能计数器
│  │  ├─ attribution.js        CPU / GPU 占用 → 按应用分摊功耗
│  │  ├─ estimator.js          CPU + 屏幕 + 平台 + 磁盘 / 网络的功耗估算模型
│  │  └─ sensors.js            LibreHardwareMonitor 传感器读取（可选）
│  ├─ sysinfo.js               电脑信息采集（WMI 只读查询 + 5 分钟缓存）
│  ├─ history.js               历史存储（分钟聚合 + gzip）、按天积分、聚合查询
│  ├─ settings.js              设置读写
│  └─ icon.js                  运行时生成托盘 / 应用图标（PNG）
├─ renderer/
│  ├─ index.html
│  ├─ styles.css
│  └─ app.js                   仪表盘、电脑信息页、Canvas 图表、应用功耗列表、设置抽屉
└─ scripts/
   ├─ probe.js                 无界面采样自检
   ├─ launch-dev.js            开发期后台启动 Electron
   ├─ cdp-eval.js              CDP 调试辅助
   └─ cdp-shot.js              CDP 截图辅助（--tall 截完整仪表盘）
```

## 数据存储

- Windows：`%APPDATA%\功耗监视器\`
  - `settings.json`：用户设置
  - `history\YYYY-MM-DD.jsonl`：当天文件，每分钟一行 `[分钟起点, 平均 W, 峰值 W, 电量 Wh, 采样数, 时长 ms]`
  - `history\YYYY-MM-DD.jsonl.gz`：过完那一天后自动压缩（通常 10~20 KB / 天）
- 历史默认保留 90 天（设置里可选 30 / 60 / 90 / 180 / 365 天），启动时自动清理；设置里可查看历史占用并一键清理
- 浏览器缓存与 GPU 着色器缓存已关闭，数据目录只保留设置和历史记录（旧版本残留的几 MB 缓存会在下次启动时清掉）
- 采样中断超过 15 秒（休眠 / 关机）不计入用电量，避免电量虚高

> 为什么按分钟汇总：原来 1 秒一条、一天约 3 MB，90 天要 250 MB 以上；按分钟一行并压缩后同样 90 天通常只要 1~2 MB，而仪表盘最多只用到 5 分钟粒度，精度基本无损。

## 打包

目前未引入打包工具。需要分发时可加 `electron-builder`：

```bash
pnpm add -D electron-builder
pnpm exec electron-builder --win nsis
```

打包后「开机自动启动」才会生效（开发模式下该开关禁用）。

## 后续计划

- 分时（峰谷）电价的自动计算
- 按应用功耗的历史排行与导出
- 月度报表导出 CSV / PDF
- 桌面 / 笔记本预设一键切换估算参数
