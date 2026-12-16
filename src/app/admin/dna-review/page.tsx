'use client';

import { useCallback, useEffect, useState } from 'react';
import { Building2, CheckCircle2, Dna, Loader2, MessageSquare, RefreshCw, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { useAdminPermissions } from '@/components/admin-shell';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

interface FeedbackItem {
  id: number;
  session_id: number;
  company: string;
  realism_score: number;
  feedback_text: string | null;
  status: string;
  dna_source: string | null;
  dna_version: number | null;
  review_notes: string | null;
  created_at: string;
}

interface ChatMsg {
  role: string;
  content: string;
  round?: number;
}

interface CaseDetail {
  feedback: FeedbackItem;
  session: {
    id: number;
    interview_type: string;
    mode: string;
    total_rounds: number;
    job_description: string;
    messages: ChatMsg[];
  } | null;
  currentDNA: {
    dna: Record<string, unknown>;
    source: string;
    version: number;
  } | null;
}

interface DNAHistoryVersion {
  id: number;
  version: number;
  source: string;
  review_notes: string | null;
  published_at: string;
}

type Tab = 'pending_review' | 'high_quality' | 'reviewed';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'pending_review', label: '待审查 (<6 分)' },
  { id: 'high_quality', label: '高质量 (≥6 分)' },
  { id: 'reviewed', label: '已处理' },
];

export default function AdminDnaReviewPage() {
  const { loading: permissionsLoading, hasPermission } = useAdminPermissions();
  const canRead = hasPermission(ADMIN_PERMISSIONS.dnaRead);
  const canPublish = hasPermission(ADMIN_PERMISSIONS.dnaPublish);
  const canReview = hasPermission(ADMIN_PERMISSIONS.feedbackReview);

  const [tab, setTab] = useState<Tab>('pending_review');
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [dnaText, setDnaText] = useState('');
  const [reviewNotes, setReviewNotes] = useState('');
  const [history, setHistory] = useState<DNAHistoryVersion[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const loadList = useCallback(async (targetTab: Tab) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/dna-feedback?status=${targetTab}`, { cache: 'no-store' });
      const data = await res.json();
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (permissionsLoading || !canRead) return;
    setSelectedId(null);
    setDetail(null);
    setHistory([]);
    void loadList(tab);
  }, [canRead, loadList, permissionsLoading, tab]);

  const openCase = async (id: number) => {
    setSelectedId(id);
    setDetailLoading(true);
    setNotice(null);
    setHistory([]);
    try {
      const res = await fetch(`/api/admin/dna-feedback/${id}`, { cache: 'no-store' });
      const data = (await res.json()) as CaseDetail;
      setDetail(data);
      setDnaText(data.currentDNA ? JSON.stringify(data.currentDNA.dna, null, 2) : '');
      setReviewNotes(data.feedback?.review_notes || '');
      if (data.feedback?.company) {
        const hRes = await fetch(`/api/admin/dna/versions?company=${encodeURIComponent(data.feedback.company)}`, {
          cache: 'no-store',
        });
        const hJson = await hRes.json();
        setHistory(Array.isArray(hJson.data) ? hJson.data : []);
      }
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const publishDNA = async () => {
    if (!detail || !canPublish) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(dnaText);
    } catch {
      setNotice({ tone: 'error', text: 'DNA JSON 格式不合法，请修正语法后再发布。' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch('/api/company-dna', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company: detail.feedback.company, dna: parsed, reviewNotes }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '发布企业基因失败');
      setNotice({ tone: 'success', text: `已发布 ${detail.feedback.company} 基因 v${json.version}，后续面试即时生效` });
      void openCase(detail.feedback.id);
    } catch (reason) {
      setNotice({ tone: 'error', text: reason instanceof Error ? reason.message : '发布失败' });
    } finally {
      setSaving(false);
    }
  };

  const markReviewed = async () => {
    if (!detail || !canReview) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/dna-feedback/${detail.feedback.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'reviewed', reviewNotes }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '标记处理失败');
      setNotice({ tone: 'success', text: '已标记该案例为「已处理」' });
      setDetail(null);
      setSelectedId(null);
      void loadList(tab);
    } catch (reason) {
      setNotice({ tone: 'error', text: reason instanceof Error ? reason.message : '操作失败' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminPageShell
      title="面试基因与反馈审查"
      description="低分真实度案例人工闭环：核对模拟对话 → 修订企业面试基因（v+1）→ 标记已处理"
      permission={ADMIN_PERMISSIONS.dnaRead}
      tabs={<AdminSegmentedTabs items={TABS} value={tab} onChange={setTab} />}
      actions={
        <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void loadList(tab)} disabled={loading}>
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
        </Button>
      }
    >
      <div className="space-y-4">
        {notice && <AdminBanner tone={notice.tone} message={notice.text} onDismiss={() => setNotice(null)} />}

        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left case list */}
          <AdminSectionCard
            className="lg:col-span-4"
            title={`案例列表（${items.length}）`}
            noPadding
          >
            {loading ? (
              <div className="space-y-2 p-4">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="admin-skeleton h-14 w-full" />
                ))}
              </div>
            ) : items.length === 0 ? (
              <AdminEmptyState icon={<Dna className="h-5 w-5" />} title="当前分类暂无反馈案例" />
            ) : (
              <div className="max-h-[68vh] divide-y overflow-y-auto" style={{ borderColor: 'var(--admin-line-soft)' }}>
                {items.map((item) => {
                  const active = selectedId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void openCase(item.id)}
                      className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--admin-sur-2)' : 'transparent',
                        borderLeft: active ? '3px solid var(--admin-lime-deep)' : '3px solid transparent',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-sm font-medium" style={{ color: 'var(--admin-ink)' }}>
                          <Building2 className="h-3.5 w-3.5 shrink-0 opacity-60" />
                          <span className="truncate">{item.company || '未注明公司'}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs" style={{ color: 'var(--admin-muted)' }}>
                          {item.feedback_text || '未填写文字说明'}
                        </p>
                        <p className="mt-1 text-[11px] tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                          {new Date(item.created_at).toLocaleDateString('zh-CN')} · DNA v{item.dna_version ?? 1}
                        </p>
                      </div>
                      <AdminStatusPill
                        label={`${item.realism_score}/10`}
                        tone={item.realism_score < 6 ? 'rose' : 'emerald'}
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </AdminSectionCard>

          {/* Right detail workbench */}
          <div className="space-y-4 lg:col-span-8">
            {detailLoading ? (
              <AdminSectionCard>
                <div className="flex min-h-72 items-center justify-center">
                  <Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--admin-muted)' }} />
                </div>
              </AdminSectionCard>
            ) : !detail ? (
              <AdminSectionCard>
                <AdminEmptyState
                  icon={<MessageSquare className="h-5 w-5" />}
                  title="请从左侧选择一个反馈案例"
                  description="选中后可对照完整面试对话，在线修订并发布新版企业 DNA。"
                />
              </AdminSectionCard>
            ) : (
              <>
                <AdminSectionCard
                  title={`${detail.feedback.company} · 会话 #${detail.feedback.session_id}`}
                  description={detail.feedback.feedback_text || '学员未留下补充文字'}
                  actions={
                    <AdminStatusPill
                      label={`真实度 ${detail.feedback.realism_score}/10`}
                      tone={detail.feedback.realism_score < 6 ? 'rose' : 'emerald'}
                    />
                  }
                >
                  <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                    {(detail.session?.messages || []).map((msg, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl px-3.5 py-2.5 text-xs leading-relaxed"
                        style={{
                          backgroundColor: msg.role === 'assistant' ? 'var(--admin-sur-2)' : 'transparent',
                          border: '1px solid var(--admin-line-soft)',
                        }}
                      >
                        <span className="mr-2 font-semibold" style={{ color: 'var(--admin-muted)' }}>
                          {msg.role === 'assistant' ? '面试官' : '候选人'}
                        </span>
                        <span style={{ color: 'var(--admin-ink)' }}>{msg.content}</span>
                      </div>
                    ))}
                    {(!detail.session?.messages || detail.session.messages.length === 0) && (
                      <p className="py-6 text-center text-xs" style={{ color: 'var(--admin-muted)' }}>无对话记录</p>
                    )}
                  </div>
                </AdminSectionCard>

                <AdminSectionCard
                  title={`企业基因编辑器 · 当前 v${detail.currentDNA?.version ?? 1}`}
                  description={`来源：${detail.currentDNA?.source || '未配置'} · 发布后自动递增版本号`}
                  actions={
                    <div className="flex flex-wrap items-center gap-2">
                      {canPublish && (
                        <Button size="sm" className="admin-lime-btn h-8 text-xs" onClick={() => void publishDNA()} disabled={saving}>
                          {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
                          发布新版基因
                        </Button>
                      )}
                      {canReview && detail.feedback.status !== 'reviewed' && (
                        <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void markReviewed()} disabled={saving}>
                          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />标记已处理
                        </Button>
                      )}
                    </div>
                  }
                >
                  <div className="space-y-3">
                    <Input
                      value={reviewNotes}
                      onChange={(e) => setReviewNotes(e.target.value)}
                      placeholder="填写本次审查结论或修订要点（随版本归档）…"
                      className="h-8 text-xs"
                    />
                    <Textarea
                      rows={12}
                      value={dnaText}
                      onChange={(e) => setDnaText(e.target.value)}
                      className="font-mono text-xs leading-relaxed"
                      placeholder="{ ... }"
                    />
                    {history.length > 0 && (
                      <div className="pt-1">
                        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--admin-muted-2)' }}>
                          历史发布版本
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {history.slice(0, 6).map((h) => (
                            <span
                              key={h.id}
                              className="rounded-lg border px-2.5 py-1 text-[11px] tabular-nums"
                              style={{ borderColor: 'var(--admin-line)', color: 'var(--admin-muted)' }}
                              title={h.review_notes || ''}
                            >
                              v{h.version} · {new Date(h.published_at).toLocaleDateString('zh-CN')}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </AdminSectionCard>
              </>
            )}
          </div>
        </div>
      </div>
    </AdminPageShell>
  );
}
