import type { SupabaseClient } from '@supabase/supabase-js';
import {
  resolveStudentDisplayName,
  studentEmailHandle,
  studentPublicCode,
  type AdminStudentIdentity,
} from '@/lib/admin-student-identity';
import { jobReadTable } from '@/lib/job-read-source';

export async function resolveAdminInterviewStudentIdentities(
  client: SupabaseClient,
  userIds: string[],
): Promise<Map<string, AdminStudentIdentity>> {
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  const map = new Map<string, AdminStudentIdentity>();
  if (uniqueIds.length === 0) return map;

  const [profilesRes, resumesRes, emailPairs] = await Promise.all([
    client.from('profiles').select('id,display_name,avatar_url,preferred_region').in('id', uniqueIds),
    client
      .from('resumes')
      .select('user_id,profile,segmentation,user_info,updated_at')
      .in('user_id', uniqueIds)
      .order('updated_at', { ascending: false }),
    Promise.all(
      uniqueIds.map(async (uid) => {
        try {
          const { data, error } = await client.rpc('get_auth_user_email_parts', { p_user_id: uid });
          if (error || !data) return [uid, null] as const;
          const row = (Array.isArray(data) ? data[0] : data) as {
            email_local?: string | null;
            email_domain?: string | null;
          } | null;
          return [uid, row] as const;
        } catch {
          return [uid, null] as const;
        }
      }),
    ),
  ]);

  const profileMap = new Map<string, { display_name?: string | null; avatar_url?: string | null; preferred_region?: string | null }>();
  for (const p of (profilesRes.data || []) as Array<{ id: string; display_name?: string | null; avatar_url?: string | null; preferred_region?: string | null }>) {
    profileMap.set(p.id, p);
  }

  const resumeMap = new Map<string, { schoolName: string | null; careerStage: string | null; resumeName: string | null }>();
  for (const r of (resumesRes.data || []) as Array<{
    user_id: string;
    profile?: { education?: Array<{ school?: string }> } | null;
    segmentation?: { careerStage?: string } | null;
    user_info?: { name?: string } | null;
  }>) {
    if (resumeMap.has(r.user_id)) continue;
    resumeMap.set(r.user_id, {
      schoolName: r.profile?.education?.[0]?.school || null,
      careerStage: r.segmentation?.careerStage || null,
      resumeName: r.user_info?.name || null,
    });
  }

  const emailMap = new Map(emailPairs);
  for (const uid of uniqueIds) {
    const profile = profileMap.get(uid);
    const resume = resumeMap.get(uid);
    const emailRow = emailMap.get(uid);
    const publicCode = studentPublicCode(uid);
    const resolved = resolveStudentDisplayName({
      displayName: profile?.display_name,
      resumeName: resume?.resumeName,
      emailLocal: emailRow?.email_local,
      publicCode,
    });
    map.set(uid, {
      userId: uid,
      publicCode,
      displayName: resolved.name,
      nameSource: resolved.source,
      emailHandle: studentEmailHandle(emailRow?.email_local, emailRow?.email_domain),
      avatarUrl: profile?.avatar_url || null,
      schoolName: resume?.schoolName || null,
      preferredRegion: profile?.preferred_region || null,
      careerStage: resume?.careerStage || null,
    });
  }

  return map;
}

export async function resolveAdminInterviewJobTitles(
  client: SupabaseClient,
  jobIds: number[],
): Promise<Map<number, string>> {
  const uniqueIds = [...new Set(jobIds.filter((id) => Number.isInteger(id) && id > 0))];
  const map = new Map<number, string>();
  if (uniqueIds.length === 0) return map;
  const { data } = await client.from(jobReadTable()).select('id,title').in('id', uniqueIds);
  for (const row of (data || []) as Array<{ id: number; title?: string | null }>) {
    if (row.title?.trim()) map.set(row.id, row.title.trim());
  }
  return map;
}
