'use client';

import { Suspense, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AdminPageShell } from '@/components/admin/page-shell';
import { AdminSegmentedTabs } from '@/components/admin/ui-primitives';
import { CreditsLedgerTab } from '@/components/admin/credits-ledger-tab';
import { AiUsageTab } from '@/components/admin/ai-usage-tab';
import { BillingOrdersTab } from '@/components/admin/billing-orders-tab';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type FinanceTab = 'credits' | 'usage' | 'billing';

const TABS: Array<{ id: FinanceTab; label: string }> = [
  { id: 'credits', label: '积分与调账' },
  { id: 'usage', label: 'AI 成本用量' },
  { id: 'billing', label: '订单与套餐' },
];

function parseTab(raw: string | null): FinanceTab {
  if (raw === 'usage' || raw === 'billing') return raw;
  return 'credits';
}

function FinanceWorkspaceInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = parseTab(searchParams.get('tab'));

  const setTab = useCallback(
    (next: FinanceTab) => {
      const target = next === 'credits' ? '/admin/credits' : `/admin/credits?tab=${next}`;
      router.replace(target, { scroll: false });
    },
    [router],
  );

  return (
    <AdminPageShell
      title="积分与财务"
      description="积分账户调账与单价、AI 模型调用成本统计及支付订单管理"
      permission={[ADMIN_PERMISSIONS.usersRead, ADMIN_PERMISSIONS.dashboardRead, ADMIN_PERMISSIONS.billingRead]}
      tabs={<AdminSegmentedTabs items={TABS} value={tab} onChange={setTab} />}
    >
      {tab === 'credits' && <CreditsLedgerTab />}
      {tab === 'usage' && <AiUsageTab />}
      {tab === 'billing' && <BillingOrdersTab />}
    </AdminPageShell>
  );
}

export function AdminFinanceWorkspace() {
  return (
    <Suspense fallback={<div className="p-8 text-xs opacity-60">加载财务工作区…</div>}>
      <FinanceWorkspaceInner />
    </Suspense>
  );
}
