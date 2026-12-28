import { isSkippedCandidateMessage } from '@/lib/interview-round-flow';
import type {
  AdminInterviewDetail,
  AdminInterviewTranscriptItem,
  RawMessageLike,
  RawTurnLike,
} from '@/lib/admin-interviews-types';
import { ENDED_REASON_LABELS } from '@/lib/admin-interviews-core';

export function mergeInterviewTranscript(input: {
  messages: unknown;
  turns: RawTurnLike[];
  report: unknown;
  interviewerNameMap: Map<number, string>;
}): { transcript: AdminInterviewTranscriptItem[]; avgResponseSec: number | null } {
  const rawMsgs = Array.isArray(input.messages) ? (input.messages as RawMessageLike[]) : [];
  const turnByIndex = new Map<number, RawTurnLike>();
  for (const t of input.turns) turnByIndex.set(t.turn_index, t);

  const annotationMap = new Map<number, Array<{ label: string; note: string }>>();
  if (input.report && typeof input.report === 'object' && !Array.isArray(input.report)) {
    const rawAnn = (input.report as Record<string, unknown>).annotations;
    if (Array.isArray(rawAnn)) {
      for (const a of rawAnn) {
        if (!a || typeof a !== 'object') continue;
        const rec = a as Record<string, unknown>;
        const idx = typeof rec.msgIndex === 'number' ? rec.msgIndex : Number(rec.msgIndex);
        const label = typeof rec.label === 'string' ? rec.label.trim() : '';
        const note = typeof rec.note === 'string' ? rec.note.trim() : '';
        if (Number.isInteger(idx) && idx >= 0 && (label || note)) {
          const list = annotationMap.get(idx) || [];
          list.push({ label: label || '批注', note });
          annotationMap.set(idx, list);
        }
      }
    }
  }

  const totalLen = Math.max(rawMsgs.length, input.turns.length);
  const items: AdminInterviewTranscriptItem[] = [];
  const latencies: number[] = [];
  let prevInterviewerTs: number | null = null;

  for (let i = 0; i < totalLen; i++) {
    const msg = rawMsgs[i];
    const turn = turnByIndex.get(i);
    if (!msg && !turn) continue;
    const rawRole = msg?.role || turn?.role;
    const role: 'interviewer' | 'candidate' = rawRole === 'candidate' ? 'candidate' : 'interviewer';
    const content = (typeof msg?.content === 'string' ? msg.content : turn?.content || '').trim();
    if (!content) continue;

    const round =
      (typeof msg?.round === 'number' && msg.round > 0 ? msg.round : null)
      || (typeof turn?.round === 'number' && turn.round > 0 ? turn.round : 1);
    const interviewerId =
      (typeof msg?.interviewerId === 'number' ? msg.interviewerId : null)
      ?? (typeof turn?.interviewer_id === 'number' ? turn.interviewer_id : null);
    const createdAt =
      turn?.created_at
      || (typeof msg?.ts === 'number' && Number.isFinite(msg.ts) ? new Date(msg.ts).toISOString() : null);
    const tsMs = createdAt ? Date.parse(createdAt) : NaN;
    const skipped = role === 'candidate' && isSkippedCandidateMessage(content);

    let responseLatencySec: number | null = null;
    if (role === 'interviewer') {
      prevInterviewerTs = Number.isFinite(tsMs) ? tsMs : null;
    } else if (!skipped && prevInterviewerTs !== null && Number.isFinite(tsMs) && tsMs > prevInterviewerTs) {
      const dt = (tsMs - prevInterviewerTs) / 1000;
      if (dt > 0 && dt < 3600) {
        responseLatencySec = Math.round(dt * 10) / 10;
        latencies.push(responseLatencySec);
      }
    }

    items.push({
      index: i,
      role,
      content,
      round,
      interviewerId,
      interviewerName: interviewerId ? (input.interviewerNameMap.get(interviewerId) || `面试官 #${interviewerId}`) : null,
      inputSource: turn?.input_source || null,
      dimension: turn?.dimension || null,
      intentKey: turn?.intent_key || null,
      scenarioKey: turn?.scenario_key || null,
      createdAt,
      responseLatencySec,
      skipped,
      charCount: content.length,
      annotations: annotationMap.get(i) || [],
    });
  }

  return {
    transcript: items,
    avgResponseSec:
      latencies.length > 0 ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 10) / 10 : null,
  };
}

export function formatInterviewReplayMarkdown(detail: AdminInterviewDetail): string {
  const s = detail.session;
  const lines: string[] = [
    `# 模拟面试复盘记录 #${s.id}`,
    '',
    `- **学员**：${detail.student.displayName} (${detail.student.publicCode})${detail.student.emailHandle ? ` · ${detail.student.emailHandle}` : ''}`,
    `- **目标公司 / 岗位**：${s.target_company || '通用岗位'}${s.job_title ? ` — ${s.job_title}` : ''}`,
    `- **模式 / 语言**：${s.mode} (${s.current_round}/${s.total_rounds} 轮) · ${s.language.toUpperCase()} · ${s.interview_type}`,
    `- **状态 / 结束原因**：${s.status}${s.ended_reason ? ` (${ENDED_REASON_LABELS[s.ended_reason] || s.ended_reason})` : ''}`,
    `- **评分**：${s.overall_score !== null ? `${s.overall_score} (${s.report_grade || '-'})` : '未生成报告'}`,
    `- **作答统计**：候选人有效作答 ${detail.stats.candidateTurns} 轮（跳过 ${detail.stats.skippedTurns} 轮），时长 ${detail.stats.durationSec}s，技术报错 ${detail.stats.errorCount} 次`,
    `- **时间**：${s.created_at}`,
    '',
  ];

  if (detail.report) {
    const verdict = detail.report.verdict as Record<string, unknown> | undefined;
    const radar = Array.isArray(detail.report.radar) ? (detail.report.radar as Array<Record<string, unknown>>) : [];
    if (verdict) {
      lines.push('## 评估结论', '', `- **判定**：${String(verdict.hireLevel || '')} (${String(verdict.grade || '')}) · ${String(verdict.headline || '')}`, '');
    }
    if (radar.length > 0) {
      lines.push('## 六维评分', '');
      for (const r of radar) {
        lines.push(`- **${String(r.dimension || '')}**：${String(r.score ?? '')} (${String(r.grade || '')}) — ${String(r.diagnosis || '')}`);
      }
      lines.push('');
    }
  }

  lines.push('## 完整对话记录', '');
  for (const item of detail.transcript) {
    const who = item.role === 'interviewer'
      ? `面试官${item.interviewerName ? ` (${item.interviewerName})` : ''}`
      : `学员${item.inputSource ? ` [${item.inputSource}]` : ''}${item.skipped ? ' [跳过]' : ''}`;
    lines.push(`### #${item.index + 1} · R${item.round} · ${who}`, '', item.content, '');
    for (const ann of item.annotations) {
      lines.push(`> **AI 批注（${ann.label}）**：${ann.note}`, '');
    }
  }

  return lines.join('\n');
}
