'use client';

import { Plus, Save, X } from 'lucide-react';
import { AdminSectionCard } from '@/components/admin/ui-primitives';
import { DAILY_REPORT_CONTINENT_OPTIONS } from '@/lib/daily-job-report-excel';
import { EMPLOYMENT_KIND_CODES } from '@/lib/job-employment-kind';

export interface OpsReportsConfigCardProps {
  canWrite: boolean;
  saving: boolean;
  enabled: boolean;
  sendTimeBj: string;
  windowMode: 'rolling_24h' | 'prev_day_bj';
  maxAttachmentMb: number;
  recipients: string[];
  emailInput: string;
  suggestedAdminEmails: string[];
  continents: string[];
  employmentKinds: string[];
  onEnabledChange: (next: boolean) => void;
  onSendTimeChange: (next: string) => void;
  onWindowModeChange: (next: 'rolling_24h' | 'prev_day_bj') => void;
  onMaxAttachmentMbChange: (next: number) => void;
  onEmailInputChange: (next: string) => void;
  onAddRecipient: (raw?: string) => void;
  onRemoveRecipient: (addr: string) => void;
  onToggleContinent: (code: string) => void;
  onToggleKind: (kind: string) => void;
  onSave: () => void;
}

export function OpsReportsConfigCard(props: OpsReportsConfigCardProps) {
  const {
    canWrite,
    saving,
    enabled,
    sendTimeBj,
    windowMode,
    maxAttachmentMb,
    recipients,
    emailInput,
    suggestedAdminEmails,
    continents,
    employmentKinds,
    onEnabledChange,
    onSendTimeChange,
    onWindowModeChange,
    onMaxAttachmentMbChange,
    onEmailInputChange,
    onAddRecipient,
    onRemoveRecipient,
    onToggleContinent,
    onToggleKind,
    onSave,
  } = props;

  return (
    <AdminSectionCard
      title="推送规则与收件人配置"
      description="实测凌晨 00:00–08:00 为北美放岗主高峰（约占全天 59%），建议保持北京时间 09:30 + 过去 24 小时口径以拿全一轮全球新岗。"
      actions={
        canWrite ? (
          <button
            type="button"
            disabled={saving}
            onClick={onSave}
            className="ops-btn ops-btn-primary inline-flex items-center gap-1.5"
          >
            <Save className="h-4 w-4" />
            {saving ? '保存中...' : '保存配置'}
          </button>
        ) : null
      }
    >
      <div className="space-y-5">
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
          style={{ borderColor: 'var(--ops-border)' }}
        >
          <div>
            <div className="text-sm font-semibold" style={{ color: 'var(--ops-ink)' }}>
              启用每日自动推送
            </div>
            <div className="text-xs" style={{ color: 'var(--ops-muted)' }}>
              采用进程内单次精准定时器，平时 0 轮询，到点自动导出单张总表 .xlsx 并发送。
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={enabled}
              disabled={!canWrite}
              onChange={(e) => onEnabledChange(e.target.checked)}
              className="h-4 w-4 accent-[#0c181a]"
            />
            {enabled ? '已开启' : '已关闭'}
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              每日发送时间（北京时间）
            </span>
            <input
              type="time"
              value={sendTimeBj}
              disabled={!canWrite}
              onChange={(e) => onSendTimeChange(e.target.value)}
              className="ops-input w-full"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              统计时间窗口
            </span>
            <select
              value={windowMode}
              disabled={!canWrite}
              onChange={(e) => onWindowModeChange(e.target.value as 'rolling_24h' | 'prev_day_bj')}
              className="ops-input w-full"
            >
              <option value="rolling_24h">过去 24 小时（推荐，含今晨北美高峰）</option>
              <option value="prev_day_bj">上一北京时间自然日（00:00–24:00）</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              附件大小保护阈值 (MB)
            </span>
            <input
              type="number"
              min={1}
              max={25}
              step={0.5}
              value={maxAttachmentMb}
              disabled={!canWrite}
              onChange={(e) => onMaxAttachmentMbChange(Number(e.target.value))}
              className="ops-input w-full"
            />
          </label>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
            接收管理员邮箱（{recipients.length}）
          </div>
          <div className="flex flex-wrap gap-2">
            {recipients.map((addr) => (
              <span
                key={addr}
                className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium"
                style={{ borderColor: 'var(--ops-border-strong)', color: 'var(--ops-ink)' }}
              >
                {addr}
                {canWrite ? (
                  <button
                    type="button"
                    onClick={() => onRemoveRecipient(addr)}
                    className="opacity-60 hover:opacity-100"
                    aria-label={`移除 ${addr}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                ) : null}
              </span>
            ))}
            {recipients.length === 0 ? (
              <span className="text-xs" style={{ color: 'var(--ops-muted)' }}>
                暂未添加收件邮箱
              </span>
            ) : null}
          </div>

          {canWrite ? (
            <div className="flex gap-2">
              <input
                type="email"
                value={emailInput}
                onChange={(e) => onEmailInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onAddRecipient();
                  }
                }}
                placeholder="输入管理员邮箱，回车或点击添加"
                className="ops-input flex-1"
              />
              <button
                type="button"
                onClick={() => onAddRecipient()}
                className="ops-btn ops-btn-ghost inline-flex items-center gap-1"
              >
                <Plus className="h-4 w-4" />
                添加
              </button>
            </div>
          ) : null}

          {canWrite && suggestedAdminEmails.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
                快捷选用已授权管理员：
              </span>
              {suggestedAdminEmails.map((addr) => {
                const added = recipients.includes(addr);
                return (
                  <button
                    key={addr}
                    type="button"
                    disabled={added}
                    onClick={() => onAddRecipient(addr)}
                    className="rounded-md border px-2 py-0.5 text-[11.5px] transition disabled:opacity-40"
                    style={{ borderColor: 'var(--ops-border)', color: 'var(--ops-ink-2)' }}
                  >
                    {added ? '✓ ' : '+ '}
                    {addr}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <div className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              大洲范围（不选 = 全部地区）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {DAILY_REPORT_CONTINENT_OPTIONS.map((opt) => {
                const active = continents.includes(opt.code);
                return (
                  <button
                    key={opt.code}
                    type="button"
                    disabled={!canWrite}
                    onClick={() => onToggleContinent(opt.code)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'border-[#0c181a] bg-[#0c181a] text-[#e6fc5c] dark:border-[#e6fc5c] dark:bg-[#e6fc5c] dark:text-[#0c181a]'
                        : ''
                    }`}
                    style={active ? undefined : { borderColor: 'var(--ops-border)', color: 'var(--ops-ink-2)' }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              岗位类型（不选 = 全部类型）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {EMPLOYMENT_KIND_CODES.filter((k) => k !== 'unknown').map((kind) => {
                const active = employmentKinds.includes(kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    disabled={!canWrite}
                    onClick={() => onToggleKind(kind)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'border-[#0c181a] bg-[#0c181a] text-[#e6fc5c] dark:border-[#e6fc5c] dark:bg-[#e6fc5c] dark:text-[#0c181a]'
                        : ''
                    }`}
                    style={active ? undefined : { borderColor: 'var(--ops-border)', color: 'var(--ops-ink-2)' }}
                  >
                    {kind}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </AdminSectionCard>
  );
}
