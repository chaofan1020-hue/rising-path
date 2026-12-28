'use client';

import { ExternalLink, FileText, Wrench } from 'lucide-react';
import { AdminEmptyState, AdminStatusPill } from '@/components/admin/ui-primitives';
import { formatAiFeature } from '@/components/admin/format';
import type { AdminInterviewDetail } from '@/lib/admin-interviews-types';

const shortDateTime = (v: string | null | undefined) =>
  v
    ? new Date(v).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '—';

export function InterviewTelemetryTab({ detail }: { detail: AdminInterviewDetail }) {
  const s = detail.session;
  return (
    <div className="space-y-4">
      <div className="ops-inset grid grid-cols-2 gap-3 p-4 text-xs sm:grid-cols-4">
        <div>
          <div style={{ color: 'var(--ops-muted)' }}>语音路由</div>
          <div className="mt-1 font-mono font-semibold">{s.voice_route || '默认'}</div>
        </div>
        <div>
          <div style={{ color: 'var(--ops-muted)' }}>DNA 来源 / 版本</div>
          <div className="mt-1 font-mono font-semibold">
            {s.dna_source || '—'}{s.dna_version ? ` v${s.dna_version}` : ''}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--ops-muted)' }}>平均思考反应</div>
          <div className="mt-1 font-semibold tabular-nums">
            {detail.stats.avgResponseSec !== null ? `${detail.stats.avgResponseSec} 秒` : '—'}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--ops-muted)' }}>扣费 / Tokens</div>
          <div className="mt-1 font-semibold tabular-nums">
            {s.billed_credits !== null ? `${s.billed_credits} 积分` : '未扣费'} · {detail.stats.totalTokens.toLocaleString('zh-CN')} tok
          </div>
        </div>
      </div>

      <div className="ops-panel overflow-hidden">
        <div className="border-b px-4 py-3 text-xs font-semibold" style={{ borderColor: 'var(--ops-border)' }}>
          关联 AI / 语音调用事件（{detail.usageEvents.length} 条）
        </div>
        {detail.usageEvents.length === 0 ? (
          <AdminEmptyState icon={<Wrench className="h-5 w-5" />} title="暂无关联的语音或模型调用记录" />
        ) : (
          <div className="overflow-x-auto">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>环节</th>
                  <th>模型 / 供应商</th>
                  <th>状态 / 错误码</th>
                  <th className="text-right">音频 / Tokens</th>
                  <th className="text-right">耗时</th>
                </tr>
              </thead>
              <tbody>
                {detail.usageEvents.map((ev) => {
                  const audio = Number(ev.input_audio_seconds || 0) + Number(ev.output_audio_seconds || 0);
                  return (
                    <tr key={ev.id}>
                      <td className="font-mono text-[11px] whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                        {shortDateTime(ev.created_at)}
                      </td>
                      <td className="text-xs font-medium whitespace-nowrap">{formatAiFeature(ev.feature)}</td>
                      <td className="font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                        {[ev.provider, ev.model].filter(Boolean).join(' / ') || '—'}
                      </td>
                      <td className="whitespace-nowrap">
                        <AdminStatusPill
                          label={ev.status === 'error' ? (ev.error_code || 'error') : 'success'}
                          tone={ev.status === 'error' ? 'rose' : 'emerald'}
                        />
                      </td>
                      <td className="text-right font-mono text-[11px] whitespace-nowrap">
                        {audio > 0 ? `${audio.toFixed(1)}s 音频` : ev.total_tokens ? `${ev.total_tokens} tok` : '—'}
                      </td>
                      <td className="text-right font-mono text-[11px] whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                        {ev.duration_ms ? `${ev.duration_ms} ms` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {detail.questions.length > 0 ? (
        <div className="ops-panel overflow-hidden">
          <div className="border-b px-4 py-3 text-xs font-semibold" style={{ borderColor: 'var(--ops-border)' }}>
            结构化出题记录（{detail.questions.length} 题）
          </div>
          <div className="divide-y" style={{ borderColor: 'var(--ops-border)' }}>
            {detail.questions.map((q) => (
              <div key={q.id} className="space-y-1 px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <AdminStatusPill label={q.dimension} tone="lime" />
                  <span className="font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                    {q.intent_key}{q.scenario_key ? ` · ${q.scenario_key}` : ''}
                  </span>
                </div>
                <p className="leading-relaxed" style={{ color: 'var(--ops-ink)' }}>{q.question_text}</p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function InterviewContextTab({ detail }: { detail: AdminInterviewDetail }) {
  return (
    <div className="space-y-4 text-xs">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="ops-panel space-y-2 p-4">
          <div className="font-semibold" style={{ color: 'var(--ops-ink)' }}>关联简历与分层画像</div>
          {detail.resume ? (
            <>
              <div className="flex items-center gap-2">
                <FileText className="h-3.5 w-3.5 opacity-60" />
                <span className="font-medium">{detail.resume.file_name}</span>
                <AdminStatusPill
                  label={detail.resume.segmentation_confirmed ? '分层已确认' : '待确认'}
                  tone={detail.resume.segmentation_confirmed ? 'emerald' : 'amber'}
                />
              </div>
              {detail.resume.segmentation ? (
                <pre
                  className="ops-inset max-h-44 overflow-auto p-3 font-mono text-[11px] leading-relaxed"
                  style={{ color: 'var(--ops-ink-2)' }}
                >
                  {JSON.stringify(detail.resume.segmentation, null, 2)}
                </pre>
              ) : null}
            </>
          ) : (
            <div style={{ color: 'var(--ops-muted)' }}>未关联特定简历快照</div>
          )}
        </div>

        <div className="ops-panel space-y-2 p-4">
          <div className="font-semibold" style={{ color: 'var(--ops-ink)' }}>
            本场面试官阵容（{detail.interviewers.length}）
          </div>
          {detail.interviewers.length === 0 ? (
            <div style={{ color: 'var(--ops-muted)' }}>未记录面试官人设</div>
          ) : (
            <div className="space-y-2">
              {detail.interviewers.map((iv) => (
                <div key={iv.id} className="ops-inset space-y-1 p-3">
                  <div className="font-semibold" style={{ color: 'var(--ops-ink)' }}>
                    {iv.name} · {iv.company}
                    <span className="ml-1.5 font-normal" style={{ color: 'var(--ops-muted)' }}>
                      ({iv.region} / {iv.industry})
                    </span>
                  </div>
                  <p className="leading-relaxed" style={{ color: 'var(--ops-muted)' }}>{iv.personality}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="ops-panel space-y-2 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold" style={{ color: 'var(--ops-ink)' }}>目标岗位描述（JD）</span>
          {detail.session.job_id ? (
            <a
              href={`/app#job=${detail.session.job_id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] underline opacity-75 hover:opacity-100"
            >
              查看岗位 #{detail.session.job_id} <ExternalLink className="h-3 w-3" />
            </a>
          ) : null}
        </div>
        <div
          className="ops-inset max-h-64 overflow-y-auto p-3.5 leading-relaxed whitespace-pre-wrap"
          style={{ color: 'var(--ops-ink-2)' }}
        >
          {detail.session.job_description || '无 JD 文本'}
        </div>
      </div>

      {detail.dnaSnapshot ? (
        <details className="ops-panel p-4">
          <summary className="cursor-pointer font-semibold" style={{ color: 'var(--ops-ink)' }}>
            查看本场生效的企业 DNA 快照（{detail.session.dna_source || 'unknown'}
            {detail.session.dna_version ? ` v${detail.session.dna_version}` : ''}）
          </summary>
          <pre
            className="ops-inset mt-3 max-h-72 overflow-auto p-3 font-mono text-[11px]"
            style={{ color: 'var(--ops-ink-2)' }}
          >
            {JSON.stringify(detail.dnaSnapshot, null, 2)}
          </pre>
        </details>
      ) : null}

      {detail.contextDigest ? (
        <details className="ops-panel p-4">
          <summary className="cursor-pointer font-semibold" style={{ color: 'var(--ops-ink)' }}>
            查看面试上下文记忆摘要（context_digest）
          </summary>
          <pre
            className="ops-inset mt-3 max-h-60 overflow-auto p-3 font-mono text-[11px]"
            style={{ color: 'var(--ops-ink-2)' }}
          >
            {JSON.stringify(detail.contextDigest, null, 2)}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
