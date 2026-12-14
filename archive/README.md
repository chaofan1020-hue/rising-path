# archive/ — 只读历史

这里放的是**已经下线、不再参与构建**的代码。它们不在 Next 构建图内
（`next build` 只编译 `src/app` 与它 import 到的东西），也不被 `src/` 引用。

| 目录 | 是什么 | 线上还在跑吗 |
| --- | --- | --- |
| `legacy-web/` | 旧 Next 站（`src/app`）的用户端页面、组件、hooks 与渲染层 lib | 线上仍在跑，版本冻结在 `prod-legacy-20261214` / 分支 `release/live-legacy` |
| `design-prototypes/` | 原 `new_front/` 设计稿（`liorvix-*.html` 原型与截图脚本） | 否 |

## 规则（对人和对 AI 都一样）

1. **只读**：禁止新增、禁止修改、禁止格式化。
2. **禁止 import**：`src/**` 不得引用 `archive/**`（ESLint `no-restricted-imports` 会报错）。
3. **要复用它，先读懂再重写**：新前端是 `liorvix-web/`（原生 JS），服务端能力在 `src/app/api/**` +
   `src/lib/**`，都不在这里。
4. 取回单个文件：`git checkout prod-legacy-20261214 -- src/app/jobs`；整体回滚：`git revert <归档提交>`。

归档原因、清单与恢复方案见 [`../docs/legacy-web-archive-plan.md`](../docs/legacy-web-archive-plan.md)。
