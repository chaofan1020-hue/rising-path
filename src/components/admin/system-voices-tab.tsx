'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Info,
  Loader2,
  Mic2,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Star,
  Trash2,
  Volume2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';
import { useAdminPermissions } from '@/components/admin-shell';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import type { InterviewVoiceStyle } from '@/lib/interview-company-context';
import type {
  ExcludedDoubaoVoiceInfo,
  ManagedDoubaoVoice,
  VoiceGender,
  VoiceLanguage,
} from '@/lib/interview-voice-catalog';

interface VoiceSummary {
  total: number;
  enabledTotal: number;
  zhTotal: number;
  zhEnabled: number;
  enTotal: number;
  enEnabled: number;
}

const STYLE_LABELS: Record<InterviewVoiceStyle, string> = {
  analytical: '冷静理性',
  direct: '干脆利落',
  warm: '温和亲和',
  executive: '资深高管',
  creative: '开放创意',
  balanced: '综合均衡',
};

const ALL_STYLES: InterviewVoiceStyle[] = [
  'analytical',
  'direct',
  'warm',
  'executive',
  'creative',
  'balanced',
];

const DEFAULT_SCRIPT_ZH = '你好，我是今天的面试官。刚才看了你简历里的核心项目，能直接讲讲你当时做出的最关键技术取舍吗？';
const DEFAULT_SCRIPT_EN = 'Hi, I will be your interviewer today. Looking at the main project on your resume, could you walk me through the toughest trade-off you personally owned?';

interface VoiceFormState {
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

function emptyCreateForm(defaultLang: VoiceLanguage): VoiceFormState {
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

function formatDateTime(iso: string | null): string {
  if (!iso) return '内置默认';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SystemVoicesTab() {
  const { hasPermission } = useAdminPermissions();
  const canManage = hasPermission(ADMIN_PERMISSIONS.configWrite);

  const [voices, setVoices] = useState<ManagedDoubaoVoice[]>([]);
  const [excludedVoices, setExcludedVoices] = useState<ExcludedDoubaoVoiceInfo[]>([]);
  const [source, setSource] = useState<'database' | 'default'>('default');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [summary, setSummary] = useState<VoiceSummary>({
    total: 0,
    enabledTotal: 0,
    zhTotal: 0,
    zhEnabled: 0,
    enTotal: 0,
    enEnabled: 0,
  });

  const [loading, setLoading] = useState(true);
  const [mutatingKey, setMutatingKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Filters
  const [langFilter, setLangFilter] = useState<'all' | VoiceLanguage>('all');
  const [genderFilter, setGenderFilter] = useState<'all' | VoiceGender>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [search, setSearch] = useState('');

  // Audition controls
  const [scriptZh, setScriptZh] = useState(DEFAULT_SCRIPT_ZH);
  const [scriptEn, setScriptEn] = useState(DEFAULT_SCRIPT_EN);
  const [speechRate, setSpeechRate] = useState<string>('0');
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showExcluded, setShowExcluded] = useState(false);

  // Add/Edit Dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<VoiceFormState>(() => emptyCreateForm('zh'));
  const [savingForm, setSavingForm] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [dialogPreviewInfo, setDialogPreviewInfo] = useState('');

  // Delete / Reset confirmations
  const [pendingDelete, setPendingDelete] = useState<ManagedDoubaoVoice | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Audio playback refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  const stopAudio = useCallback(() => {
    if (previewAbortRef.current) {
      previewAbortRef.current.abort();
      previewAbortRef.current = null;
    }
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

  useEffect(() => () => stopAudio(), [stopAudio]);

  const applyServerPayload = useCallback((json: {
    voices?: ManagedDoubaoVoice[];
    source?: 'database' | 'default';
    updatedAt?: string | null;
    summary?: VoiceSummary;
    excludedVoices?: ExcludedDoubaoVoiceInfo[];
  }) => {
    if (Array.isArray(json.voices)) setVoices(json.voices);
    if (json.source) setSource(json.source);
    if (json.updatedAt !== undefined) setUpdatedAt(json.updatedAt);
    if (json.summary) setSummary(json.summary);
    if (Array.isArray(json.excludedVoices)) setExcludedVoices(json.excludedVoices);
  }, []);

  const load = useCallback(async (forceRefresh = false) => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/admin/voices${forceRefresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '读取豆包音色列表失败');
      applyServerPayload(json);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取豆包音色列表失败');
    } finally {
      setLoading(false);
    }
  }, [applyServerPayload, canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const previewVoice = useCallback(async (
    key: string,
    voiceId: string,
    language: VoiceLanguage,
    options: { inDialog?: boolean } = {},
  ) => {
    if (playingKey === key || loadingAudioKey === key) {
      stopAudio();
      return;
    }
    stopAudio();

    const trimmedId = voiceId.trim();
    if (!trimmedId) {
      if (options.inDialog) setDialogError('请先填写豆包音色 ID 再试听');
      else setError('缺少音色 ID');
      return;
    }

    if (options.inDialog) {
      setDialogError('');
      setDialogPreviewInfo('');
    } else {
      setError('');
    }

    const controller = new AbortController();
    previewAbortRef.current = controller;
    setLoadingAudioKey(key);

    try {
      const text = language === 'en' ? (scriptEn.trim() || DEFAULT_SCRIPT_EN) : (scriptZh.trim() || DEFAULT_SCRIPT_ZH);
      const res = await fetch('/api/admin/voices/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voiceId: trimmedId,
          language,
          text,
          speechRate: Number(speechRate) || 0,
          pitch: 0,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        let message = `试听失败（HTTP ${res.status}）`;
        try {
          const errJson = await res.json();
          if (errJson?.error) message = errJson.error;
        } catch {
          // ignore json parse failure
        }
        throw new Error(message);
      }

      const blob = await res.blob();
      if (controller.signal.aborted) return;

      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;

      audio.onended = () => {
        setPlayingKey((prev) => (prev === key ? null : prev));
      };
      audio.onerror = () => {
        setPlayingKey((prev) => (prev === key ? null : prev));
        const msg = '浏览器无法播放返回的音频流';
        if (options.inDialog) setDialogError(msg);
        else setError(msg);
      };

      setLoadingAudioKey(null);
      setPlayingKey(key);
      if (options.inDialog) {
        const kb = Math.max(1, Math.round(blob.size / 1024));
        setDialogPreviewInfo(`豆包实测合成成功（${kb} KB），正在播放试听`);
      }
      await audio.play();
    } catch (reason) {
      if (controller.signal.aborted) return;
      const msg = reason instanceof Error ? reason.message : '试听合成失败';
      if (options.inDialog) setDialogError(msg);
      else setError(msg);
      setLoadingAudioKey(null);
      setPlayingKey(null);
    }
  }, [loadingAudioKey, playingKey, scriptEn, scriptZh, speechRate, stopAudio]);

  const filteredVoices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return voices.filter((v) => {
      if (langFilter !== 'all' && v.language !== langFilter) return false;
      if (genderFilter !== 'all' && v.gender !== genderFilter) return false;
      if (statusFilter === 'enabled' && !v.enabled) return false;
      if (statusFilter === 'disabled' && v.enabled) return false;
      if (q) {
        const hay = `${v.label} ${v.id} ${v.note || ''} ${v.styles.map((s) => STYLE_LABELS[s]).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [voices, langFilter, genderFilter, statusFilter, search]);

  const openCreateDialog = () => {
    setForm(emptyCreateForm(langFilter === 'en' ? 'en' : 'zh'));
    setDialogError('');
    setDialogPreviewInfo('');
    setDialogOpen(true);
  };

  const openEditDialog = (voice: ManagedDoubaoVoice) => {
    setForm({
      mode: 'edit',
      id: voice.id,
      language: voice.language,
      gender: voice.gender,
      label: voice.label,
      styles: voice.styles.length > 0 ? [...voice.styles] : ['balanced'],
      note: voice.note || '',
      enabled: voice.enabled,
      isDefault: Boolean(voice.isDefault),
    });
    setDialogError('');
    setDialogPreviewInfo('');
    setDialogOpen(true);
  };

  const toggleFormStyle = (style: InterviewVoiceStyle) => {
    setForm((prev) => {
      const exists = prev.styles.includes(style);
      if (exists) {
        if (prev.styles.length <= 1) return prev;
        return { ...prev, styles: prev.styles.filter((s) => s !== style) };
      }
      return { ...prev, styles: [...prev.styles, style] };
    });
  };

  const submitForm = async () => {
    setDialogError('');
    if (!form.id.trim()) {
      setDialogError('请填写豆包音色 ID');
      return;
    }
    if (!form.label.trim()) {
      setDialogError('请填写音色显示名称');
      return;
    }

    setSavingForm(true);
    try {
      const isCreate = form.mode === 'create';
      const res = await fetch('/api/admin/voices', {
        method: isCreate ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: form.id.trim(),
          language: form.language,
          gender: form.gender,
          label: form.label.trim(),
          styles: form.styles,
          note: form.note.trim(),
          enabled: form.enabled,
          isDefault: form.isDefault,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || (isCreate ? '添加音色失败' : '保存音色失败'));
      applyServerPayload(json);
      setDialogOpen(false);
      setNotice(isCreate ? `已添加豆包音色「${form.label.trim()}」，新发起的 AI Mock 面试将立即生效` : `已更新音色「${form.label.trim()}」`);
    } catch (reason) {
      setDialogError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setSavingForm(false);
    }
  };

  const toggleVoiceEnabled = async (voice: ManagedDoubaoVoice) => {
    const key = `${voice.language}:${voice.id}`;
    setMutatingKey(key);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/voices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: voice.id,
          language: voice.language,
          enabled: !voice.enabled,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '切换音色状态失败');
      applyServerPayload(json);
      setNotice(voice.enabled ? `已停用「${voice.label}」，后续面试不再分配该音色` : `已启用「${voice.label}」`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '切换音色状态失败');
    } finally {
      setMutatingKey(null);
    }
  };

  const setDefaultVoice = async (voice: ManagedDoubaoVoice) => {
    const key = `${voice.language}:${voice.id}`;
    setMutatingKey(key);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/voices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: voice.id,
          language: voice.language,
          isDefault: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '设置默认音色失败');
      applyServerPayload(json);
      setNotice(`已将「${voice.label}」设为${voice.language === 'zh' ? '中文' : '英文'}面试默认兜底音色`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '设置默认音色失败');
    } finally {
      setMutatingKey(null);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setError('');
    setNotice('');
    try {
      const params = new URLSearchParams({ id: pendingDelete.id, language: pendingDelete.language });
      const res = await fetch(`/api/admin/voices?${params.toString()}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '删除音色失败');
      applyServerPayload(json);
      setNotice(`已从${pendingDelete.language === 'zh' ? '中文' : '英文'}面试池移除「${pendingDelete.label}」`);
      setPendingDelete(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除音色失败');
    } finally {
      setDeleting(false);
    }
  };

  const confirmReset = async () => {
    setResetting(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/voices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '恢复默认音色池失败');
      applyServerPayload(json);
      setResetConfirmOpen(false);
      setNotice('已恢复为精选职场面试默认音色池');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '恢复默认音色池失败');
    } finally {
      setResetting(false);
    }
  };

  const copyVoiceId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // ignore clipboard error
    }
  };

  if (!canManage) {
    return (
      <AdminBanner tone="info" message="当前管理员角色缺少配置写入权限（configWrite），无法管理豆包音色控制台。" />
    );
  }

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}
      {notice && <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} />}

      {/* KPI 汇总 */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <AdminKpiCard
          label="中文面试启用音色"
          value={`${summary.zhEnabled} / ${summary.zhTotal}`}
          sub="中文 AI Mock 自动按面试官性别与风格抽选"
          tone="lime"
          icon={<Mic2 className="h-4 w-4" />}
        />
        <AdminKpiCard
          label="英文面试启用音色"
          value={`${summary.enEnabled} / ${summary.enTotal}`}
          sub="英文 AI Mock 独立音色池，避免口音错配"
          icon={<Volume2 className="h-4 w-4" />}
        />
        <AdminKpiCard
          label="总生效音色"
          value={summary.enabledTotal}
          sub={`共维护 ${summary.total} 条配置，停用后立即不再分配`}
        />
        <AdminKpiCard
          label="配置来源"
          value={source === 'database' ? '后台自定义' : '精选默认'}
          sub={source === 'database' ? `更新于 ${formatDateTime(updatedAt)}` : '已自动剔除娱乐/播音腔等怪异音色'}
          tone={source === 'database' ? 'lime' : 'default'}
        />
      </div>

      {/* 试听台词控制台 */}
      <AdminSectionCard
        title="实时试听台词设置"
        description="点击下方任意音色卡片的「试听」按钮，会直连豆包 Seed TTS 3.0 实时合成并播放（不消耗学员积分）"
        actions={
          <div className="flex items-center gap-2">
            <span className="text-[11px]" style={{ color: 'var(--admin-muted)' }}>试听语速</span>
            <Select value={speechRate} onValueChange={setSpeechRate}>
              <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="-8">沉稳偏慢 (-8)</SelectItem>
                <SelectItem value="0">自然标准 (0)</SelectItem>
                <SelectItem value="10">干脆利落 (+10)</SelectItem>
              </SelectContent>
            </Select>
            {playingKey && (
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={stopAudio}>
                <Square className="mr-1.5 h-3 w-3" />停止播放
              </Button>
            )}
          </div>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <label className="text-[11px] font-medium" style={{ color: 'var(--admin-muted)' }}>
              中文试听台词
            </label>
            <Input
              value={scriptZh}
              onChange={(e) => setScriptZh(e.target.value)}
              placeholder={DEFAULT_SCRIPT_ZH}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium" style={{ color: 'var(--admin-muted)' }}>
              英文试听台词
            </label>
            <Input
              value={scriptEn}
              onChange={(e) => setScriptEn(e.target.value)}
              placeholder={DEFAULT_SCRIPT_EN}
              className="h-8 text-xs"
            />
          </div>
        </div>
      </AdminSectionCard>

      {/* 音色池管理主区 */}
      <AdminSectionCard
        noPadding
        title="豆包面试音色池"
        description="新增、试听、启用/停用或删除音色；改动实时写入数据库并在 30 秒内同步至全站 AI Mock"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-44 sm:w-52">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜名称、Voice ID 或风格…"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Select value={langFilter} onValueChange={(v) => setLangFilter(v as 'all' | VoiceLanguage)}>
              <SelectTrigger className="h-8 w-24 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部语言</SelectItem>
                <SelectItem value="zh">中文池</SelectItem>
                <SelectItem value="en">英文池</SelectItem>
              </SelectContent>
            </Select>
            <Select value={genderFilter} onValueChange={(v) => setGenderFilter(v as 'all' | VoiceGender)}>
              <SelectTrigger className="h-8 w-24 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部性别</SelectItem>
                <SelectItem value="female">女声</SelectItem>
                <SelectItem value="male">男声</SelectItem>
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as 'all' | 'enabled' | 'disabled')}>
              <SelectTrigger className="h-8 w-24 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="enabled">仅已启用</SelectItem>
                <SelectItem value="disabled">仅已停用</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load(true)} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
            {source === 'database' && (
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setResetConfirmOpen(true)}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />恢复精选默认
              </Button>
            )}
            <Button size="sm" className="admin-lime-btn h-8 text-xs" onClick={openCreateDialog}>
              <Plus className="mr-1 h-3.5 w-3.5" />添加音色
            </Button>
          </div>
        }
      >
        {loading ? (
          <div className="grid gap-3 p-5 md:grid-cols-2">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="admin-skeleton h-32 w-full" />
            ))}
          </div>
        ) : filteredVoices.length === 0 ? (
          <AdminEmptyState
            icon={<Mic2 className="h-5 w-5" />}
            title="没有匹配的豆包音色"
            description="可以调整筛选条件，或点击右上角「添加音色」测试并录入新的豆包 Voice ID"
          />
        ) : (
          <div className="grid gap-3 p-5 md:grid-cols-2">
            {filteredVoices.map((voice) => {
              const key = `${voice.language}:${voice.id}`;
              const isPlaying = playingKey === key;
              const isLoadingAudio = loadingAudioKey === key;
              const isMutating = mutatingKey === key;
              const enabledInLang = voice.language === 'zh' ? summary.zhEnabled : summary.enEnabled;
              const isLastEnabled = voice.enabled && enabledInLang <= 1;

              return (
                <div
                  key={key}
                  className="flex flex-col justify-between gap-3 rounded-xl border p-4 transition-colors"
                  style={{
                    borderColor: isPlaying ? 'var(--admin-lime)' : 'var(--admin-line)',
                    backgroundColor: voice.enabled ? 'var(--admin-sur)' : 'var(--admin-sur-2)',
                    opacity: voice.enabled ? 1 : 0.76,
                  }}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold" style={{ color: 'var(--admin-ink)' }}>
                            {voice.label}
                          </span>
                          <AdminStatusPill
                            tone={voice.language === 'zh' ? 'sky' : 'slate'}
                            label={voice.language === 'zh' ? '中文' : 'English'}
                          />
                          <AdminStatusPill
                            tone="slate"
                            label={voice.gender === 'female' ? '女声' : '男声'}
                          />
                          {voice.isDefault && (
                            <AdminStatusPill tone="lime" label="默认兜底" />
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <code
                            className="truncate rounded px-1.5 py-0.5 font-mono text-[11px]"
                            style={{ backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-muted)' }}
                          >
                            {voice.id}
                          </code>
                          <button
                            type="button"
                            onClick={() => void copyVoiceId(voice.id)}
                            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-opacity hover:opacity-80"
                            style={{ color: 'var(--admin-muted-2)' }}
                            title="复制 Voice ID"
                          >
                            {copiedId === voice.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          </button>
                        </div>
                      </div>
                      <AdminStatusPill
                        tone={voice.enabled ? 'emerald' : 'amber'}
                        label={voice.enabled ? '已启用' : '已停用'}
                        pulse={isPlaying}
                      />
                    </div>

                    {voice.note && (
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--admin-muted)' }}>
                        {voice.note}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-1">
                      {voice.styles.map((style) => (
                        <span
                          key={style}
                          className="rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            backgroundColor: 'var(--admin-sur-2)',
                            color: 'var(--admin-muted)',
                            border: '1px solid var(--admin-line)',
                          }}
                        >
                          {STYLE_LABELS[style] || style}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5"
                    style={{ borderColor: 'var(--admin-line)' }}
                  >
                    <Button
                      size="sm"
                      variant={isPlaying ? 'default' : 'outline'}
                      className={`h-7 text-xs ${isPlaying ? 'admin-lime-btn' : ''}`}
                      onClick={() => void previewVoice(key, voice.id, voice.language)}
                    >
                      {isLoadingAudio ? (
                        <><Loader2 className="mr-1.5 h-3 w-3 animate-spin" />合成中…</>
                      ) : isPlaying ? (
                        <><Square className="mr-1.5 h-3 w-3" />停止</>
                      ) : (
                        <><Play className="mr-1.5 h-3 w-3" />试听</>
                      )}
                    </Button>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {voice.enabled && !voice.isDefault && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          disabled={isMutating}
                          onClick={() => void setDefaultVoice(voice)}
                          title="设为该语言的默认兜底音色"
                        >
                          <Star className="mr-1 h-3 w-3" />设为默认
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        disabled={isMutating || isLastEnabled}
                        onClick={() => void toggleVoiceEnabled(voice)}
                        title={isLastEnabled ? '该语言至少需保留 1 个启用音色' : undefined}
                      >
                        <Power className="mr-1 h-3 w-3" />
                        {voice.enabled ? '停用' : '启用'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        disabled={isMutating}
                        onClick={() => openEditDialog(voice)}
                      >
                        <Pencil className="mr-1 h-3 w-3" />编辑
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-rose-500 hover:text-rose-600"
                        disabled={isMutating || isLastEnabled}
                        onClick={() => setPendingDelete(voice)}
                        title={isLastEnabled ? '该语言至少需保留 1 个启用音色，无法删除' : '删除音色'}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </AdminSectionCard>

      {/* 已自动剔除的不适合面试音色说明 */}
      {excludedVoices.length > 0 && (
        <div
          className="rounded-xl border"
          style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur)' }}
        >
          <button
            type="button"
            onClick={() => setShowExcluded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-5 py-3.5 text-left"
          >
            <div className="flex items-center gap-2">
              <Info className="h-4 w-4" style={{ color: 'var(--admin-muted)' }} />
              <span className="text-xs font-semibold" style={{ color: 'var(--admin-ink)' }}>
                已从默认面试池自动剔除的 {excludedVoices.length} 个不适合音色（魅力女友 / 团子 / 鸡汤女 / 直播主持 / 外语口音错配等）
              </span>
            </div>
            {showExcluded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {showExcluded && (
            <div className="border-t px-5 py-3.5" style={{ borderColor: 'var(--admin-line)' }}>
              <div className="grid gap-2 md:grid-cols-2">
                {excludedVoices.map((item) => {
                  const previewLang: VoiceLanguage = item.language === 'en' ? 'en' : 'zh';
                  const key = `excluded:${item.language}:${item.id}`;
                  const isPlaying = playingKey === key;
                  const isLoadingAudio = loadingAudioKey === key;
                  return (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                      style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)' }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium" style={{ color: 'var(--admin-ink)' }}>{item.name}</span>
                          <code className="truncate font-mono text-[10px]" style={{ color: 'var(--admin-muted-2)' }}>
                            {item.id}
                          </code>
                        </div>
                        <p className="mt-0.5 text-[11px]" style={{ color: 'var(--admin-muted)' }}>{item.reason}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 shrink-0 px-2 text-[11px]"
                        onClick={() => void previewVoice(key, item.id, previewLang)}
                      >
                        {isLoadingAudio ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : isPlaying ? (
                          <><Square className="mr-1 h-3 w-3" />停</>
                        ) : (
                          <><Play className="mr-1 h-3 w-3" />对比试听</>
                        )}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 添加 / 编辑豆包音色弹窗 */}
      <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) stopAudio(); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form.mode === 'create' ? '添加豆包面试音色' : '编辑豆包面试音色'}</DialogTitle>
            <DialogDescription>
              填写火山引擎豆包语音（Seed TTS 3.0）音色 ID，可先点击「先试听验证」确认音色清晰自然再保存。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 py-1">
            {dialogError && <AdminBanner tone="error" message={dialogError} onDismiss={() => setDialogError('')} />}
            {dialogPreviewInfo && <AdminBanner tone="success" message={dialogPreviewInfo} />}

            <div className="space-y-1.5">
              <label className="text-xs font-medium">豆包 Voice ID *</label>
              <div className="flex gap-2">
                <Input
                  value={form.id}
                  onChange={(e) => setForm((prev) => ({ ...prev, id: e.target.value }))}
                  disabled={form.mode === 'edit'}
                  placeholder="例如：multi_male_m191_v3_uranus_bigtts"
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0 text-xs"
                  onClick={() => void previewVoice('dialog-preview', form.id, form.language, { inDialog: true })}
                >
                  {loadingAudioKey === 'dialog-preview' ? (
                    <><Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />合成中</>
                  ) : playingKey === 'dialog-preview' ? (
                    <><Square className="mr-1.5 h-3.5 w-3.5" />停止</>
                  ) : (
                    <><Play className="mr-1.5 h-3.5 w-3.5" />先试听验证</>
                  )}
                </Button>
              </div>
              <p className="text-[11px]" style={{ color: 'var(--admin-muted)' }}>
                支持火山引擎豆包 Seed TTS 3.0 音色 ID（如 <code className="font-mono">multi_*_v3_uranus_bigtts</code>、<code className="font-mono">zh_*</code>、<code className="font-mono">en_*</code> 等）。
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">显示名称 *</label>
                <Input
                  value={form.label}
                  onChange={(e) => setForm((prev) => ({ ...prev, label: e.target.value }))}
                  placeholder="例如：沉稳技术男声"
                  className="text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">语言池</label>
                  <Select
                    value={form.language}
                    disabled={form.mode === 'edit'}
                    onValueChange={(v) => setForm((prev) => ({ ...prev, language: v as VoiceLanguage }))}
                  >
                    <SelectTrigger className="text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="zh">中文池</SelectItem>
                      <SelectItem value="en">英文池</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">性别</label>
                  <Select
                    value={form.gender}
                    onValueChange={(v) => setForm((prev) => ({ ...prev, gender: v as VoiceGender }))}
                  >
                    <SelectTrigger className="text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="female">女声</SelectItem>
                      <SelectItem value="male">男声</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">适用面试官风格（至少选 1 项）</label>
              <div className="flex flex-wrap gap-1.5">
                {ALL_STYLES.map((style) => {
                  const active = form.styles.includes(style);
                  return (
                    <button
                      key={style}
                      type="button"
                      onClick={() => toggleFormStyle(style)}
                      className="rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors"
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--admin-lime)',
                              borderColor: 'var(--admin-lime)',
                              color: '#0b110d',
                            }
                          : {
                              backgroundColor: 'var(--admin-sur-2)',
                              borderColor: 'var(--admin-line)',
                              color: 'var(--admin-muted)',
                            }
                      }
                    >
                      {STYLE_LABELS[style]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">音色备注（可选）</label>
              <Input
                value={form.note}
                onChange={(e) => setForm((prev) => ({ ...prev, note: e.target.value }))}
                placeholder="例如：吐字清晰、稳重克制，适合系统设计面"
                className="text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm((prev) => ({
                    ...prev,
                    enabled: e.target.checked,
                    isDefault: e.target.checked ? prev.isDefault : false,
                  }))}
                />
                立即启用（参与 AI Mock 面试分配）
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={form.isDefault}
                  onChange={(e) => setForm((prev) => ({
                    ...prev,
                    isDefault: e.target.checked,
                    enabled: e.target.checked ? true : prev.enabled,
                  }))}
                />
                设为该语言默认兜底音色
              </label>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDialogOpen(false)} disabled={savingForm}>
              取消
            </Button>
            <Button size="sm" className="admin-lime-btn" onClick={() => void submitForm()} disabled={savingForm}>
              {savingForm ? <><Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />保存中…</> : (form.mode === 'create' ? '确认添加' : '保存修改')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认弹窗 */}
      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除该豆包音色？</AlertDialogTitle>
            <AlertDialogDescription>
              将从{pendingDelete?.language === 'zh' ? '中文' : '英文'}面试池移除「{pendingDelete?.label}」（{pendingDelete?.id}）。删除后，新发起的 AI Mock 面试不会再抽选到该音色；如需使用可随时重新添加。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmDelete()} disabled={deleting}>
              {deleting ? '删除中…' : '确认删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 恢复精选默认确认弹窗 */}
      <AlertDialog open={resetConfirmOpen} onOpenChange={setResetConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>恢复为精选职场默认音色池？</AlertDialogTitle>
            <AlertDialogDescription>
              将清除当前后台自定义音色配置，恢复为系统内置的精选职场面试音色（中文 7 个 + 英文 13 个，不含娱乐/播音腔及外语口音错配音色）。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resetting}>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmReset()} disabled={resetting}>
              {resetting ? '恢复中…' : '确认恢复默认'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
