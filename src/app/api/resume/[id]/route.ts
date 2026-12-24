import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { deriveMajorMatch, deriveSegmentation, type SegmentationOverrides } from '@/lib/user-segmentation';
import { resolveRegionKey } from '@/lib/region-dna';
import { refineCareerPlan } from '@/lib/career-plan-refiner';
import { isRecord } from '@/lib/resume-parser';
import type { ResumeProfile } from '@/lib/resume-types';
import { deleteResumeFile } from '@/lib/resume-storage';
import { hasValidAdminSession } from '@/lib/admin-auth';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { recordAdminAuditEvent, recordAdminAuditFailure } from '@/lib/admin-audit';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

// PATCH /api/resume/[id] —— 用户手动修正画像并选择是否确认
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);
    const rateLimit = await consumeAuthRateLimit(`resume-patch:user:${auth.user.id}`, 30, 300, 300);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many profile update requests. Please try again later.',
            'zh-TW': '畫像更新過於頻繁，請稍後再試',
            'zh-CN': '画像更新过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 30)) } },
      );
    }
    const client = auth.client;
    const { id } = await params;

    const body = await request.json();
    locale = resolveRequestLocale(request, body?.locale);
    const { overrides, profile, confirm, targetRole } = body as {
      overrides?: SegmentationOverrides;
      profile?: Pick<ResumeProfile, 'intention'>;
      confirm?: boolean;
      targetRole?: string;
    };

    if (confirm !== undefined && typeof confirm !== 'boolean') {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'confirm must be a boolean',
            'zh-TW': 'confirm 必須是布林值',
            'zh-CN': 'confirm 必须是布尔值',
          }),
        },
        { status: 400 },
      );
    }
    const confirmRequested = confirm === true;

    if ((!overrides || typeof overrides !== 'object') && (!profile || typeof profile !== 'object')) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Missing profile updates',
            'zh-TW': '缺少畫像修正內容',
            'zh-CN': '缺少画像修正内容',
          }),
        },
        { status: 400 },
      );
    }

    const normalizedOverrides: SegmentationOverrides = overrides && typeof overrides === 'object' ? overrides : {};
    const profileIntention = profile?.intention;
    if (profileIntention) {
      const intentionFields = ['roles', 'locations', 'industries', 'targetCompanies'] as const;
      for (const field of intentionFields) {
        const value = profileIntention[field];
        if (value !== undefined && (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length > 120))) {
          return NextResponse.json(
            {
              error: pickLocale(locale, {
                en: `Invalid career preference field: ${field}`,
                'zh-TW': `無效的求職意向欄位: ${field}`,
                'zh-CN': `无效的求职意向字段: ${field}`,
              }),
            },
            { status: 400 },
          );
        }
      }
      if (profileIntention.visaByRegion !== undefined) {
        const visaByRegion = profileIntention.visaByRegion as unknown;
        if (!isRecord(visaByRegion) || Object.entries(visaByRegion).some(([region, value]) => (
          !resolveRegionKey(region) || typeof value !== 'string' || value.trim().length === 0
        ))) {
          return NextResponse.json(
            {
              error: pickLocale(locale, {
                en: 'Invalid regional work authorization status',
                'zh-TW': '無效的地區身分狀態',
                'zh-CN': '无效的地区身份状态',
              }),
            },
            { status: 400 },
          );
        }
      }
      for (const field of ['workAuthorization', 'availableFrom', 'salaryExpectation'] as const) {
        const value = profileIntention[field];
        if (value !== undefined && (typeof value !== 'string' || value.length > 200)) {
          return NextResponse.json(
            {
              error: pickLocale(locale, {
                en: `Invalid career preference field: ${field}`,
                'zh-TW': `無效的求職意向欄位: ${field}`,
                'zh-CN': `无效的求职意向字段: ${field}`,
              }),
            },
            { status: 400 },
          );
        }
      }
    }

    const validStages = ['junior', 'senior', 'experienced', 'returning_intern'];
    if (normalizedOverrides.careerStage && !validStages.includes(normalizedOverrides.careerStage)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid career stage',
            'zh-TW': '無效的求職階段',
            'zh-CN': '无效的求职阶段',
          }),
        },
        { status: 400 },
      );
    }
    if (normalizedOverrides.schoolTier && ![1, 2, 3].includes(normalizedOverrides.schoolTier)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid university tier',
            'zh-TW': '無效的院校層級',
            'zh-CN': '无效的院校层级',
          }),
        },
        { status: 400 },
      );
    }
    if (normalizedOverrides.majorMatch && !['aligned', 'related', 'unrelated'].includes(normalizedOverrides.majorMatch)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid major alignment',
            'zh-TW': '無效的專業匹配度',
            'zh-CN': '无效的专业匹配度',
          }),
        },
        { status: 400 },
      );
    }
    if (normalizedOverrides.regions) {
      if (!Array.isArray(normalizedOverrides.regions) || normalizedOverrides.regions.some((region) => (
        !resolveRegionKey(region) && !['us', 'uk', 'sg', 'cn_t1', 'cn_t2'].includes(region)
      ))) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Invalid target region',
              'zh-TW': '無效的地區',
              'zh-CN': '无效的地区',
            }),
          },
          { status: 400 },
        );
      }
      normalizedOverrides.regions = normalizedOverrides.regions
        .map((region) => (['us', 'uk', 'sg', 'cn_t1', 'cn_t2'].includes(region) ? region : resolveRegionKey(region)))
        .filter((region): region is NonNullable<typeof region> => !!region) as SegmentationOverrides['regions'];
    }
    const hasRegionOverride = Boolean(normalizedOverrides.regions?.length);

    const { data: resume, error: fetchError } = await client
      .from('resumes')
      .select('id, segmentation, profile, profile_version, profile_evidence, profile_confidence')
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .single();

    if (fetchError || !resume) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume not found or access denied',
            'zh-TW': '履歷不存在或無權存取',
            'zh-CN': '简历不存在或无权访问',
          }),
        },
        { status: 404 },
      );
    }

    const currentProfile = resume.profile as ResumeProfile | null;
    const currentVersion = Math.max(0, Number(resume.profile_version || 0));
    if (!currentProfile || currentVersion < 1) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume profile version has not been generated yet and cannot be confirmed',
            'zh-TW': '履歷畫像版本尚未產生，暫時無法確認',
            'zh-CN': '简历画像版本尚未生成，暂时不能确认',
          }),
        },
        { status: 409 },
      );
    }

    const { data: currentVersionRecord, error: currentVersionError } = await client
      .from('resume_profile_versions')
      .select('id, overrides')
      .eq('resume_id', id)
      .eq('user_id', auth.user.id)
      .eq('version', currentVersion)
      .maybeSingle();

    if (currentVersionError) {
      throw new Error(`读取当前画像版本失败: ${currentVersionError.message}`);
    }
    if (!currentVersionRecord) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Current profile version record not found. Please re-parse your resume.',
            'zh-TW': '目前畫像版本紀錄不存在，請重新解析履歷',
            'zh-CN': '当前画像版本记录不存在，请重新解析简历',
          }),
        },
        { status: 409 },
      );
    }

    const currentOverrides: SegmentationOverrides = isRecord(currentVersionRecord.overrides)
      ? currentVersionRecord.overrides as SegmentationOverrides
      : {};
    const nextOverrides: SegmentationOverrides = {
      ...currentOverrides,
      ...normalizedOverrides,
    };
    const nextProfile: ResumeProfile = currentProfile && (profileIntention || hasRegionOverride)
      ? {
          ...currentProfile,
          intention: {
            ...currentProfile.intention,
            ...profileIntention,
            ...(hasRegionOverride ? { locations: normalizedOverrides.regions } : {}),
          },
          ...((hasRegionOverride || profileIntention) ? { planRefinement: undefined } : {}),
        }
      : currentProfile;

    const current = profileIntention || hasRegionOverride
      ? deriveSegmentation(nextProfile, profileIntention?.roles?.[0] || nextProfile.intention?.roles?.[0])
      : resume.segmentation;
    const next = current ? { ...current } : null;
    if (!next) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume profile has not been generated yet and cannot be confirmed',
            'zh-TW': '履歷畫像尚未產生，暫時無法確認',
            'zh-CN': '简历画像尚未生成，暂时不能确认',
          }),
        },
        { status: 409 },
      );
    }
    if (normalizedOverrides.careerStage) {
      next.careerStage = normalizedOverrides.careerStage;
      next.careerStageReason = pickLocale(locale, {
        en: 'Updated manually by user',
        'zh-TW': '使用者手動修正',
        'zh-CN': '用户手动修正',
      });
    }
    if (normalizedOverrides.schoolTier) next.schoolTier = normalizedOverrides.schoolTier;
    if (normalizedOverrides.majorMatch) next.majorMatch = normalizedOverrides.majorMatch;
    if (normalizedOverrides.regions && normalizedOverrides.regions.length > 0) {
      next.regions = normalizedOverrides.regions;
      next.regionSource = 'intention';
    }
    if (targetRole && nextProfile.education?.[0]?.major) {
      const match = deriveMajorMatch(nextProfile.education[0].major, targetRole);
      if (match) {
        next.majorMatch = match.match;
        next.majorMatchNote = match.note;
      }
    }

    // Legacy cockpit LLM narrative refinement is disabled by default to prevent
    // unbilled background LLM token spend on every profile save.
    const shouldRefineCareerPlan = Boolean(
      process.env.ENABLE_CAREER_PLAN_LLM_REFINEMENT === 'true'
      && confirmRequested
      && next.regions?.[0]
      && (profileIntention || hasRegionOverride),
    );

    const stageLabel: Record<string, string> = {
      junior: pickLocale(locale, { en: 'Early-career (Internship prep)', 'zh-TW': '低年級（實習預備）', 'zh-CN': '低年级（实习预备）' }),
      senior: pickLocale(locale, { en: 'New Grad (Full-time campus)', 'zh-TW': '高年級（校招全職）', 'zh-CN': '高年级（校招全职）' }),
      experienced: pickLocale(locale, { en: 'Experienced', 'zh-TW': '社招（在職跳槽）', 'zh-CN': '社招（在职跳槽）' }),
      returning_intern: pickLocale(locale, { en: 'Return-offer intern', 'zh-TW': '實習轉正', 'zh-CN': '实习转正' }),
    };
    const regionCount = (next.regions || []).length;
    const internCount = next.experienceQuality?.internshipCount || 0;
    next.summary = locale === 'en'
      ? `${stageLabel[next.careerStage] || next.careerStage} · Tier ${next.schoolTier} school · ${regionCount} target ${regionCount === 1 ? 'region' : 'regions'}${internCount ? ` · ${internCount} ${internCount === 1 ? 'internship' : 'internships'}` : ''} (${confirmRequested ? 'Confirmed' : 'Pending confirmation'})`
      : locale === 'zh-TW'
        ? `${stageLabel[next.careerStage] || next.careerStage} × Tier${next.schoolTier}院校 × ${regionCount}個目標地區${internCount ? ` × ${internCount}段實習` : ''}${confirmRequested ? '（已確認）' : '（待確認）'}`
        : `${stageLabel[next.careerStage] || next.careerStage} × Tier${next.schoolTier}院校 × ${regionCount}个目标地区${internCount ? ` × ${internCount}段实习` : ''}${confirmRequested ? '（已确认）' : '（待确认）'}`;

    const now = new Date().toISOString();
    const version = currentVersion + 1;
    const { data: createdVersion, error: versionError } = await client
      .from('resume_profile_versions')
      .insert({
        resume_id: id,
        user_id: auth.user.id,
        version,
        source: 'user_edit',
        profile: nextProfile,
        segmentation: next,
        overrides: nextOverrides,
        evidence: resume.profile_evidence || {},
        confidence: resume.profile_confidence || {},
        status: confirmRequested ? 'confirmed' : 'draft',
        confirmed_at: confirmRequested ? now : null,
        confirmed_by: confirmRequested ? auth.user.id : null,
      })
      .select('id')
      .single();

    if (versionError || !createdVersion) {
      throw new Error(`创建画像版本失败: ${versionError?.message || '未返回版本记录'}`);
    }

    const { error: updateError } = await client
      .from('resumes')
      .update({
        profile: nextProfile,
        segmentation: next,
        segmentation_overrides: nextOverrides,
        segmentation_confirmed: confirmRequested,
        processing_status: confirmRequested ? 'ready' : 'needs_confirmation',
        processing_stage: confirmRequested ? 'complete' : 'confirmation',
        processing_error: null,
        profile_version: version,
        profile_confirmed_at: confirmRequested ? now : null,
        profile_confirmed_by: confirmRequested ? auth.user.id : null,
        updated_at: now,
      })
      .eq('id', id)
      .eq('user_id', auth.user.id);

    if (updateError) {
      throw new Error(`更新分层失败: ${updateError.message}`);
    }

    if (confirmRequested && next?.regions?.length) {
      const { error: profileError } = await client
        .from('profiles')
        .upsert({
          id: auth.user.id,
          preferred_region: next.regions[0],
          updated_at: now,
        }, { onConflict: 'id' });
      if (profileError) {
        console.error('[Resume] Failed to sync preferred region:', profileError);
      }
    }

    const { error: supersedeError } = await client
      .from('resume_profile_versions')
      .update({ status: 'superseded' })
      .eq('resume_id', id)
      .eq('user_id', auth.user.id)
      .eq('version', currentVersion);
    if (supersedeError) {
      console.error('[Resume] failed to mark previous profile version superseded:', supersedeError);
    }

    if (shouldRefineCareerPlan) {
      void refineCareerPlan({
        userId: auth.user.id,
        profile: nextProfile,
        segmentation: next,
        region: next.regions[0],
      }).then(async (planRefinement) => {
        if (!planRefinement) return;

        // A later save owns the newer version. Never let a slower AI response
        // write its outdated cockpit plan over that newer profile.
        const { data: latestResume, error: latestResumeError } = await client
          .from('resumes')
          .select('profile_version')
          .eq('id', id)
          .eq('user_id', auth.user.id)
          .maybeSingle();
        if (latestResumeError) throw latestResumeError;
        if (Number(latestResume?.profile_version || 0) !== version) return;

        const refinedProfile = { ...nextProfile, planRefinement };
        const [{ error: resumePlanError }, { error: versionPlanError }] = await Promise.all([
          client
            .from('resumes')
            .update({ profile: refinedProfile, updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('user_id', auth.user.id)
            .eq('profile_version', version),
          client
            .from('resume_profile_versions')
            .update({ profile: refinedProfile })
            .eq('resume_id', id)
            .eq('user_id', auth.user.id)
            .eq('version', version),
        ]);
        if (resumePlanError || versionPlanError) {
          throw new Error(resumePlanError?.message || versionPlanError?.message || '更新驾驶舱规划失败');
        }
      }).catch((error: unknown) => {
        console.error('[Resume] background career plan refinement failed:', error);
      });
    }

    return NextResponse.json({
      success: true,
      profile: nextProfile,
      segmentation: next,
      profile_version: version,
      segmentation_confirmed: confirmRequested,
      processing_status: confirmRequested ? 'ready' : 'needs_confirmation',
      profile_confirmed_at: confirmRequested ? now : null,
      plan_refinement_pending: shouldRefineCareerPlan,
    });
  } catch (error) {
    console.error('Error updating resume profile:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to update career profile',
          'zh-TW': '更新畫像失敗',
          'zh-CN': '更新画像失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const locale = resolveRequestLocale(request);
  const isAdminRequest = await hasValidAdminSession(request);
  if (isAdminRequest) {
    const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
    if (permissionError) return permissionError;
  }
  try {
    const auth = isAdminRequest ? null : await getAuthContext(request);
    if (!isAdminRequest && !auth) return unauthorizedResponse(request, locale);
    const client = isAdminRequest
      ? (await import('@/storage/database/supabase-client')).getSupabaseClient()
      : auth!.client;
    const { id } = await params;

    const { data: resumeToDelete } = await client
      .from('resumes')
      .select('id,file_key,file_name,user_id')
      .eq('id', id)
      .maybeSingle();
    if (!resumeToDelete) {
      return NextResponse.json(
        {
          error: isAdminRequest
            ? '简历不存在或无权访问'
            : pickLocale(locale, {
              en: 'Resume not found or access denied',
              'zh-TW': '履歷不存在或無權存取',
              'zh-CN': '简历不存在或无权访问',
            }),
        },
        { status: 404 },
      );
    }

    let matchDelete = client
      .from('ai_matches')
      .delete()
      .eq('resume_id', id);
    if (!isAdminRequest) matchDelete = matchDelete.eq('user_id', auth!.user.id);
    const { error: matchError } = await matchDelete;
    if (matchError) console.error('Error deleting ai_matches:', matchError);

    let applicationDelete = client
      .from('applications')
      .delete()
      .eq('resume_id', id);
    if (!isAdminRequest) applicationDelete = applicationDelete.eq('user_id', auth!.user.id);
    const { error: appError } = await applicationDelete;
    if (appError) console.error('Error deleting applications:', appError);

    let resumeDelete = client
      .from('resumes')
      .delete()
      .eq('id', id);
    if (!isAdminRequest) resumeDelete = resumeDelete.eq('user_id', auth!.user.id);
    const { error } = await resumeDelete;
    if (error) throw new Error(`删除简历失败: ${error.message}`);

    if (typeof resumeToDelete?.file_key === 'string') {
      try {
        await deleteResumeFile(resumeToDelete.file_key);
      } catch (storageError) {
        console.error('[Resume] file cleanup failed after database deletion:', storageError);
      }
    }

    if (isAdminRequest) {
      await recordAdminAuditEvent({
        request,
        action: 'resume.delete',
        resourceType: 'resume',
        resourceId: id,
        subjectUserId: typeof resumeToDelete.user_id === 'string' ? resumeToDelete.user_id : null,
        beforeData: { id: resumeToDelete.id, file_name: resumeToDelete.file_name, user_id: resumeToDelete.user_id },
      });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting resume:', error);
    if (isAdminRequest) {
      await recordAdminAuditFailure({ request, action: 'resume.delete', resourceType: 'resume', error });
    }
    return NextResponse.json(
      {
        error: isAdminRequest
          ? '删除简历失败'
          : pickLocale(locale, {
            en: 'Failed to delete resume',
            'zh-TW': '刪除履歷失敗',
            'zh-CN': '删除简历失败',
          }),
      },
      { status: 500 },
    );
  }
}
