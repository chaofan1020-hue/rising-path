# src/app/ —— 只剩服务端，没有用户端页面

2026-12-14 起，旧 Next 站的用户端界面已整体归档到
[`archive/legacy-web/app/`](../../archive/legacy-web/app/)，本目录只保留四类东西：

| 目录 / 文件 | 作用 |
| --- | --- |
| `api/**` | 全部后端接口（131 个文件），新前端唯一的数据来源 |
| `admin/**` | 管理后台（运营/审核用），仍属本仓库 |
| `auth/callback/` | OAuth / 邮箱验证的回跳页；`liorvix-web/server.mjs` 会把它反代过来 |
| `login/` | 旧站登录页，过渡期保留（`/auth/callback` 出错时会回到这里） |
| `layout.tsx` / `globals.css` / `page.tsx` | 根布局与跳转桩（`page.tsx` 只把 `/` 送到新前端，禁止加 UI） |

## 规则

- **不要在 `src/app/` 下新建任何用户端页面**（`jobs`、`resume`、`dashboard`、`ai-match` 之类）。
  界面一律写在独立仓库 `../../liorvix-web`（原生 JS，跑在 5300）。
- 需要新能力：先在 `api/**` 加接口，再去 `liorvix-web` 接。
- 想看旧界面原来长什么样：去 [`archive/legacy-web/`](../../archive/legacy-web/) 读，**不要 import**。

归档原因、清单与恢复方式见 [`docs/legacy-web-archive-plan.md`](../../docs/legacy-web-archive-plan.md)。
