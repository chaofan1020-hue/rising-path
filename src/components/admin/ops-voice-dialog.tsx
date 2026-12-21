'use client';

import { Loader2, Play, Square } from 'lucide-react';
import { AdminBanner, OpsDrawer } from '@/components/admin/ui-primitives';
import type { InterviewVoiceStyle } from '@/lib/interview-company-context';
import type { VoiceGender, VoiceLanguage } from '@/lib/interview-voice-catalog';

export const VOICE_STYLE_LABELS: Record<InterviewVoiceStyle, string> = {
  analytical: '冷静理性',
  direct: '干脆利落',
  warm: '温和亲和',
  executive: '资深高管',
  creative: '开放创意',
  balanced: '综合均衡',
};

export const ALL_VOICE_STYLE_LIST: InterviewVoiceStyle[] = [
  'analytical',
  'direct',
  'warm',
  'executive',
  'creative',
  'balanced',
];

export interface VoiceFormState {
  mode: 'create' | 'edit';
  id: string;
  language: VoiceLanguage;
  gender: VoiceGender;
  label: string;
  styles: InterviewVoiceStyle[];
  note: string;
  enabled: boolean;
  isDefault: boolean;
}

export function emptyVoiceCreateForm(defaultLang: VoiceLanguage): VoiceFormState {
  return {
    mode: 'create',
    id: '',
    language: defaultLang,
    gender: 'female',
    label: '',
    styles: ['balanced'],
    note: '',
    enabled: true,
    isDefault: false,
  };
}

export function OpsVoiceDrawer({
  open,
  form,
  saving,
  error,
  previewInfo,
  isPlayingPreview,
  isLoadingPreview,
  onClose,
  onChange,
  onToggleStyle,
  onPreview,
  onSubmit,
}: {
  open: boolean;
  form: VoiceFormState;
  saving: boolean;
  error: string;
  previewInfo: string;
  isPlayingPreview: boolean;
  isLoadingPreview: boolean;
  onClose: () => void;
  onChange: (patch: Partial<VoiceFormState>) => void;
  onToggleStyle: (style: InterviewVoiceStyle) => void;
  onPreview: () => void;
  onSubmit: () => void;
}) {
  return (
    <OpsDrawer
      open={open}
      onClose={onClose}
      title={form.mode === 'create' ? '添加豆包面试音色' : '编辑豆包面试音色'}
      subtitle="支持先直连豆包 Seed TTS 3.0 试听验证，确认合适后再保存入库"
      actions={
        <button type="button" disabled={saving} onClick={onSubmit} className="ops-btn ops-btn-primary">
          {saving ? '保存中…' : form.mode === 'create' ? '确认添加' : '保存修改'}
        </button>
      }
    >
      <div className="space-y-4 text-[13.5px]">
        {error ? <AdminBanner tone="error" message={error} /> : null}
        {previewInfo ? <AdminBanner tone="success" message={previewInfo} /> : null}

        <div className="space-y-1.5">
          <label className="font-semibold">豆包 Voice ID *</label>
          <div className="flex gap-2">
            <input
              value={form.id}
              disabled={form.mode === 'edit'}
              onChange={(e) => onChange({ id: e.target.value })}
              placeholder="如：multi_male_m191_v3_uranus_bigtts"
              className="ops-input flex-1 font-mono"
            />
            <button type="button" onClick={onPreview} className="ops-btn">
              {isLoadingPreview ? (
                <><Loader2 className="h-3.5 w-3.5 animate-spin" />合成中</>
              ) : isPlayingPreview ? (
                <><Square className="h-3 w-3" />停止</>
              ) : (
                <><Play className="h-3 w-3" />先试听验证</>
              )}
            </button>
          </div>
          <p className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            支持火山引擎豆包 Seed TTS 3.0 官方音色 ID（如 <code className="font-mono">multi_*_v3_uranus_bigtts</code>、<code className="font-mono">zh_*</code>、<code className="font-mono">en_*</code> 等）。
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="font-semibold">显示名称 *</label>
          <input
            value={form.label}
            onChange={(e) => onChange({ label: e.target.value })}
            placeholder="例如：沉稳架构师男声"
            className="ops-input w-full"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1.5">
            <label className="font-semibold">所属面试语言池</label>
            <select
              value={form.language}
              disabled={form.mode === 'edit'}
              onChange={(e) => onChange({ language: e.target.value as VoiceLanguage })}
              className="ops-select w-full"
            >
              <option value="zh">中文面试池 (ZH)</option>
              <option value="en">英文面试池 (EN)</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="font-semibold">面试官性别</label>
            <select
              value={form.gender}
              onChange={(e) => onChange({ gender: e.target.value as VoiceGender })}
              className="ops-select w-full"
            >
              <option value="female">女声 (Female)</option>
              <option value="male">男声 (Male)</option>
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="font-semibold">适用面试风格（至少选 1 项）</label>
          <div className="flex flex-wrap gap-1.5">
            {ALL_VOICE_STYLE_LIST.map((style) => {
              const active = form.styles.includes(style);
              return (
                <button
                  key={style}
                  type="button"
                  onClick={() => onToggleStyle(style)}
                  className="rounded-lg border px-3 py-1.5 text-[13px] font-medium"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--ops-lime)',
                          borderColor: 'var(--ops-lime-deep)',
                          color: '#0b1315',
                        }
                      : {
                          backgroundColor: 'var(--ops-subtle)',
                          borderColor: 'var(--ops-border)',
                          color: 'var(--ops-ink-2)',
                        }
                  }
                >
                  {VOICE_STYLE_LABELS[style]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="font-semibold">音色说明备注（可选）</label>
          <input
            value={form.note}
            onChange={(e) => onChange({ note: e.target.value })}
            placeholder="例如：低沉克制，适合系统设计深挖与终面"
            className="ops-input w-full"
          />
        </div>

        <div className="ops-inset space-y-2 p-3">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) =>
                onChange({
                  enabled: e.target.checked,
                  isDefault: e.target.checked ? form.isDefault : false,
                })
              }
            />
            <span>立即启用（参与线上 AI Mock 面试随机抽选）</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.isDefault}
              onChange={(e) =>
                onChange({
                  isDefault: e.target.checked,
                  enabled: e.target.checked ? true : form.enabled,
                })
              }
            />
            <span>设为该语言的默认兜底音色</span>
          </label>
        </div>
      </div>
    </OpsDrawer>
  );
}
