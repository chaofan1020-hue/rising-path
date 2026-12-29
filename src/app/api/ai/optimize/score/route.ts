import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { createTextProviderClient } from '@/lib/ai/text-provider';
import { consumeTrackedTextStream } from '@/lib/ai-usage';
import { creditResponse, withCreditCharge } from '@/lib/credits';
import { pickLocale, resolveRequestLocale, type AppLocale } from '@/lib/request-locale';
import {
  OPTIMIZATION_SCORE_RESPONSE_SCHEMA,
  parseOptimizationScoreComparison,
} from '@/lib/optimization-score-contract';
import { jobReadTable } from '@/lib/job-read-source';
import { buildResumeCorpus } from '@/lib/ats-engine/corpus';
import { analyzeImpact } from '@/lib/ats-engine/impact';
import { matchKeywords } from '@/lib/ats-engine/keywords';
import { scoreResume } from '@/lib/ats-engine/score';
import { diagnoseGenerated } from '@/lib/ats-engine/diagnose';
import { comparisonFromScores, isAtsSnapshot, type AtsSnapshot } from '@/lib/ats-engine/snapshot';
import type { OptimizedResumeLike } from '@/lib/ats-engine/render';
import {
  isMissingColumnError, OPTIMIZATION_ENGINE_SELECT, OPTIMIZATION_LEGACY_SELECT,
} from '@/lib/ats-optimization-store';

// Same-scale comparison of before/after.
//
// Preferred path: the optimisation record carries an engine snapshot (migration 0193) — the exact
// keyword list, the file's format report and the career stage. Re-scoring is then pure computation:
// instant, free, and directly comparable to the diagnosis the user already saw.
//
// Fallback: pre-0193 records have no snapshot, so the original LLM comparison is used (and charged)
// exactly as before. `engine.mode` tells the client which one it got.

function positiveInteger(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

async function loadOptimization(client: SupabaseClient, optimizationId: number, userId: string) {
  const query = (select: string) => client
    .from('resume_optimizations')
    .select(select)
    .eq('id', optimizationId)
    .eq('user_id', userId)
    .single();
  let result = await query(OPTIMIZATION_ENGINE_SELECT);
  if (result.error && isMissingColumnError(result.error)) {
    result = await query(OPTIMIZATION_LEGACY_SELECT);
  }
  return {
    data: (result.data || null) as unknown as Record<string, unknown> | null,
    error: result.error ? { message: result.error.message, code: result.error.code } : null,
  };
}

function engineComparison(
  originalContent: string,
  originalData: OptimizedResumeLike | null,
  optimizedContent: OptimizedResumeLike,
  snapshot: AtsSnapshot,
  locale: AppLocale,
) {
  const target = snapshot.target;
  const stage = { careerStage: snapshot.careerStage || null };
  // Symmetric scoring: when `originalData` carries structured entries, evaluate `before` and
  // `after` on the same structured basis so legacy raw-text-only snippets cannot make an
  // untouched or improved rewrite score lower than `before`. Fall back to `parsedContent` (and
  // `snapshot.before`) only when `originalData` is absent or lacks entries.
  const structuredBeforeCorpus = originalData
    ? buildResumeCorpus({ structuredData: originalData })
    : null;
  const hasStructuredOriginal = Boolean(structuredBeforeCorpus && structuredBeforeCorpus.entries.length > 0);
  const beforeCorpus = hasStructuredOriginal && structuredBeforeCorpus
    ? structuredBeforeCorpus
    : buildResumeCorpus({
      parsedContent: originalContent,
      structuredData: originalData,
    });
  const beforeImpact = analyzeImpact(beforeCorpus.entries, locale);
  const computedBefore = scoreResume({
    corpus: beforeCorpus,
    keywords: matchKeywords(beforeCorpus, snapshot.jdKeywords),
    format: snapshot.format,
    impact: beforeImpact,
    jdKeywords: snapshot.jdKeywords,
    targetPosition: target.position,
    targetRegion: target.region,
    jdText: target.jdContent,
    segmentation: stage,
    locale,
  });
  // Legacy rows without `original_data` whose single-line `original_content` lost section
  // headings fall back to `snapshot.before` (which was scored with `resume.profile` intact).
  const snapshotHasEntries = snapshot.before.dimensions.some(
    (item) => (item.key === 'experience' || item.key === 'evidence') && item.applied,
  );
  const beforeScore = !beforeCorpus.entries.length && snapshotHasEntries
    ? snapshot.before
    : computedBefore;
  const baselineBulletCount = beforeImpact.bulletCount > 0
    ? beforeImpact.bulletCount
    : snapshot.beforeBulletCount;
  const after = diagnoseGenerated({
    resumeData: optimizedContent,
    target: { jobId: null, ...target },
    keywords: snapshot.jdKeywords,
    segmentation: stage,
    format: snapshot.format,
    baselineBulletCount: baselineBulletCount && baselineBulletCount > 0 ? baselineBulletCount : undefined,
    locale,
  });
  return comparisonFromScores(beforeScore, after.score, snapshot.careerStage, locale);
}

function asSnapshot(value: unknown): AtsSnapshot | null {
  return isAtsSnapshot(value) ? value : null;
}

export async function POST(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);
    const rateLimit = await consumeAuthRateLimit(`ai-score:user:${auth.user.id}`, 20, 600, 600);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many score comparison requests. Please try again later.',
            'zh-TW': '評分請求過於頻繁，請稍後再試',
            'zh-CN': '评分请求过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 30)) } },
      );
    }

    const body = await request.json();
    locale = resolveRequestLocale(request, body?.locale);
    const optimizationId = positiveInteger(body?.optimizationId);
    if (optimizationId === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid optimization ID',
            'zh-TW': '優化版本 ID 無效',
            'zh-CN': '优化版本 ID 无效',
          }),
        },
        { status: 400 },
      );
    }

    const { data: optimization, error: optimizationError } = await loadOptimization(
      auth.client,
      optimizationId,
      auth.user.id,
    );
    if (optimizationError || !optimization) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Optimization version not found or access denied',
            'zh-TW': '優化版本不存在或無權存取',
            'zh-CN': '优化版本不存在或无权访问',
          }),
        },
        { status: 404 },
      );
    }

    const snapshot = asSnapshot((optimization as Record<string, unknown>).diagnosis);
    const originalContent = String((optimization as Record<string, unknown>).original_content || '');
    const rawOriginalData = (optimization as Record<string, unknown>).original_data;
    const originalData = rawOriginalData && typeof rawOriginalData === 'object' && !Array.isArray(rawOriginalData)
      ? rawOriginalData as OptimizedResumeLike
      : null;
    const optimizedContent = ((optimization as Record<string, unknown>).reviewed_content
      || (optimization as Record<string, unknown>).optimized_content || {}) as OptimizedResumeLike;

    if (snapshot && snapshot.jdKeywords.length) {
      const comparison = engineComparison(originalContent, originalData, optimizedContent, snapshot, locale);
      const { error: updateError } = await auth.client
        .from('resume_optimizations')
        .update({
          score_comparison: comparison,
          original_score: comparison.original.match_score,
          optimized_score: comparison.optimized.match_score,
          updated_at: new Date().toISOString(),
        })
        .eq('id', optimizationId)
        .eq('user_id', auth.user.id);
      if (updateError) throw new Error(`保存评分对比失败: ${updateError.message}`);

      return NextResponse.json({
        optimization_id: optimizationId,
        job_id: (optimization as Record<string, unknown>).job_id ?? null,
        resume_profile_version: (optimization as Record<string, unknown>).resume_profile_version,
        comparison,
        engine: { ...snapshot.engine, mode: 'engine' as const },
      });
    }

    // ---- legacy path: no engine snapshot, score with the model (unchanged behaviour) ----
    const row = optimization as Record<string, unknown>;
    let jobContent: string;
    if (row.job_id) {
      const { data: job, error: jobError } = await auth.client
        .from(jobReadTable())
        .select('id, title, company, region, description, requirements')
        .eq('id', row.job_id as number)
        .maybeSingle();
      if (jobError) throw new Error(`查询评分岗位失败: ${jobError.message}`);
      if (!job) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Target job not found',
              'zh-TW': '目標職位不存在',
              'zh-CN': '目标岗位不存在',
            }),
          },
          { status: 404 },
        );
      }
      jobContent = JSON.stringify({
        title: job.title,
        company: job.company,
        region: job.region,
        description: job.description,
        requirements: job.requirements,
      }, null, 2);
    } else {
      jobContent = JSON.stringify({
        title: row.target_position,
        company: row.target_company,
        region: row.target_region,
      }, null, 2);
    }

    const outputLangInstruction = pickLocale(locale, {
      en: '7. Write summary and key_changes in natural English.',
      'zh-TW': '7. 請使用繁體中文輸出 summary 和 key_changes。',
      'zh-CN': '7. 请使用简体中文输出 summary 和 key_changes。',
    });

    const client = createTextProviderClient({ requestHeaders: request.headers });
    const prompt = `请用完全相同的评分标准，对比同一候选人的原始简历和优化后简历与目标岗位的匹配度。

目标岗位：
${jobContent}

原始简历：
${row.original_content}

优化后简历：
${JSON.stringify(optimizedContent, null, 2)}

规则：
1. 只根据简历中真实存在的内容评分，不因为表达更华丽就推断不存在的经历。
2. 原始和优化版本必须使用同一套六个维度和同一岗位要求。
3. 分数必须是 0 到 100 的整数，评分维度为 ats、keywords、experience、evidence、region、profile_fit。
4. summary 解释优化是否带来真实、可验证的提升；如果没有提升也要明确说明。
5. key_changes 只写优化前后实际可见且与岗位相关的变化。
6. 只输出评分结果对象，不要输出 original_resume、optimized_resume 或任何简历原文内容。
${outputLangInstruction}

只返回 JSON，不要其他说明文字。`;

    const { updated, comparison } = await withCreditCharge(
      {
        userId: auth.user.id,
        metric: 'resume_score',
        bizType: 'resume_optimization',
        bizId: optimizationId,
        reason: pickLocale(locale, {
          en: 'ATS Resume Score Comparison',
          'zh-TW': 'ATS 履歷評分對比',
          'zh-CN': 'ATS 简历评分对比',
        }),
        locale,
        metadata: { optimization_id: optimizationId },
      },
      async () => {
        const generated = await consumeTrackedTextStream(client, [
          { role: 'system', content: '你是严格、保守的简历评估专家。必须输出有效 JSON。' },
          { role: 'user', content: prompt },
        ], {
          temperature: 0.2,
          responseFormat: {
            name: 'optimization_score_comparison',
            schema: OPTIMIZATION_SCORE_RESPONSE_SCHEMA,
          },
        }, {
          userId: auth.user.id,
          feature: 'resume_score',
          resumeId: row.resume_id as number,
          jobId: (row.job_id as number | null) ?? null,
          metadata: { optimization_id: optimizationId },
        }, () => undefined);
        const raw = generated.content;

        let parsedComparison;
        try {
          parsedComparison = parseOptimizationScoreComparison(raw);
        } catch (parseErr) {
          console.error('Invalid optimization score comparison raw:', raw);
          console.error('Invalid optimization score comparison:', parseErr);
          throw new Error('SCORE_INVALID_JSON');
        }

        const { data: savedRow, error: updateError } = await auth.client
          .from('resume_optimizations')
          .update({
            score_comparison: parsedComparison,
            original_score: parsedComparison.original.match_score,
            optimized_score: parsedComparison.optimized.match_score,
            updated_at: new Date().toISOString(),
          })
          .eq('id', optimizationId)
          .eq('user_id', auth.user.id)
          .select('id, job_id, resume_profile_version, score_comparison, original_score, optimized_score, updated_at')
          .single();
        if (updateError || !savedRow) throw new Error(`保存评分对比失败: ${updateError?.message || '未返回记录'}`);
        return { updated: savedRow, comparison: parsedComparison };
      },
    );

    return NextResponse.json({
      optimization_id: updated.id,
      job_id: updated.job_id,
      resume_profile_version: updated.resume_profile_version,
      comparison,
      engine: { name: 'LLM', version: 'legacy', mode: 'llm' as const },
    });
  } catch (error) {
    console.error('Optimization score comparison error:', error);
    const creditErr = creditResponse(error, locale);
    if (creditErr) return creditErr;
    if (error instanceof Error && error.message === 'SCORE_INVALID_JSON') {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'AI returned an invalid score comparison format. Please try again.',
            'zh-TW': 'AI 回傳的評分對比格式無效，請重試',
            'zh-CN': 'AI返回的评分对比格式无效，请重试',
          }),
        },
        { status: 502 },
      );
    }
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to calculate score comparison',
          'zh-TW': '計算優化前後評分失敗',
          'zh-CN': '计算优化前后评分失败',
        }),
      },
      { status: 500 },
    );
  }
}
