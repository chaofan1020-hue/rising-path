# 注册确认邮件缺少验证码（2026-12-02）

## 现象

用户反馈「平台收验证邮件很慢 / 验证码一直不来」。

## 结论

发信链路本身不慢（实测提交 <1s、送达秒级）。真正的问题是：**自托管迁移后，注册确认邮件里没有 6 位验证码，只有一条链接**，而注册页要求用户「输入邮箱中的验证码」。用户实际上是在等一个不会出现的码。

## 证据

### 1. 发信与送达都是秒级

在生产机用一次性邮箱走真实 `POST /auth/v1/signup`（GoTrue 直连）：

| 环节 | 实测 |
|------|------|
| `/auth/v1/signup` 返回（含 SMTP 提交） | 0.96 s |
| Brevo 中继各阶段 | connect 0.05 s / TLS 0.06 s / AUTH 0.42 s / DATA 0.35 s，`250 OK: queued` |
| 邮件到外部邮箱（独立 MTA） | 0.35 s（`confirmation_sent_at` 02:52:01.65Z → 收件 02:52:02） |

近 7 天 GoTrue 日志：`/signup` n=11，p50 0.97 s，max 1.16 s；`/otp` p50 0.87 s。

### 2. 真实用户也没有排队

近 60 天「注册 → 点确认」耗时（按收件域）：

| 域 | n | p50 | p90 | max |
|----|---|-----|-----|-----|
| gmail.com | 19 | 25 s | 50 s | 186 s |
| qq.com | 10 | 25 s | 35 s | 37 s |
| 163.com | 4 | 32 s | 38 s | 39 s |
| 126.com | 3 | 37 s | 89 s | 102 s |
| outlook.com | 1 | 947 s | — | 947 s |

只有 1 个 Outlook 样本出现十几分钟延迟（微软侧对共享中继的灰名单/延迟），不是平台侧队列。

### 3. 但确认邮件里没有验证码

- 迁移前（Cloud）抓取的基线 `docs/baseline/email-templates-captured/confirm-signup.txt`（2026-11-20）里明确有 `90534269`，正文是「请使用下方验证码完成身份验证」。
- 当前仓库 `deploy/supabase/templates/confirmation.html` 与线上 `https://supabase.liorvix.com/auth-templates/confirmation.html` 都**没有 `{{ .Token }}`**，只有 `{{ .ConfirmationURL }}`。
- 实测收到的邮件正文只有「完成验证」按钮和一条 `https://supabase.liorvix.com/auth/v1/verify?token=…` 链接，没有任何 6 位数字。
- 而注册页（`src/components/ui/login-signup.tsx` verify 模式）写的是「输入邮箱中的验证码后，账号才会注册成功」，提交到 `/api/auth/signup/verify`（`verifyOtp({ type: 'signup' })`）。

### 4. 由此产生的「慢」

用户找不到码 → 反复点「重新发送验证码」→ 撞上 GoTrue 同地址 60 秒冷却：

```
POST /otp  200  02:28:03
POST /otp  429  02:28:59  over_email_send_rate_limit
             "For security purposes, you can only request this after 2 seconds."
```

再叠加应用侧限流（otp 3 次/15 分钟/邮箱、5 次/15 分钟/IP），体感就是「邮件迟迟不来」。

## 修复

1. `deploy/supabase/templates/confirmation.html` 加回验证码块（线上同一文件 `/opt/supabase/templates/confirmation.html`）：

```html
<tr>
  <td style="padding:20px 32px 0 32px;">
    <p style="margin:0 0 8px 0;font-size:13px;line-height:1.6;color:#44403c;">
      或者在注册页面直接输入下面这 6 位验证码：
    </p>
    <p style="margin:0;font-size:26px;letter-spacing:.32em;font-weight:700;
              font-family:ui-monospace,Menlo,Consolas,monospace;">{{ .Token }}</p>
  </td>
</tr>
```

2. 建议把 `GOTRUE_SMTP_MAX_FREQUENCY` 设为 15（默认 60），让「重发」不用干等一分钟。
3. 可选：verify 卡片补一句「也可以直接点邮件里的『完成验证』按钮」，保留链接兜底。

## 验收

- 用一次性邮箱走一次真实注册，确认邮件正文含 6 位码，且 `/api/auth/signup/verify` 能用该码换到 session。
- GoTrue 若缓存模板，需要重启 `liorvix-supabase-auth`（compose 里 `restart` 即可，健康检查 3 秒内）。
- 复查：注册 → 收信 → 输码成功；链接路径仍可用。
