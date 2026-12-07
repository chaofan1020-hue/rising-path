# Top 200 Logo 人工补录清单（12-04）

自动管线能做的都做完了：Top 200 的岗位加权 logo 覆盖 **86.5%**，剩下的 28 家卡在两类情况：

- **A 类（15 家有域名）**：官网对服务器 IP 返回 403/超时，第三方源（Google s2 / DuckDuckGo / unavatar）
  要么只有 **16px** 图、要么 404/429。低于 32px 的图我们不放大小图充数，UI 继续用 monogram。
- **B 类（12 家无域名）**：公司名太泛（United Media、Bluelight Consulting…）或数据本身存疑
  （Lever Implementation Training Environment 是测试数据），不敢按名字猜域名。
- **C 类（1 家）**：Morgan & Morgan 已有域名，只是还没跑抓取——**已于 12-04 22:15 补完**
  （forthepeople.com → 220×220 PNG），不在下面的清单里。

> 数据源：`public.companies` + `jobs_v3`（在招、display_status in listed/enriched），
> 按岗位数排序；导出时间 2026-12-04 22:10。

## A 类：有域名，缺高清图（15 家，约 14,000 个岗位）

| 公司 | 岗位 | 域名 | 现状 | 备注 |
| --- | ---: | --- | --- | --- |
| AO Garcia Agency | 5,906 | aogarciaagency.com | missing | 首页能开，图标候选都太小 |
| State Street | 2,913 | statestreet.com | missing | 第三方只有 16px |
| AMD | 1,286 | amd.com | error | 首页 403 |
| HRtechX | 1,279 | hrtechx.com | missing | 首页 503 |
| Veeva | 918 | veeva.io | missing | 图标太小 |
| Goldman Sachs | 852 | higher.gs.com | missing | 招聘子域，无图标 |
| Illinois Tool Works | 810 | illinoistoolworks.com | error | 首页不可达 |
| Dell Technologies | 755 | delltechnologies.com | error | 首页不可达（跳 dell.com） |
| Michels Corporation | 650 | michelscorporation.com | missing | 图标太小 |
| HNTB | 632 | hntb.com | missing | 图标太小 |
| Langan | 590 | langan.com | missing | 图标太小 |
| Microchip Technology | 578 | microchiptechnology.com | error | 跳 microchip.com，首页不可达 |
| NBCUniversal | 571 | nbcuniversal.com | missing | 图标太小 |
| DH Pace | 493 | dhpace.com | missing | 图标太小 |
| Sierra Nevada Corporation | 424 | snc.com | error | 首页不可达 |

**需要的东西**：每家一张 **≥128px 的方图**（PNG/SVG/WebP 都行），放进
`risingpath-assets/company-logos/` 或直接给我公网 URL，我跑一次导入把
`logo_url / logo_source_url / logo_status` 写回去。

## B 类：无域名，需要先确认官网（12 家，约 9,000 个岗位）

| 公司 | 岗位 | 卡点 |
| --- | ---: | --- |
| OOS Management Corp. | 2,117 | 名字泛，搜不到确定官网 |
| United Media | 1,366 | 同名公司多 |
| CFO Insights | 1,329 | 疑似 Private Equity Insights 旗下，官网未确认 |
| Bluelight Consulting | 1,054 | 同名多 |
| PLS | 786 | 同名多（金融/能源都有） |
| Destination Knot | 491 | 小站，未确认 |
| BlueSky Telepsych | 467 | 未确认 |
| Alpaca Health | 450 | 未确认 |
| Renuity | 433 | 猜的 renuity.com 不解析 |
| Lever Implementation Training Environment | 430 | 测试数据，建议剔除 |
| LinkedIn | 414 | linkedin.com 被 ATS 规则挡掉，需特批 |
| Aisles & Abroad | 391 | 未确认 |

## C 类：已完成

| 公司 | 岗位 | 域名 | 结果 |
| --- | ---: | --- | --- |
| Morgan & Morgan, P.A. | 467 | forthepeople.com | ✅ 220×220 PNG 已入库（12-04 22:15） |

## 复跑命令

```bash
# 有域名后补图（生产机 /tmp/logo-crawl）
./node_modules/.bin/tsx scripts/company-logos.ts --retry --allow-third-party --concurrency=4
# 指定公司：名字里带逗号（Morgan & Morgan, P.A.）必须用 --only-file，--only 的逗号分隔会切断
printf 'State Street\nMorgan & Morgan, P.A.\n' > /tmp/names.txt
./node_modules/.bin/tsx scripts/company-logos.ts --retry --only-file=/tmp/names.txt --allow-third-party
```

补完后再看一次覆盖率（`/tmp/coverage.sql`）：Top 200 的 90% 目标还差约 **3.5pp / 1.87 万岗位**。
A 类 15 家全部补齐即约 **90.1%**；再加 B 类里任意 1–2 家（PLS 786 / United Media 1,366）更稳。
