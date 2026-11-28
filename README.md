# 功耗监视器 (Power Monitor)

[English](README.en.md) | 简体中文 · [更新日志](CHANGELOG.md)

一个常驻 Windows 托盘的桌面小应用：实时显示电脑当前功耗、按部件与应用拆分功耗、查看磁盘读写与网络上下行速率，统计今日用电量与电费，并保留历史曲线。支持简体中文 / English。

- Electron 45 + 原生 JavaScript，无前端框架、无运行时依赖
- 采集只用 **1 个**常驻 PowerShell 进程（RAPL / 电池 / 进程 / GPU / 磁盘网络合并采样）；常驻内存约 100 MB，整个应用托盘态约 300 MB
- CPU 功耗尽量读**真实硬件计数器**：Windows 自带的 RAPL「Energy Meter」性能计数器，普通用户即可读取，不需要驱动或管理员
- 磁盘 / 网络吞吐来自 Windows 性能计数器（同样无需驱动），功耗按吞吐量估算
- 通过 WMI 读取电池 / 亮度信息；数据只保存在本机

![界面预览](docs/screenshot.png)

<sub>English UI: [docs/screenshot-en.png](docs/screenshot-en.png)</sub>

![电脑信息页](docs/screenshot-info.png)

<sub>English: [docs/screenshot-info-en.png](docs/screenshot-info-en.png)</sub>

## 功能

- **实时功耗**：电池供电时读取系统的整机放电功率（实测）；插电时 CPU 封装功率来自 RAPL 实测，屏幕与平台按模型估算。台式机会自动切到「台式机整机模型」：CPU 实测 + 独立显卡 + 平台 + 电源转换损耗，再把显示器按插座侧功耗加上，带独显的机器不再只显示 CPU 那二三十瓦。检测到 LibreHardwareMonitor 时可进一步校准
- **功耗构成**：CPU / GPU / 磁盘 / 网络 / 屏幕 / 其他六部分实时拆分
- **磁盘与网络**：磁盘读取、磁盘写入、网络下载、网络上传四项速率实时显示，并给出各自的估算功耗
- **按应用功耗**：按各进程的 CPU / GPU 占用比例，把实测总功率分摊到应用（前三名一眼可见），并单列「系统与屏幕」
- **用电统计**：今日用电（Wh / 度）、今日电费、峰值、平均功率、本次会话用电
- **历史曲线**：最近 5 分钟实时曲线、近 24 小时平均功率、近 30 天每日用电；鼠标移到曲线上可查看该点的时间与功率（30 天视图显示当天用电量）
- **顺滑更新**：应用功耗列表按应用复用行，条形长度与名次变化都带过渡动画，不会每秒闪一下
- **电池信息**：电量百分比、预计可用时间、充放电功率
- **电脑信息**：顶部「信息」页展示 CPU / GPU / 内存 / 系统 / 各磁盘容量 / 电池 / 显示器等硬件与系统配置（WMI 只读查询，5 分钟缓存）
- **多语言**：设置里切换简体中文 / English，托盘菜单与提示同步切换
- **托盘常驻**：托盘提示显示当前功耗与今日用电，关闭窗口不退出；窗口位置 / 尺寸 / 最大化状态自动记住，开机自启带 --hidden 时只在托盘启动
- **采集异常可见**：采样超过阈值没有更新或采集进程报错时，底部状态点变黄 / 变红并弹出横幅，可一键重试采集或打开日志目录
- **低开销采集**：所有数据源合并进 1 个常驻 PowerShell 进程（旧版是 5 个），整机功耗按采样间隔（默认 1s）更新；进程归因 2 秒、GPU 利用率 25 秒、电池满容量 60 秒刷新。实测采集进程约 100 MB、约 6.7% 单核，整个应用约 8% 单核（8 核机器上约 1%）
- **可调参数**：语言、电价（按国家/地区内置常见居民电价，选中即自动带上货币符号，也可自定义电价与货币）、采样间隔、按进程归因开关、窗口置顶、开机自启（打包后）；估算参数收在「高级设置」里，一般无需改动。所有数值设置在读写时都会做合法区间校验，避免手改配置把采样间隔或电价改成非法值

## 数据来源与精度

| 场景 | 数据来源 | 精度 |
| --- | --- | --- |
| 电池放电 | WMI `BatteryStatus.DischargeRate` | 整机实测 |
| 插电 · CPU | RAPL：`\Energy Meter(*)\Power` 计数器（pp0 核心 / pp1 核显 / pkg 封装） | CPU 封装实测，无需管理员 |
| 插电 · 核显 | RAPL pp1，或按 GPU Engine 计数器占用比例分摊 | 核显实测 / 估算 |
| 插电 · 笔记本屏幕 / 平台 | 屏幕亮度 + 平台基础功耗模型 | 估算，可调参数 |
| 插电 · 台式机整机 | CPU 封装 + 独显（按利用率缩放型号 TDP）+ 平台 + 电源转换损耗，显示器单独相加；机型由 `PCSystemType` 与电池自动识别 | CPU 部分实测，其余估算，可调参数 |
| 磁盘吞吐 | Windows 性能计数器 PhysicalDisk（_Total），读原始计数按时间差算速率 | 吞吐实测（系统计数器） |
| 网络吞吐 | Windows 性能计数器 Network Interface 汇总物理网卡 | 吞吐实测（系统计数器） |
| 磁盘 / 网络功耗 | 按吞吐量线性插值（写操作按 1.5 倍计权） | 估算，不是硬件实测 |
| 按应用 | 按进程 CPU 时间 / GPU 占用比例分摊实测总量 | 估算归因，不是逐进程实测 |

**关于 RAPL**：Windows 会通过性能计数器暴露 Intel / AMD 处理器的 RAPL 能量计量点（`Energy Meter` 计数器集），
本应用可用普通用户权限读取，无需安装驱动。若你的机器没有这组计数器（部分旧平台 / 虚拟机），
CPU 部分会自动退回估算模型，界面右下角与设置里会注明当前数据源。

Windows 不公开插电状态下的整机输入功率，因此插电时无法给出仪表级整机读数；CPU 封装部分仍是实测值。
台式机没有电池，整机功率由「CPU 实测 + 独显 + 平台 + 电源损耗」拼出来，误差主要来自显卡功耗模型与电源效率：
独显按型号 TDP 和 GPU 引擎占用率估算，平台功耗与电源效率按你填的参数折算，显示器按台数 × 单台功率单独相加。
这些都在「设置 → 高级设置」里可调，用功率计对一次就能把偏差压到比较小。
若需要更完整的传感器数据，可安装 [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)，
在 Options 中打开 *Web Server*（默认端口 8085），应用会自动探测并用其读数校准。

> 估算参数收在「设置 → 高级设置」里，一般无需改动：CPU 满载功耗默认 28 W（Meteor Lake-H 级别），
> 核显满载默认 12 W，屏幕满亮度默认 7 W，平台基础功耗默认 4.5 W（已含存储 / 网卡待机，磁盘与网络功耗只叠加超出待机的部分）。
> 台式机另有一组参数：平台功耗默认 18 W（主板 / 内存 / 硬盘 / 风扇）、独显空闲 8 W、独显满载按型号 TDP 自动取
> （如 RX 6650 XT 为 180 W，也可手动覆盖）、单台显示器 30 W、显示器数量自动检测、电源转换效率 88%。
> 整机口径是插座侧：`(CPU + 独显 + 平台 + 磁盘 + 网络) ÷ 电源效率 + 显示器`，所以「其他」里会包含电源转换损耗。
> 磁盘、网络功耗模型固定在 src/collector/estimator.js 的 DEFAULT_IO_MODEL：磁盘待机 0.25 W、满载 6 W（300 MB/s 等效吞吐），
> Wi-Fi 待机 0.9 W、满载 4 W（60 MB/s 等效吞吐），有线待机 0.5 W、满载 2.5 W（500 MB/s 等效吞吐）。

## 资源占用

应用常驻托盘，内存与 CPU 是需要一直控制的两项开销。v0.3.4 起把 5 个采集进程合并成 1 个，并收紧了 Chromium 与 V8 的预留。本机实测（Windows 11 / 8 核笔记本，稳态）：

| 状态 | 进程构成 | 合计工作集 |
| --- | --- | --- |
| 窗口打开（稳态） | 主进程 ~157 MB + Network Service 50 MB + 渲染进程 ~143 MB + 采集 107 MB | **≈ 477 MB** |
| 最小化到托盘（窗口销毁） | 主进程 ~150 MB + Network Service 50 MB + 采集 ~100 MB | **≈ 300~315 MB** |

- **采集进程**：1 个 PowerShell，稳定在 100~109 MB（分钟级无增长），CPU 约 6.7% 单核（8 核机器上约 0.8%）
- **整个应用**：CPU 约 8% 单核（采集 6.7% / 渲染 1% / 主进程 0.5% / Network Service 0%）
- **关窗即释放**：最小化到托盘时窗口被销毁（不是隐藏），渲染进程的 ~140 MB 立刻归还；点托盘图标会重建窗口
- **Electron 的底座**：空白 Electron 窗口（零业务代码）本机实测默认配置 514 MB，关硬件加速 459 MB，关硬件加速 + in-process-gpu 约 365 MB（本应用采用的配置）。所以「整个应用 < 50 MB」在 Electron 上不可达，要那个量级只能换 Tauri / Win32 原生技术栈
- 其它开关见 main.js：--max-semi-space-size=4 收紧渲染进程新生代、关闭 HTTP 缓存与 GPU 着色器缓存、单实例锁、关窗销毁窗口

> 采集进程的 100 MB 主要是 PowerShell 5.1 自身的基础占用（单个空 powershell.exe 约 60~90 MB）。
> 曾经还有个隐蔽问题：旧实现每秒 Get-Process 产生大量临时对象，工作集约每分钟上涨 37 MB 直到 GC 才回落；
> 现在改成逐个 Process.Dispose() 立即释放句柄，并且每 10 个 tick 主动 GC 一次，工作集保持平稳。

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
│  │  ├─ engine-stream.js      单进程采集引擎：RAPL / 电池 / 进程 / GPU / 磁盘网络
│  │  │                        合并进 1 个常驻 PowerShell 进程（JSON 行、断线重启）
│  │  ├─ attribution.js        CPU / GPU 占用 → 按应用分摊功耗
│  │  ├─ estimator.js          CPU + 屏幕 + 平台 + 磁盘 / 网络的功耗估算模型（含台式机整机 / 独显）
│  │  ├─ profile.js            机型探测：台式机 / 笔记本、独显型号与 TDP、显示器数量、CPU TDP
│  │  └─ sensors.js            LibreHardwareMonitor 传感器读取（可选）
│  ├─ sysinfo.js               电脑信息采集（WMI 只读查询 + 5 分钟缓存）
│  ├─ history.js               历史存储（分钟聚合 + gzip）、按天积分、聚合查询
│  ├─ settings.js              设置读写（类型 + 区间校验、窗口位置）
│  ├─ logger.js                运行日志（按天落盘、保留 7 天、崩溃钩子）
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
  - `settings.json`：用户设置（含窗口位置与最大化状态）
  - `history\YYYY-MM-DD.jsonl`：当天文件，每分钟一行 `[分钟起点, 平均 W, 峰值 W, 电量 Wh, 采样数, 时长 ms]`
  - `history\YYYY-MM-DD.jsonl.gz`：过完那一天后自动压缩（通常 10~20 KB / 天）
  - `logs\app-YYYY-MM-DD.log`：运行日志，保留最近 7 天；设置抽屉或断流横幅上的「打开日志」可直接打开
- 历史默认保留 90 天（设置里可选 30 / 60 / 90 / 180 / 365 天），启动时自动清理；设置里可查看历史占用并一键清理
- 浏览器缓存与 GPU 着色器缓存已关闭，数据目录只保留设置、日志和历史记录（旧版本残留的几 MB 缓存会在下次启动时清掉）
- 采样中断超过 15 秒（休眠 / 关机）不计入用电量，避免电量虚高；「本次会话」的 Wh 与时长来自同一份积分，重启采集后一起归零，不会出现数字对不上

> 为什么按分钟汇总：原来 1 秒一条、一天约 3 MB，90 天要 250 MB 以上；按分钟一行并压缩后同样 90 天通常只要 1~2 MB，而仪表盘最多只用到 5 分钟粒度，精度基本无损。

## 打包与分发

已集成 [electron-builder](https://www.electron.build/)，产物是 Windows x64 的 NSIS 安装包；正式安装包见 [Releases](https://github.com/yanjy317/power-monitor/releases)。

```bash
pnpm install
pnpm run dist    # 输出 dist/power-monitor-Setup-<version>.exe
```

- 应用图标由 `src/icon.js` 运行时绘制，`scripts/make-icon.js` 复用同一套绘制代码生成打包用的 `build/icon.png` 与 `build/icon.ico`（已提交，一般不用重跑）
- 安装包未做代码签名，首次运行 Windows SmartScreen 可能提示「更多信息 → 仍要运行」
- 安装版「开机自动启动」才会生效（开发模式下该开关禁用）

## 后续计划

- 分时（峰谷）电价的自动计算
- 按应用功耗的历史排行与导出
- 月度报表导出 CSV / PDF
- 桌面 / 笔记本预设一键切换估算参数
- 评估 Tauri / 原生重写，把常驻内存压到 60 MB 量级
