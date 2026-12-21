'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Mic2, Plus, RefreshCw, RotateCcw, Square } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminSegmentedTabs,
  OpsSearchInput,
} from '@/components/admin/ui-primitives';
import { OpsExcludedVoicesPanel, OpsVoiceCard } from '@/components/admin/ops-voice-card';
import {
  OpsVoiceDrawer,
  VOICE_STYLE_LABELS,
  emptyVoiceCreateForm,
  type VoiceFormState,
} from '@/components/admin/ops-voice-dialog';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import type { InterviewVoiceStyle } from '@/lib/interview-company-context';
import type {
  ExcludedDoubaoVoiceInfo,
  ManagedDoubaoVoice,
  VoiceGender,
  VoiceLanguage,
} from '@/lib/interview-voice-catalog';

interface VoicesApiPayload {
  voices: ManagedDoubaoVoice[];
  source: 'database' | 'default';
  updatedAt: string | null;
  summary: { total: number; enabledTotal: number; zhTotal: number; zhEnabled: number; enTotal: number; enEnabled: number };
  excludedVoices: ExcludedDoubaoVoiceInfo[];
}

const DEFAULT_SCRIPT_ZH = '你好，我是今天的面试官。刚才看了你简历里的核心项目，能直接讲讲你当时做出的最关键技术取舍吗？';
const DEFAULT_SCRIPT_EN = 'Hi, I will be your interviewer today. Looking at the main project on your resume, could you walk me through the toughest trade-off you personally owned?';

export function OpsVoicesView({ isActive = true }: { isActive?: boolean }) {
  const query = useAdminQuery<VoicesApiPayload>('/api/admin/voices');

  const [langFilter, setLangFilter] = useState<'all' | VoiceLanguage>('all');
  const [genderFilter, setGenderFilter] = useState<'all' | VoiceGender>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [search, setSearch] = useState('');

  const [scriptZh, setScriptZh] = useState(DEFAULT_SCRIPT_ZH);
  const [scriptEn, setScriptEn] = useState(DEFAULT_SCRIPT_EN);
  const [speechRate, setSpeechRate] = useState('0');
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);

  const [mutatingKey, setMutatingKey] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState<VoiceFormState>(() => emptyVoiceCreateForm('zh'));
  const [savingForm, setSavingForm] = useState(false);
  const [drawerErr, setDrawerErr] = useState('');
  const [drawerPreviewInfo, setDrawerPreviewInfo] = useState('');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const stopAudio = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setPlayingKey(null);
    setLoadingAudioKey(null);
  }, []);

  useEffect(() => {
    if (!isActive) stopAudio();
  }, [isActive, stopAudio]);

  useEffect(() => () => stopAudio(), [stopAudio]);

  const previewVoice = useCallback(
    async (key: string, voiceId: string, language: VoiceLanguage, inDrawer = false) => {
      if (playingKey === key || loadingAudioKey === key) {
        stopAudio();
        return;
      }
      stopAudio();
      const trimmed = voiceId.trim();
      if (!trimmed) {
        if (inDrawer) setDrawerErr('请先输入豆包 Voice ID 再试听');
        return;
      }
      if (inDrawer) {
        setDrawerErr('');
        setDrawerPreviewInfo('');
      } else {
        setErr('');
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setLoadingAudioKey(key);

      try {
        const text = language === 'en' ? (scriptEn.trim() || DEFAULT_SCRIPT_EN) : (scriptZh.trim() || DEFAULT_SCRIPT_ZH);
        const res = await fetch('/api/admin/voices/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ voiceId: trimmed, language, text, speechRate: Number(speechRate) || 0, pitch: 0 }),
          signal: controller.signal,
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j?.error || `试听失败 (${res.status})`);
        }
        const blob = await res.blob();
        if (controller.signal.aborted) return;

        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => setPlayingKey((p) => (p === key ? null : p));
        setLoadingAudioKey(null);
        setPlayingKey(key);
        if (inDrawer) {
          setDrawerPreviewInfo(`豆包实测合成通过（${Math.max(1, Math.round(blob.size / 1024))} KB），正在播放`);
        }
        await audio.play();
      } catch (e) {
        if (controller.signal.aborted) return;
        const msg = e instanceof Error ? e.message : '试听失败';
        if (inDrawer) setDrawerErr(msg);
        else setErr(msg);
        setLoadingAudioKey(null);
        setPlayingKey(null);
      }
    },
    [loadingAudioKey, playingKey, scriptEn, scriptZh, speechRate, stopAudio],
  );

  const voices = useMemo(() => query.data?.voices ?? [], [query.data]);
  const excluded = query.data?.excludedVoices ?? [];
  const summary = query.data?.summary ?? { total: 0, enabledTotal: 0, zhTotal: 0, zhEnabled: 0, enTotal: 0, enEnabled: 0 };
  const source = query.data?.source ?? 'default';

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return voices.filter((v) => {
      if (langFilter !== 'all' && v.language !== langFilter) return false;
      if (genderFilter !== 'all' && v.gender !== genderFilter) return false;
      if (statusFilter === 'enabled' && !v.enabled) return false;
      if (statusFilter === 'disabled' && v.enabled) return false;
      if (q) {
        const hay = `${v.label} ${v.id} ${v.note || ''} ${v.styles.map((s) => VOICE_STYLE_LABELS[s]).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [genderFilter, langFilter, search, statusFilter, voices]);

  const mutateServer = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown, okMsg?: string) => {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || '操作失败');
    invalidateAdminCache('/api/admin/voices');
    await query.reload(true);
    if (okMsg) setNotice(okMsg);
  };

  const runVoiceAction = async (key: string, fn: () => Promise<void>) => {
    setMutatingKey(key);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setMutatingKey(null);
    }
  };

  const submitForm = async () => {
    if (!form.id.trim() || !form.label.trim()) {
      setDrawerErr('请完整填写豆包 Voice ID 与显示名称');
      return;
    }
    setSavingForm(true);
    setDrawerErr('');
    try {
      const isCreate = form.mode === 'create';
      await mutateServer(
        isCreate ? 'POST' : 'PATCH',
        '/api/admin/voices',
        { id: form.id.trim(), language: form.language, gender: form.gender, label: form.label.trim(), styles: form.styles, note: form.note.trim(), enabled: form.enabled, isDefault: form.isDefault },
        isCreate ? `已添加音色「${form.label.trim()}」，新面试即时生效` : `已保存「${form.label.trim()}」`,
      );
      setDrawerOpen(false);
    } catch (e) {
      setDrawerErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingForm(false);
    }
  };

  return (
    <AdminPageShell
      title="豆包音色控制台"
      description="直连豆包 Seed TTS 3.0 实时试听、增删与启停，改动无需重启即刻同步至 AI Mock"
      permission={ADMIN_PERMISSIONS.configWrite}
      refreshing={query.refreshing}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <OpsSearchInput value={search} onChange={setSearch} placeholder="搜名称、Voice ID 或风格…" className="w-52" />
          <button type="button" onClick={() => void query.reload(true)} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${query.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
          {source === 'database' ? (
            confirmReset ? (
              <>
                <button
                  type="button"
                  disabled={mutatingKey === 'reset'}
                  onClick={() => {
                    setConfirmReset(false);
                    void runVoiceAction('reset', () =>
                      mutateServer('PATCH', '/api/admin/voices', { action: 'reset' }, '已恢复为内置精选职场默认音色池'),
                    );
                  }}
                  className="ops-btn ops-btn-danger"
                >
                  确认恢复默认
                </button>
                <button type="button" onClick={() => setConfirmReset(false)} className="ops-btn">取消</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmReset(true)} className="ops-btn">
                <RotateCcw className="h-3.5 w-3.5" />恢复默认
              </button>
            )
          ) : null}
          <button
            type="button"
            onClick={() => {
              setForm(emptyVoiceCreateForm(langFilter === 'en' ? 'en' : 'zh'));
              setDrawerErr('');
              setDrawerPreviewInfo('');
              setDrawerOpen(true);
            }}
            className="ops-btn ops-btn-primary"
          >
            <Plus className="h-3.5 w-3.5" />添加音色
          </button>
        </div>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {err || query.error ? <AdminBanner tone="error" message={err || query.error} onDismiss={() => setErr('')} /> : null}
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <AdminKpiCard label="中文面试池 (启用/总计)" value={`${summary.zhEnabled} / ${summary.zhTotal}`} tone="lime" onClick={() => setLangFilter('zh')} />
          <AdminKpiCard label="英文面试池 (启用/总计)" value={`${summary.enEnabled} / ${summary.enTotal}`} tone="emerald" onClick={() => setLangFilter('en')} />
          <AdminKpiCard label="全站生效总音色" value={summary.enabledTotal} sub={`共配置 ${summary.total} 条`} onClick={() => setLangFilter('all')} />
          <AdminKpiCard label="当前配置源" value={source === 'database' ? '数据库自定义' : '内置精选默认'} sub="已剔除娱乐/播音腔及口音错配" />
        </div>

        <div className="ops-panel flex flex-wrap items-center gap-3 px-5 py-4 text-[13.5px]">
          <span className="font-semibold">试听台词：</span>
          <input value={scriptZh} onChange={(e) => setScriptZh(e.target.value)} className="ops-input min-w-[240px] flex-1" placeholder="中文试听台词" />
          <input value={scriptEn} onChange={(e) => setScriptEn(e.target.value)} className="ops-input min-w-[240px] flex-1" placeholder="English preview line" />
          <select value={speechRate} onChange={(e) => setSpeechRate(e.target.value)} className="ops-select">
            <option value="-8">语速偏慢 (-8)</option>
            <option value="0">标准语速 (0)</option>
            <option value="10">干脆利落 (+10)</option>
          </select>
          {playingKey ? (
            <button type="button" onClick={stopAudio} className="ops-btn ops-btn-danger">
              <Square className="h-3.5 w-3.5" />停止播放
            </button>
          ) : null}
        </div>

        <AdminSectionCard
          noPadding
          title={`面试音色矩阵（${filtered.length}）`}
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <AdminSegmentedTabs items={[{ id: 'all', label: '全部语言' }, { id: 'zh', label: '中文 ZH' }, { id: 'en', label: '英文 EN' }]} value={langFilter} onChange={setLangFilter} />
              <AdminSegmentedTabs items={[{ id: 'all', label: '全部性别' }, { id: 'female', label: '女声' }, { id: 'male', label: '男声' }]} value={genderFilter} onChange={setGenderFilter} />
              <AdminSegmentedTabs items={[{ id: 'all', label: '全部' }, { id: 'enabled', label: '启用' }, { id: 'disabled', label: '停用' }]} value={statusFilter} onChange={setStatusFilter} />
            </div>
          }
        >
          {query.initialLoading ? (
            <div className="grid gap-4 p-5 sm:p-6 md:grid-cols-2">
              {Array.from({ length: 6 }).map((_, i) => <div key={i} className="ops-skeleton h-36 w-full" />)}
            </div>
          ) : filtered.length === 0 ? (
            <AdminEmptyState icon={<Mic2 className="h-5 w-5" />} title="没有匹配的豆包音色" />
          ) : (
            <div className="grid gap-4 p-5 sm:p-6 md:grid-cols-2">
              {filtered.map((v) => {
                const key = `${v.language}:${v.id}`;
                const enabledInLang = v.language === 'zh' ? summary.zhEnabled : summary.enEnabled;
                return (
                  <OpsVoiceCard
                    key={key}
                    voice={v}
                    isPlaying={playingKey === key}
                    isLoadingAudio={loadingAudioKey === key}
                    isMutating={mutatingKey === key}
                    isLastEnabled={v.enabled && enabledInLang <= 1}
                    onPreview={() => void previewVoice(key, v.id, v.language)}
                    onMakeDefault={() =>
                      void runVoiceAction(key, () =>
                        mutateServer('PATCH', '/api/admin/voices', { id: v.id, language: v.language, isDefault: true }, `已将「${v.label}」设为默认`),
                      )
                    }
                    onToggleEnabled={() =>
                      void runVoiceAction(key, () =>
                        mutateServer('PATCH', '/api/admin/voices', { id: v.id, language: v.language, enabled: !v.enabled }, v.enabled ? `已停用「${v.label}」` : `已启用「${v.label}」`),
                      )
                    }
                    onEdit={() => {
                      setForm({ mode: 'edit', id: v.id, language: v.language, gender: v.gender, label: v.label, styles: v.styles.length ? [...v.styles] : ['balanced'], note: v.note || '', enabled: v.enabled, isDefault: Boolean(v.isDefault) });
                      setDrawerErr('');
                      setDrawerPreviewInfo('');
                      setDrawerOpen(true);
                    }}
                    onDelete={() =>
                      void runVoiceAction(key, () =>
                        mutateServer('DELETE', `/api/admin/voices?id=${encodeURIComponent(v.id)}&language=${v.language}`, undefined, `已移除「${v.label}」`),
                      )
                    }
                  />
                );
              })}
            </div>
          )}
        </AdminSectionCard>

        <OpsExcludedVoicesPanel
          excluded={excluded}
          playingKey={playingKey}
          onPreview={(k, id, lang) => void previewVoice(k, id, lang)}
        />
      </div>

      <OpsVoiceDrawer
        open={drawerOpen}
        form={form}
        saving={savingForm}
        error={drawerErr}
        previewInfo={drawerPreviewInfo}
        isPlayingPreview={playingKey === 'drawer-preview'}
        isLoadingPreview={loadingAudioKey === 'drawer-preview'}
        onClose={() => { setDrawerOpen(false); stopAudio(); }}
        onChange={(patch) => setForm((p) => ({ ...p, ...patch }))}
        onToggleStyle={(style: InterviewVoiceStyle) =>
          setForm((p) => {
            const has = p.styles.includes(style);
            if (has && p.styles.length <= 1) return p;
            return { ...p, styles: has ? p.styles.filter((s) => s !== style) : [...p.styles, style] };
          })
        }
        onPreview={() => void previewVoice('drawer-preview', form.id, form.language, true)}
        onSubmit={() => void submitForm()}
      />
    </AdminPageShell>
  );
}
