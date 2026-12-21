'use client';

import { useEffect, useMemo, useState } from 'react';
import { Building2, CheckCircle2, Dna, Loader2, RefreshCw, Save } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminSegmentedTabs,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';
import { useAdminPermissions, useOpsRouter } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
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

type QueueTab = 'pending_review' | 'high_quality' | 'reviewed';

const TABS: Array<{ id: QueueTab; label: string }> = [
  { id: 'pending_review', label: '待审查 (<6分)' },
  { id: 'high_quality', label: '高分案例 (≥6分)' },
  { id: 'reviewed', label: '已归档' },
];

export function OpsDnaView() {
  const { hasPermission } = useAdminPermissions();
  const { route } = useOpsRouter();
  const canPublish = hasPermission(ADMIN_PERMISSIONS.dnaPublish);
  const canReview = hasPermission(ADMIN_PERMISSIONS.feedbackReview);

  const [tab, setTab] = useState<QueueTab>('pending_review');

  useEffect(() => {
    if (route.sub === 'pending_review' || route.sub === 'high_quality' || route.sub === 'reviewed') {
      setTab(route.sub);
    }
  }, [route.sub]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [dnaText, setDnaText] = useState('');
  const [reviewNotes, setReviewNotes] = useState('');
  const [history, setHistory] = useState<DNAHistoryVersion[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const listQ = useAdminQuery<{ items?: FeedbackItem[] }>(
    `/api/admin/dna-feedback?status=${tab}`,
  );
  const items = listQ.data?.items || [];

  const jsonValid = useMemo(() => {
    if (!dnaText.trim()) return false;
    try {
      JSON.parse(dnaText);
      return true;
    } catch {
      return false;
    }
  }, [dnaText]);

  const openCase = async (id: number) => {
    setSelectedId(id);
    setDetailLoading(true);
    setNotice(null);
    setHistory([]);
    try {
      const res = await fetch(`/api/admin/dna-feedback/${id}`, { credentials: 'same-origin' });
      const data = (await res.json()) as CaseDetail;
      setDetail(data);
      setDnaText(data.currentDNA ? JSON.stringify(data.currentDNA.dna, null, 2) : '{\n  \n}');
      setReviewNotes(data.feedback?.review_notes || '');
      if (data.feedback?.company) {
        const hRes = await fetch(
          `/api/admin/dna/versions?company=${encodeURIComponent(data.feedback.company)}`,
          { credentials: 'same-origin' },
        );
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
      setNotice({ tone: 'error', text: 'JSON 语法有误，请修正后再发布' });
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
      setNotice({ tone: 'success', text: `已发布 ${detail.feedback.company} DNA v${json.version}，即时生效` });
      await openCase(detail.feedback.id);
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : '发布失败' });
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
      if (!res.ok) throw new Error(json.error || '标记失败');
      setNotice({ tone: 'success', text: '该反馈已归档为「已处理」' });
      setDetail(null);
      setSelectedId(null);
      invalidateAdminCache('/api/admin/dna-feedback');
      await listQ.reload(true);
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : '操作失败' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminPageShell
      title="面试基因工作台"
      permission={[ADMIN_PERMISSIONS.dnaRead, ADMIN_PERMISSIONS.feedbackRead]}
      refreshing={listQ.refreshing}
      tabs={
        <AdminSegmentedTabs
          items={TABS}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setSelectedId(null);
            setDetail(null);
          }}
        />
      }
      actions={
        <button type="button" onClick={() => void listQ.reload(true)} className="ops-btn">
          <RefreshCw className={`h-3.5 w-3.5 ${listQ.refreshing ? 'animate-spin' : ''}`} />刷新队列
        </button>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {notice ? (
          <AdminBanner tone={notice.tone} message={notice.text} onDismiss={() => setNotice(null)} />
        ) : null}

        <div className="grid gap-5 lg:grid-cols-12">
          {/* 左栏：反馈队列 */}
          <div className="ops-panel overflow-hidden lg:col-span-3">
            <div className="border-b px-5 py-3.5 text-sm font-semibold" style={{ borderColor: 'var(--ops-border)' }}>
              反馈队列（{items.length}）
            </div>
            {listQ.initialLoading ? (
              <div className="space-y-2 p-3">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="ops-skeleton h-12 w-full" />
                ))}
              </div>
            ) : items.length === 0 ? (
              <AdminEmptyState icon={<Dna className="h-5 w-5" />} title="当前队列无反馈案例" />
            ) : (
              <div className="max-h-[74vh] divide-y overflow-y-auto" style={{ borderColor: 'var(--ops-border)' }}>
                {items.map((item) => {
                  const active = selectedId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void openCase(item.id)}
                      className="flex w-full items-start justify-between gap-2.5 px-4 py-3.5 text-left"
                      style={{
                        backgroundColor: active ? 'var(--ops-lime-soft)' : 'transparent',
                        borderLeft: active ? '3px solid var(--ops-ink)' : '3px solid transparent',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <Building2 className="h-3.5 w-3.5 shrink-0 opacity-60" />
                          <span className="truncate">{item.company || '未注明公司'}</span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                          {item.feedback_text || '未填文字意见'}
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
          </div>

          {/* 中栏：面试对话回放 */}
          <div className="ops-panel flex flex-col overflow-hidden lg:col-span-4">
            <div className="border-b px-5 py-3.5 text-sm font-semibold" style={{ borderColor: 'var(--ops-border)' }}>
              模拟面试对话回放
            </div>
            {detailLoading ? (
              <div className="flex flex-1 items-center justify-center py-20">
                <Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--ops-muted)' }} />
              </div>
            ) : !detail ? (
              <AdminEmptyState title="在左侧选择一条反馈查看现场对话" />
            ) : (
              <div className="max-h-[74vh] space-y-2 overflow-y-auto p-3 text-xs">
                <div className="ops-inset p-2.5">
                  <div className="font-semibold">{detail.feedback.company} · 真实度 {detail.feedback.realism_score}/10</div>
                  <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                    学员评价：{detail.feedback.feedback_text || '无'}
                  </div>
                </div>
                {(detail.session?.messages || []).map((m, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border p-2.5"
                    style={{
                      borderColor: 'var(--ops-border)',
                      backgroundColor: m.role === 'interviewer' ? 'var(--ops-subtle)' : 'var(--ops-panel)',
                    }}
                  >
                    <div className="mb-1 text-[10.5px] font-semibold" style={{ color: 'var(--ops-muted)' }}>
                      {m.role === 'interviewer' ? '面试官' : '候选人'} {m.round ? `· R${m.round}` : ''}
                    </div>
                    <div className="leading-relaxed whitespace-pre-wrap">{m.content}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 右栏：DNA JSON 实时编辑器与发布 */}
          <div className="ops-panel flex flex-col overflow-hidden lg:col-span-5">
            <div
              className="flex items-center justify-between border-b px-5 py-3.5 text-sm"
              style={{ borderColor: 'var(--ops-border)' }}
            >
              <span className="font-semibold">
                企业 DNA 配置 {detail?.currentDNA ? `(当前 v${detail.currentDNA.version} · ${detail.currentDNA.source})` : ''}
              </span>
              {detail ? (
                <AdminStatusPill
                  label={jsonValid ? 'JSON 合法' : 'JSON 语法错误'}
                  tone={jsonValid ? 'emerald' : 'rose'}
                />
              ) : null}
            </div>
            {!detail ? (
              <AdminEmptyState title="选择案例后可在此直接编辑并发布新版企业面试基因" />
            ) : (
              <div className="space-y-2.5 p-3 text-xs">
                <textarea
                  rows={14}
                  value={dnaText}
                  onChange={(e) => setDnaText(e.target.value)}
                  disabled={!canPublish}
                  className="ops-textarea w-full font-mono text-[11.5px]"
                />
                <input
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="审查与版本修订说明（写入版本审计记录）…"
                  className="ops-input w-full"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                    历史版本：{history.length > 0 ? history.slice(0, 4).map((h) => `v${h.version}`).join(', ') : '暂无'}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {canReview && detail.feedback.status !== 'reviewed' ? (
                      <button type="button" disabled={saving} onClick={() => void markReviewed()} className="ops-btn">
                        <CheckCircle2 className="h-3.5 w-3.5" />仅标记已处理
                      </button>
                    ) : null}
                    {canPublish ? (
                      <button
                        type="button"
                        disabled={saving || !jsonValid}
                        onClick={() => void publishDNA()}
                        className="ops-btn ops-btn-primary"
                      >
                        <Save className="h-3.5 w-3.5" />{saving ? '发布中…' : '发布 DNA (v+1)'}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </AdminPageShell>
  );
}
