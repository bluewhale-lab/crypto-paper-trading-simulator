# 虚拟币模拟交易所 · Crypto Paper Trading Simulator

中文 | [English](README.en.md)

![Version](https://img.shields.io/badge/version-v0.2-blueviolet)
![Data](https://img.shields.io/badge/market%20data-Binance%20public%20API-2ea44f)
![Funds](https://img.shields.io/badge/funds-virtual%20USDT-blue)
![Spot](https://img.shields.io/badge/spot%20%2B%20perpetuals-1--20x-orange)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

当前版本：**v0.2**（独立运行版：本机部署、浏览器打开使用）

接**真实行情**、用**虚拟资金**练手的加密货币模拟交易系统：现货 + USDT 永续合约，带滑点、手续费、动态爆仓价与资金费结算。行情是真的，钱是假的，规则按真实交易所的口径来。

A paper-trading simulator wired to **real market data** (Binance public API) with **virtual funds**: spot + USDT-margined perpetuals with slippage, fees, dynamic liquidation prices and funding-rate settlement.

## 界面

| 桌面端 | 移动端 |
| --- | --- |
| ![桌面端](docs/screenshot-desktop.png) | ![移动端](docs/screenshot-mobile.png) |

深色交易终端风格：左侧币种列表、中间 K 线（15m / 1h / 4h / 1d）、右侧下单面板，底部持仓 / 挂单 / 订单记录 / 账单 / 历史战绩。

## 本地部署（standalone 版）

本仓库是可独立运行的版本：一个 Bun 进程同时提供交易接口、静态页面与每 60 秒一次的结算任务，不依赖任何托管平台。

**产品形态：本机部署。** 服务跑在你自己的电脑上，用浏览器打开使用；账户与交易数据只保存在本机的 `data.db` 里，**不出本机**——唯一的对外请求是拉取公开行情。行情为多源兜底：币安为主源，Bybit、OKX 为备源，主源不可达时自动切换。需注意：**个别地区对币安有访问限制**，若币安在当地不可用，系统会自动改走备用源，短时可能出现行情延迟。

环境要求：

- [Bun](https://bun.sh) 1.x（运行时 + 包管理器）
- 能访问 Binance / Bybit / OKX 公开行情接口的网络

最省事的方式（小白推荐）：

- **Windows**：双击 `start.bat`，它会检测 Bun、装依赖并启动服务，随后自动打开浏览器。
- **Mac / Linux**：在项目目录运行 `./start.sh`（或 `bash start.sh`），流程相同。

手动两条命令也可以：

```bash
bun install
bun start
```

然后浏览器打开 **http://localhost:3000** 即可交易（端口可用环境变量 `PORT` 修改）。

说明：

- `bun start` 会先构建前端到 `dist/`，再启动服务；只构建不启动用 `bun run build`。
- 账户数据保存在项目根目录的 `data.db`（SQLite，首次启动自动建表），删掉它即回到全新账户；路径可用环境变量 `DATA_DB` 修改。
- 行情与资金费走公开接口、无需任何 API Key；所有资金均为虚拟 USDT。

## 功能

- **12 个 USDT 交易对**：BTC、ETH、SOL、BNB、XRP、DOGE、ADA、AVAX、LINK、LTC、TRX、DOT
- **现货**：市价单 / 限价单；限价单按 1 分钟 K 线触价成交，可撤销、冻结资金全额退回
- **合约**：逐仓、全仓隔离到单仓位，1–20 倍杠杆，多空双向，市价 / 限价开平仓，一键平仓
- **动态爆仓价**：随仓位权益实时重算，按 1 分钟 K 线最高 / 最低价判定，按爆仓价结算，爆仓后仓位锁定
- **资金费**：取币安真实资金费率，每 8 小时（UTC 00 / 08 / 16）结算，离线期间漏结的自动补结
- **五项账单**：每笔交易拆清毛盈亏 / 手续费 / 滑点成本 / 资金费 / 净盈亏，账单之和与账户总盈亏严格勾稽
- **历史战绩**：重置账户时上一轮自动存档（最终净值、总盈亏、交易笔数、爆仓次数）
- 行情打开时自动刷新（60 秒）+ 手动刷新，页面标注行情更新时间

## 交易规则

| 项目 | 现货 | 合约（逐仓永续） |
| --- | --- | --- |
| 手续费 | 0.1%（买卖各一次） | 0.05%（开 / 平各一次） |
| 滑点 | 市价单 0.05%（买 ×1.0005 / 卖 ×0.9995）；限价单无滑点 | 同现货 |
| 杠杆 | — | 1–20× |
| 维持保证金率 | — | 0.5% |
| 最小下单 | 10 USDT | 10 USDT |
| 初始虚拟本金 | 100,000 USDT（可重置） | 与现货同一账户 |

爆仓价公式（随仓位剩余保证金动态调整）：

- 多单：`开仓价 × (1 − 1/杠杆) / (1 − 0.005)`
- 空单：`开仓价 × (1 + 1/杠杆) / (1 + 0.005)`

保证金率告警分两档：黄色提醒 → 红色危险。单仓位最大亏损以其保证金为限，不穿仓、不牵连其他仓位。

## 技术栈

- 前端：React + TypeScript
- 后端：Bun + TypeScript 服务端动作 + SQLite（Drizzle 迁移），单进程托管前端与定时结算
- 行情：Binance 公开接口（主数据源为官方公开数据域），Bybit / OKX 自动兜底；资金费率取 Binance 合约 premiumIndex

## 关于本项目

本项目由作者独立完成需求定义与交易规则设计，使用 AI 工具辅助实现。它是一个用于学习和练手的作品：重点不在界面，而在把交易所的核心规则——滑点、手续费、爆仓判定、资金费、账单勾稽——按真实口径做对、算对。

## 免责声明

本项目仅供学习与模拟练习，不连接任何真实交易所账户，不涉及真实资金，不构成任何投资建议。加密货币合约交易风险极高，请勿把模拟成绩当作实盘依据。

## License

MIT
