'use client';

import { Suspense, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AdminPageShell } from '@/components/admin/page-shell';
import { AdminSegmentedTabs } from '@/components/admin/ui-primitives';
import { JobsCatalogTab } from '@/components/admin/jobs-catalog-tab';
import { JobsSyncTab } from '@/components/admin/jobs-sync-tab';
import { JobsReviewTab } from '@/components/admin/jobs-review-tab';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type JobsTab = 'catalog' | 'sync' | 'review';

const TABS: Array<{ id: JobsTab; label: string }> = [
  { id: 'catalog', label: '在招岗位库' },
  { id: 'sync', label: '采集同步监控' },
  { id: 'review', label: '投稿审核' },
];

function parseTab(raw: string | null): JobsTab {
  if (raw === 'sync' || raw === 'review') return raw;
  return 'catalog';
}

function JobsWorkspaceInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = parseTab(searchParams.get('tab'));

  const setTab = useCallback(
    (next: JobsTab) => {
      const target = next === 'catalog' ? '/admin/jobs' : `/admin/jobs?tab=${next}`;
      router.replace(target, { scroll: false });
    },
    [router],
  );

  return (
    <AdminPageShell
      title="岗位与采集"
      description="统一管理在招岗位库、各公司采集通道健康状态与用户投稿审核"
      permission={ADMIN_PERMISSIONS.jobsRead}
      tabs={<AdminSegmentedTabs items={TABS} value={tab} onChange={setTab} />}
    >
      {tab === 'catalog' && <JobsCatalogTab />}
      {tab === 'sync' && <JobsSyncTab />}
      {tab === 'review' && <JobsReviewTab />}
    </AdminPageShell>
  );
}

export function AdminJobsWorkspace() {
  return (
    <Suspense fallback={<div className="p-8 text-xs opacity-60">加载岗位工作区…</div>}>
      <JobsWorkspaceInner />
    </Suspense>
  );
}
