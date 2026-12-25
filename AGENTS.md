# 项目上下文

### 开发总纲（唯一入口，先读这个）

- 计划、优先级、验收标准一律以 **`docs/MASTER-PLAN.md`** 为唯一真相；其它计划文档与它冲突时以它为准。
- 新增计划前，先在 `docs/MASTER-PLAN.md` §4 登记任务卡；没有归属的任务卡不排期、不开工、不验收。
- 动手前严格执行 `docs/MASTER-PLAN.md` §4–§5 的验收标准、回滚方案与六条铁律（WIP ≤ 2、每步查验 PASS 才进下一步）。
- **双仓分工硬边界**：本仓库只负责后端 `/api/*`、Supabase 数据库、采集同步器、`/login` 与管理后台；**所有新前端界面一律在 `./liorvix-web`（独立 git 仓库，5300）开发**。
- **旧前端已归档（2026-12-14）**：`src/app/` 现在只有 `api/**`、`admin/**`、`auth/callback`、`login`、`layout.tsx`、`page.tsx`（仅跳转桩）。旧用户端界面在 `archive/legacy-web/`，设计稿在 `archive/design-prototypes/`——**两者都是只读历史：禁止新增、禁止修改、禁止被 `src/**` import**（ESLint 已拦截）。要复用旧功能，读它 → 在 `liorvix-web` 重写，不要搬 TSX。明细见 `docs/legacy-web-archive-plan.md`。
- 每个提交只做一件事；合并前 `pnpm run validate` 必须绿。

### 项目概述

**Liorvix** - 专为海外留学生打造的一站式求职平台，提供岗位查询、AI选岗、简历优化、自动网申等功能。

### 版本技术栈

- **Framework**: Next.js 16 (App Router)
- **Core**: React 19
- **Language**: TypeScript 5
- **UI 组件**: shadcn/ui (基于 Radix UI)
- **Styling**: Tailwind CSS 4
- **数据库**: Supabase (PostgreSQL)
- **AI能力**: Alibaba Model Studio（文本）+ ByteDance 豆包语音（Seed TTS 3.0 / Seed-ASR 2.0）
- **存储**: S3 兼容对象存储

## 目录结构

```
├── public/                 # 静态资源
├── scripts/                # 构建与启动脚本
├── src/
│   ├── app/                # 只剩服务端（用户端页面已归档，见 src/app/README.md）
│   │   ├── api/            # 后端API接口（唯一的业务能力出口）
│   │   │   ├── ai/         # AI相关接口 (match, optimize)
│   │   │   ├── jobs/       # 岗位管理接口
│   │   │   ├── resume/     # 简历管理接口
│   │   │   └── applications/ # 网申管理接口
│   │   ├── admin/          # 管理后台
│   │   ├── auth/callback/  # OAuth / 邮箱验证回跳
│   │   ├── login/          # 旧登录页（过渡期保留）
│   │   └── page.tsx        # 仅跳转桩：/ → 新前端
│   ├── components/ui/      # Shadcn UI 组件库
│   ├── hooks/              # 自定义 Hooks
│   ├── lib/                # 工具库
│   │   └── utils.ts        # 通用工具函数 (cn)
│   ├── storage/database/   # 数据库相关
│   │   └── supabase-client.ts  # Supabase 客户端
│   └── server.ts           # 自定义服务端入口
├── archive/                # 只读历史：legacy-web/（旧界面）+ design-prototypes/（设计稿）
├── liorvix-web/            # 新前端（独立 git 仓库，5300）—— 所有 UI 在这里
├── next.config.ts          # Next.js 配置
├── package.json            # 项目依赖管理
└── tsconfig.json           # TypeScript 配置
```

## 数据库表结构

### jobs (岗位表)
- id, title, company, region, direction, audience
- description, requirements, salary_range, job_url
- created_at, updated_at

### resumes (简历表)
- id, file_key, file_name, parsed_content
- user_info (JSONB), user_id (UUID), created_at, updated_at
- **profile (JSONB)**：完整简历画像（教育含毕业年份/实习含时长/项目/技能/求职意向/语言版本）
- **segmentation (JSONB)**：用户分层结果（careerStage/schoolTier/regions/majorMatch/experienceQuality）
- **segmentation_overrides (JSONB)**：用户手动修正的分层字段
- **segmentation_confirmed (BOOLEAN)**：分层是否已确认

### interview_sessions (面试会话表)
- id, user_id (UUID), interview_type, job_description, job_id
- target_company, mode (single/gauntlet), total_rounds, current_round
- interviewer_ids (JSONB), messages (JSONB), status
- **resume_id (BIGINT)**：关联简历（分层标尺数据源）
- report (JSONB), report_grade, overall_score, created_at, updated_at

### company_dna (企业面试基因表)
- id, company_name, aliases (JSONB), dna (JSONB), source
- hit_count, **version**, **manually_edited**, **review_notes**, created_at, updated_at

### interview_feedback (面试真实度反馈表)
- id, session_id (unique FK), user_id (UUID), company
- realism_score (1-10), feedback_text, status (pending_review/high_quality/reviewed)
- dna_source, dna_version（基因版本快照，追溯"评分针对哪版基因"）
- review_notes, created_at, updated_at

### applications (网申记录表)
- id, job_id, resume_id (可为空), status, notes
- user_id (UUID), submitted_at, created_at, updated_at

### personality_assessments (求职方向测评表)
- id, user_id (UUID, unique), resume_id, model, answers, result
- recommendations (JSONB), version, created_at, updated_at
- 每个用户保留最新测评结果；完整建议同步写入 `resumes.profile.personality`

### application_fields (网申字段映射表)
- id, job_id, field_name, field_value, field_type

### ai_matches (AI匹配记录表)
- id, resume_id, job_id, match_score
- match_reason, suggestions, user_id (UUID), created_at

### profiles (用户资料表)
- id (UUID, FK auth.users), display_name, avatar_url
- created_at, updated_at

## 数据隔离说明

每个 Supabase Auth 用户对应独立的用户空间：
- 简历、网申、AI匹配、字段映射、收藏、面试会话和反馈按 `user_id` 隔离
- 后端 API 必须从 Bearer token 获取用户身份，不能信任客户端传入的 `user_id`
- PostgreSQL RLS 以 `auth.uid()` 作为第二道数据隔离边界
- 岗位数据为公共数据，所有用户共享

## 包管理规范

**仅允许使用 pnpm** 作为包管理器，**严禁使用 npm 或 yarn**。

## 开发规范

- **项目理解加速**：初始可以依赖项目下`package.json`文件理解项目类型
- **Hydration 错误预防**：严禁在 JSX 渲染逻辑中直接使用动态数据
- **前后端分离**：前端调用后端 API，后端处理数据库和第三方服务

## UI 设计与组件规范

- 项目使用 `shadcn/ui` 组件库，位于 `src/components/ui/` 目录
- 遵循 shadcn/ui 的设计规范和最佳实践

## 核心功能

1. **岗位查询** - 按地区、方向、受众筛选岗位
2. **简历管理** - 上传、解析、管理简历（解析后自动生成用户分层画像）
3. **用户分层** - 求职阶段×院校背景×专业匹配度×地区（第一权重），驱动差异化策略
4. **AI选岗** - 基于简历智能匹配岗位
5. **ATS简历优化** - 针对ATS系统优化简历（按地区招聘逻辑+用户分层差异化）
6. **模拟面试** - 企业面试基因库 + 分层评估标尺 + 真实度反馈闭环
7. **自动网申** - 学习记录网申字段，自动填写表单
8. **职业路径与 Networking** - 基于简历画像、签证和地区规则生成求职路线、行动计划与人脉建议
9. **求职方向测评** - 12 题测评结合简历画像生成岗位方向和 Sponsor 友好备选
10. **账号体系** - Google OAuth、邮箱密码、邮箱验证码、邮箱验证和密码重置

## 关键库文件

- `src/lib/region-dna.ts` - 地区招聘逻辑库（美/英/新/国内一线/国内二三线）
- `src/lib/user-segmentation.ts` - 用户分层引擎（院校库/推导规则/评估标尺 prompt 块）
- `src/lib/company-dna.ts` - 企业面试基因库（12 家精调）
- `src/lib/company-dna-service.ts` - 基因四级获取（manual > curated > cached > generated）
- `archive/legacy-web/components/segmentation-card.tsx` - 旧简历页分层确认卡片（**已归档，仅作行为参照**；新前端在 `liorvix-web` 重做）

## 排障知识库

- 登录页注册成功动画或 `Lanyard` 的卡顿、闪现、空白、WebGL 上下文丢失、Three/Rapier/Drei 模块加载失败：先阅读 `docs/3d-lanyard-troubleshooting.md`，按文档的分类和验证标准排查。
- 前端缓存版本号（`?v=`）、Nginx 缓存/压缩/同域 Logo 反代、`/etc/hosts` 本机回环、按需懒加载模块（`js/lazy-modules.js`）及按量带宽排查与回滚：修改或排障前先阅读 `docs/perf-bandwidth-runbook.md`。

## 公司岗位字段接入规则

后续新增或修复任何公司岗位来源前，必须先阅读 `docs/job-company-field-connector-runbook.md` 和 `docs/job-company-onboarding-runbook.md`。公司之间可以有字段差异，但必须沿用其中的官方源探测、真实样本、解析层/标准化层/同步层/展示层分层、字段证据、dry-run、只补缺失字段回填、生命周期保护和部署验收流程。凡是写入岗位数据的脚本，必须先确认其连接的 Supabase 环境；本地 `.env.local` 不能默认视为生产。生产回填必须以生产库 dry-run、写入后生产库字段证据查询，以及公网 API/页面抽样三者共同验收。禁止用模型猜测没有官方证据的截止日期、薪资或经验要求，也禁止因字段解析异常直接改变岗位上下架状态。

## API 接口清单

| 路径 | 方法 | 功能 |
|------|------|------|
| /api/jobs | GET/POST | 获取/创建岗位 |
| /api/auth/register | POST | 邮箱注册（密码策略、限流、自托管 ALTCHA） |
| /api/auth/captcha | GET/POST | 签发 ALTCHA 人机验证挑战 |
| /api/auth/login | POST | 邮箱密码登录（IP/邮箱限流） |
| /api/auth/reset | POST | 发送密码重置邮件 |
| /api/auth/resend | POST | 重发邮箱验证邮件 |
| /api/auth/otp | POST | 发送邮箱验证码 |
| /api/auth/otp/verify | POST | 验证邮箱验证码并建立会话 |
| /api/resume | GET/POST | 获取/上传简历（后台异步：解析+画像提取+分层推导） |
| /api/resume/[id] | PATCH/DELETE | 修正用户分层/删除简历 |
| /api/applications | GET/POST | 获取/创建网申记录 |
| /api/ai/match | POST | AI岗位匹配 |
| /api/ai/optimize | POST | AI简历优化（注入地区规则+分层上下文） |
| /api/ai/optimize/diagnose | POST | ATS 确定性诊断（零 LLM、零积分，含真实 PDF/DOCX 格式检查与关键词缺口） |
| /api/ai/optimize/score | POST | 同口径评分对比（有引擎快照时零积分重评，旧记录回退 LLM） |
| /api/ai/optimize/export | POST | 导出优化版简历（原生 docx / md / txt） |
| /api/personality/assessment | GET/POST | 获取/提交求职方向测评并更新简历画像 |
| /api/networking/recommend | GET | 获取分层化 Networking 建议 |
| /api/networking/progress | GET/PATCH | 获取/更新 Networking 进度 |
| /api/application-profile/ai-fill | POST | 基于指定简历生成求职档案 |
| /api/apply/resolve | POST | 网申扫描结果 → 逐字段填写计划（配方+词库+档案推导，默认零 AI） |
| /api/apply/resume-file | GET | 按登录用户返回原始简历字节，供本地 Agent 原生上传 |
| /api/interview/chat | POST | 模拟面试（流式；新会话/继续/轮次切换） |
| /api/interview/feedback | POST | 面试真实度反馈（<6分进人工审查） |
| /api/company-dna | GET/PATCH | 获取企业基因摘要/人工更新基因（version+1） |
| /api/admin/dna-feedback | GET | 反馈审查列表 |
| /api/admin/dna-feedback/[id] | GET/PATCH | 反馈详情（含对话+当前基因）/标记处理 |
| /api/admin/accounts | GET/POST/PATCH/DELETE | 绑定、更新、删除管理员邮箱 |
| /api/admin/students/[id] | GET/DELETE | 学员详情 / 删除学员账号 |
