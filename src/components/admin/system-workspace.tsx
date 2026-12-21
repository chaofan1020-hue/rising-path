'use client';

import { Suspense, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AdminPageShell } from '@/components/admin/page-shell';
import { AdminSegmentedTabs } from '@/components/admin/ui-primitives';
import { SystemAccountsTab } from '@/components/admin/system-accounts-tab';
import { SystemAuditTab } from '@/components/admin/system-audit-tab';
import { SystemLogosTab } from '@/components/admin/system-logos-tab';
import { SystemVoicesTab } from '@/components/admin/system-voices-tab';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type SystemTab = 'accounts' | 'audit' | 'logos' | 'voices';

const TABS: Array<{ id: SystemTab; label: string }> = [
  { id: 'accounts', label: '管理员账号' },
  { id: 'audit', label: '审计日志' },
  { id: 'logos', label: '企业 Logo 资产' },
  { id: 'voices', label: '豆包音色控制台' },
];

function parseTab(raw: string | null): SystemTab {
  if (raw === 'audit' || raw === 'logos' || raw === 'voices') return raw;
  return 'accounts';
}

function SystemWorkspaceInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = parseTab(searchParams.get('tab'));

  const setTab = useCallback(
    (next: SystemTab) => {
      const target = next === 'accounts' ? '/admin/settings' : `/admin/settings?tab=${next}`;
      router.replace(target, { scroll: false });
    },
    [router],
  );

  return (
    <AdminPageShell
      title="系统管理"
      description="管理员邮箱授权与角色控制、后台安全审计记录、企业 Logo 资产库及 AI Mock 豆包音色控制台"
      permission={[ADMIN_PERMISSIONS.rolesWrite, ADMIN_PERMISSIONS.auditRead, ADMIN_PERMISSIONS.configWrite]}
      tabs={<AdminSegmentedTabs items={TABS} value={tab} onChange={setTab} />}
    >
      {tab === 'accounts' && <SystemAccountsTab />}
      {tab === 'audit' && <SystemAuditTab />}
      {tab === 'logos' && <SystemLogosTab />}
      {tab === 'voices' && <SystemVoicesTab />}
    </AdminPageShell>
  );
}

export function AdminSystemWorkspace() {
  return (
    <Suspense fallback={<div className="p-8 text-xs opacity-60">加载系统管理…</div>}>
      <SystemWorkspaceInner />
    </Suspense>
  );
}
