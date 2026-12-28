'use client';

import { Award, CheckCircle2, UserCheck } from 'lucide-react';
import { AdminEmptyState, AdminStatusPill } from '@/components/admin/ui-primitives';
import { formatEndedReasonPill, scoreTone } from '@/components/admin/ops-interview-badges';
import type { AdminInterviewDetail } from '@/lib/admin-interviews-types';

interface ReportShape {
  verdict?: { pass?: boolean; vote?: string; grade?: string; hireLevel?: string; headline?: string };
  radar?: Array<{ dimension: string; score: number; grade: string; diagnosis: string }>;
  highlights?: {
    mistakes?: Array<{ title: string; scene: string; consequence: string; coach: string }>;
    best?: { title: string; scene: string; effect: string; coach: string };
  };
  committee?: Array<{
    interviewerId?: number;
    name?: string;
    company?: string;
    round?: number;
    grade?: string;
    attitude?: string;
    tags?: string[];
    comment?: string;
    keyMoment?: { question?: string; answer?: string; note?: string };
  }>;
  actionPlan?: { immediate?: string[]; practice?: string[]; reading?: string[] };
}

export function InterviewReportPanel({ detail }: { detail: AdminInterviewDetail }) {
  const report = detail.report as ReportShape | null;
  const endedMeta = formatEndedReasonPill(detail.session.status, detail.session.ended_reason);

  if (!report) {
    return (
      <div className="space-y-4">
        <AdminEmptyState
          icon={<Award className="h-5 w-5" />}
          title="本场尚未生成评估报告"
          description={`当前状态：${endedMeta.label} · 候选人有效作答 ${detail.stats.candidateTurns} 轮${
            detail.session.report_generation_status ? ` · 报告状态：${detail.session.report_generation_status}` : ''
          }。可切换到「完整对话」与「语音与技术链路」排查具体过程。`}
        />
        {detail.feedback ? <FeedbackBlock feedback={detail.feedback} /> : null}
      </div>
    );
  }

  const verdict = report.verdict;
  const radar = Array.isArray(report.radar) ? report.radar : [];
  const mistakes = Array.isArray(report.highlights?.mistakes) ? report.highlights?.mistakes : [];
  const best = report.highlights?.best;
  const committee = Array.isArray(report.committee) ? report.committee : [];
  const plan = report.actionPlan;

  return (
    <div className="space-y-5">
      {verdict ? (
        <div className="ops-inset flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <AdminStatusPill
                label={verdict.hireLevel || (verdict.pass ? '通过' : '未通过')}
                tone={verdict.pass ? 'emerald' : 'rose'}
              />
              {verdict.grade ? (
                <AdminStatusPill label={`评级 ${verdict.grade}`} tone={scoreTone(detail.session.overall_score)} />
              ) : null}
              {verdict.vote ? (
                <span className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
                  委员会票型 {verdict.vote}
                </span>
              ) : null}
            </div>
            {verdict.headline ? (
              <p className="mt-2.5 text-sm font-medium leading-relaxed" style={{ color: 'var(--ops-ink)' }}>
                {verdict.headline}
              </p>
            ) : null}
          </div>
          {detail.session.overall_score !== null ? (
            <div className="text-right">
              <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>综合总分</div>
              <div className="font-display text-3xl font-bold tabular-nums" style={{ color: 'var(--ops-ink)' }}>
                {detail.session.overall_score}
                <span className="ml-0.5 text-sm font-normal" style={{ color: 'var(--ops-muted)' }}>/100</span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {detail.feedback ? <FeedbackBlock feedback={detail.feedback} /> : null}

      {radar.length > 0 ? (
        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ops-muted)' }}>
            六维能力诊断
          </h4>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {radar.map((item, idx) => (
              <div key={idx} className="ops-panel p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold" style={{ color: 'var(--ops-ink)' }}>
                    {item.dimension}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-display text-sm font-bold tabular-nums">{item.score}</span>
                    <AdminStatusPill label={item.grade} tone={scoreTone(item.score)} />
                  </div>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.max(4, Math.min(100, item.score))}%`,
                      backgroundColor:
                        item.score >= 85 ? '#10b981' : item.score >= 70 ? 'var(--ops-ink)' : '#ef4444',
                    }}
                  />
                </div>
                <p className="mt-2.5 text-xs leading-relaxed" style={{ color: 'var(--ops-muted)' }}>
                  {item.diagnosis}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {mistakes.length > 0 || best ? (
        <div className="space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ops-muted)' }}>
            核心失分点与高光复盘
          </h4>
          {mistakes.map((m, idx) => (
            <div
              key={idx}
              className="rounded-xl border p-4 text-xs leading-relaxed"
              style={{ borderColor: 'rgba(220,38,38,0.24)', backgroundColor: 'var(--ops-danger-soft)' }}
            >
              <div className="font-semibold text-rose-700 dark:text-rose-300">失分点 {idx + 1}：{m.title}</div>
              <div className="mt-2 space-y-1.5" style={{ color: 'var(--ops-ink)' }}>
                <div><span className="font-semibold">现场表现：</span>{m.scene}</div>
                <div><span className="font-semibold">直接影响：</span>{m.consequence}</div>
                <div><span className="font-semibold">改进方向：</span>{m.coach}</div>
              </div>
            </div>
          ))}
          {best ? (
            <div
              className="rounded-xl border p-4 text-xs leading-relaxed"
              style={{ borderColor: 'rgba(5,150,105,0.24)', backgroundColor: 'var(--ops-ok-soft)' }}
            >
              <div className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />高光表现：{best.title}
              </div>
              <div className="mt-2 space-y-1.5" style={{ color: 'var(--ops-ink)' }}>
                <div><span className="font-semibold">现场片段：</span>{best.scene}</div>
                <div><span className="font-semibold">正面效果：</span>{best.effect}</div>
                <div><span className="font-semibold">进阶建议：</span>{best.coach}</div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {committee.length > 0 ? (
        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ops-muted)' }}>
            面试官逐轮评语
          </h4>
          <div className="space-y-2.5">
            {committee.map((c, idx) => (
              <div key={idx} className="ops-panel space-y-2 p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold" style={{ color: 'var(--ops-ink)' }}>
                    <UserCheck className="h-3.5 w-3.5 opacity-70" />
                    <span>{c.name || `面试官 #${c.interviewerId || idx + 1}`}</span>
                    {c.round ? <span className="font-mono opacity-60">R{c.round}</span> : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {c.attitude ? <AdminStatusPill label={c.attitude} tone="slate" /> : null}
                    {c.grade ? <AdminStatusPill label={c.grade} tone="lime" /> : null}
                  </div>
                </div>
                {c.comment ? <p className="leading-relaxed" style={{ color: 'var(--ops-ink-2)' }}>{c.comment}</p> : null}
                {c.keyMoment?.note ? (
                  <div className="ops-inset p-2.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
                    <span className="font-semibold" style={{ color: 'var(--ops-ink)' }}>关键追问点评：</span>
                    {c.keyMoment.note}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {plan ? (
        <div className="ops-panel space-y-3 p-4 text-xs">
          <div className="font-semibold" style={{ color: 'var(--ops-ink)' }}>系统生成的针对性行动计划</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <PlanColumn title="立即改进" items={plan.immediate} />
            <PlanColumn title="专项练习" items={plan.practice} />
            <PlanColumn title="复盘材料" items={plan.reading} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PlanColumn({ title, items }: { title: string; items?: string[] }) {
  if (!items?.length) return null;
  return (
    <div className="ops-inset space-y-1.5 p-3">
      <div className="font-semibold" style={{ color: 'var(--ops-ink)' }}>{title}</div>
      <ul className="list-disc space-y-1 pl-4 leading-relaxed" style={{ color: 'var(--ops-muted)' }}>
        {items.map((text, idx) => <li key={idx}>{text}</li>)}
      </ul>
    </div>
  );
}

function FeedbackBlock({ feedback }: { feedback: NonNullable<AdminInterviewDetail['feedback']> }) {
  return (
    <div className="ops-inset flex flex-wrap items-start justify-between gap-3 p-4 text-xs">
      <div className="space-y-1">
        <div className="flex items-center gap-2 font-semibold" style={{ color: 'var(--ops-ink)' }}>
          <span>学员真实度反馈</span>
          <AdminStatusPill label={`${feedback.realism_score} / 10`} tone={feedback.realism_score < 6 ? 'rose' : 'emerald'} />
          <AdminStatusPill label={feedback.status} tone="slate" />
        </div>
        <p style={{ color: 'var(--ops-ink-2)' }}>{feedback.feedback_text || '学员未填写文字评价'}</p>
        {feedback.review_notes ? <p style={{ color: 'var(--ops-muted)' }}>运营备注：{feedback.review_notes}</p> : null}
      </div>
    </div>
  );
}
