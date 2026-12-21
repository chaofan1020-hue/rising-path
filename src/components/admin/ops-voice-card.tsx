'use client';

import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Info,
  Loader2,
  Pencil,
  Play,
  Power,
  Square,
  Star,
  Trash2,
} from 'lucide-react';
import { AdminStatusPill } from '@/components/admin/ui-primitives';
import { VOICE_STYLE_LABELS } from '@/components/admin/ops-voice-dialog';
import type {
  ExcludedDoubaoVoiceInfo,
  ManagedDoubaoVoice,
  VoiceLanguage,
} from '@/lib/interview-voice-catalog';

export function OpsVoiceCard({
  voice,
  isPlaying,
  isLoadingAudio,
  isMutating,
  isLastEnabled,
  onPreview,
  onMakeDefault,
  onToggleEnabled,
  onEdit,
  onDelete,
}: {
  voice: ManagedDoubaoVoice;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  isMutating: boolean;
  isLastEnabled: boolean;
  onPreview: () => void;
  onMakeDefault: () => void;
  onToggleEnabled: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [confirmingDel, setConfirmingDel] = useState(false);

  return (
    <div
      className="flex flex-col justify-between gap-4 rounded-2xl border p-5"
      style={{
        borderColor: isPlaying ? 'var(--ops-ink)' : 'var(--ops-border)',
        backgroundColor: voice.enabled ? 'var(--ops-panel)' : 'var(--ops-subtle)',
        boxShadow: isPlaying ? '0 0 0 2px var(--ops-lime)' : 'none',
        opacity: voice.enabled ? 1 : 0.72,
      }}
    >
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-semibold tracking-tight">{voice.label}</span>
            <AdminStatusPill
              label={voice.language === 'zh' ? '中文' : 'English'}
              tone={voice.language === 'zh' ? 'lime' : 'slate'}
            />
            <AdminStatusPill label={voice.gender === 'female' ? '女声' : '男声'} tone="slate" />
            {voice.isDefault ? <AdminStatusPill label="默认兜底" tone="emerald" /> : null}
          </div>
          <AdminStatusPill
            label={voice.enabled ? '启用' : '停用'}
            tone={voice.enabled ? 'emerald' : 'amber'}
            pulse={isPlaying}
          />
        </div>

        <div className="flex items-center gap-1.5">
          <code
            className="truncate rounded-md px-2 py-1 font-mono text-xs"
            style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-muted)' }}
          >
            {voice.id}
          </code>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(voice.id);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            className="ops-btn ops-btn-sm ops-btn-ghost px-1.5"
            title="复制 Voice ID"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>

        {voice.note ? (
          <p className="line-clamp-2 text-[13px] leading-relaxed" style={{ color: 'var(--ops-muted)' }}>
            {voice.note}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {voice.styles.map((s) => (
            <span
              key={s}
              className="rounded-md border px-2 py-0.5 text-xs"
              style={{ borderColor: 'var(--ops-border)', backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-ink-2)' }}
            >
              {VOICE_STYLE_LABELS[s] || s}
            </span>
          ))}
        </div>
      </div>

      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t pt-3.5"
        style={{ borderColor: 'var(--ops-border)' }}
      >
        <button
          type="button"
          onClick={onPreview}
          className={`ops-btn ops-btn-sm ${isPlaying ? 'ops-btn-lime' : ''}`}
        >
          {isLoadingAudio ? (
            <><Loader2 className="h-3.5 w-3.5 animate-spin" />合成中</>
          ) : isPlaying ? (
            <><Square className="h-3.5 w-3.5" />停止试听</>
          ) : (
            <><Play className="h-3.5 w-3.5" />试听音色</>
          )}
        </button>

        <div className="flex items-center gap-1">
          {voice.enabled && !voice.isDefault ? (
            <button
              type="button"
              disabled={isMutating}
              onClick={onMakeDefault}
              className="ops-btn ops-btn-sm ops-btn-ghost"
              title="设为默认"
            >
              <Star className="h-3 w-3" />
            </button>
          ) : null}
          <button
            type="button"
            disabled={isMutating || isLastEnabled}
            onClick={onToggleEnabled}
            className="ops-btn ops-btn-sm"
          >
            <Power className="h-3 w-3" />
            {voice.enabled ? '停用' : '启用'}
          </button>
          <button type="button" onClick={onEdit} className="ops-btn ops-btn-sm ops-btn-ghost">
            <Pencil className="h-3 w-3" />
          </button>
          {confirmingDel ? (
            <>
              <button
                type="button"
                disabled={isMutating}
                onClick={() => {
                  setConfirmingDel(false);
                  onDelete();
                }}
                className="ops-btn ops-btn-sm ops-btn-danger"
              >
                删
              </button>
              <button type="button" onClick={() => setConfirmingDel(false)} className="ops-btn ops-btn-sm">
                取消
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={isLastEnabled}
              onClick={() => setConfirmingDel(true)}
              className="ops-btn ops-btn-sm ops-btn-ghost text-rose-500"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function OpsExcludedVoicesPanel({
  excluded,
  playingKey,
  onPreview,
}: {
  excluded: ExcludedDoubaoVoiceInfo[];
  playingKey: string | null;
  onPreview: (key: string, id: string, lang: VoiceLanguage) => void;
}) {
  const [open, setOpen] = useState(false);
  if (excluded.length === 0) return null;

  return (
    <div className="ops-panel overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-medium"
      >
        <span className="flex items-center gap-2">
          <Info className="h-3.5 w-3.5" style={{ color: 'var(--ops-muted)' }} />
          查看已自动剔除的 {excluded.length} 个不适合严肃面试的音色（魅力女友 / 团子 / 鸡汤女 / 直播主持等）
        </span>
        {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
      </button>
      {open ? (
        <div
          className="grid gap-2 border-t p-3.5 md:grid-cols-2 xl:grid-cols-3"
          style={{ borderColor: 'var(--ops-border)' }}
        >
          {excluded.map((ex) => {
            const k = `ex:${ex.language}:${ex.id}`;
            const pLang: VoiceLanguage = ex.language === 'en' ? 'en' : 'zh';
            return (
              <div key={k} className="ops-inset flex items-center justify-between gap-2 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{ex.name}</div>
                  <div className="truncate text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                    {ex.reason}
                  </div>
                </div>
                <button type="button" onClick={() => onPreview(k, ex.id, pLang)} className="ops-btn ops-btn-sm">
                  {playingKey === k ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}对比
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
