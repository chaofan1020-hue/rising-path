'use client';

import { RefreshCw } from 'lucide-react';
import {
  AdminBanner,
  AdminKpiCard,
  AdminSectionCard,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';

export interface CompletenessSourceRow {
  source: string;
  is_total: boolean;
  total: number;
  counts: Record<string, number>;
  rates: Record<string, number>;
}

export interface CompletenessMatrixPayload {
  generated_at?: string;
  sources?: CompletenessSourceRow[];
  company_coverage?: {
    active_companies?: number;
    companies_with_logo?: number;
    companies_with_description?: number;
    job_weighted_logo_pct?: number;
    job_weighted_desc_pct?: number;
  };
}

const CORE_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'description', label: '有效正文' },
  { key: 'structured', label: '结构化分栏' },
  { key: 'skills', label: '核心技能' },
  { key: 'salary', label: '明示薪资' },
  { key: 'experience', label: '经验年限' },
  { key: 'workplace', label: '办公模式' },
  { key: 'employment', label: '用工类型' },
  { key: 'sponsorship', label: '签证明确' },
  { key: 'job_function', label: '职能分类' },
];

const fmt = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : new Intl.NumberFormat('zh-CN').format(n);

function rateColor(rate: number): string {
  if (rate >= 80) return 'var(--ops-ok, #16a34a)';
  if (rate >= 45) return 'var(--ops-warn, #d97706)';
  return 'var(--ops-danger, #dc2626)';
}

function sourceLabel(source: string, isTotal: boolean): string {
  if (isTotal) return '全库总计';
  const map: Record<string, string> = {
    workday: 'Workday',
    greenhouse: 'Greenhouse',
    lever: 'Lever',
    ashby: 'Ashby',
    smartrecruiters: 'SmartRecruiters',
    icims: 'iCIMS',
    oracle: 'Oracle HCM',
    phenom: 'Phenom',
    collector_feed: '官网直连 / Legacy',
  };
  return map[source] || source;
}

export function OpsQualityPanel({
  data,
  loading,
  refreshing,
  error,
  onRefresh,
}: {
  data: CompletenessMatrixPayload | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  const sources = data?.sources || [];
  const totalRow = sources.find((row) => row.is_total);
  const co = data?.company_coverage || {};

  return (
    <div className="space-y-5">
      {error ? <AdminBanner tone="error" message={error} /> : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <AdminKpiCard
          label="在招直招总量"
          value={fmt(totalRow?.total ?? 0)}
          sub={`有效正文 ${totalRow?.rates?.description ?? 0}% · 结构化 ${totalRow?.rates?.structured ?? 0}%`}
        />
        <AdminKpiCard
          label="经验 / 办公 / 技能"
          value={`${totalRow?.rates?.experience ?? 0}%`}
          sub={`办公 ${totalRow?.rates?.workplace ?? 0}% · 技能 ${totalRow?.rates?.skills ?? 0}%`}
          tone="emerald"
        />
        <AdminKpiCard
          label="明示薪资 / 签证明确"
          value={`${totalRow?.rates?.salary ?? 0}%`}
          sub={`签证明确 ${totalRow?.rates?.sponsorship ?? 0}% · 职能 ${totalRow?.rates?.job_function ?? 0}%`}
        />
        <AdminKpiCard
          label="企业画像（按岗位加权）"
          value={`Logo ${co.job_weighted_logo_pct ?? 0}%`}
          sub={`简介 ${co.job_weighted_desc_pct ?? 0}% · ${fmt(co.active_companies ?? 0)} 家活跃直招`}
          tone="emerald"
        />
      </div>

      <AdminSectionCard
        noPadding
        title="来源 × 9 核心字段完整度体检矩阵"
        description={
          data?.generated_at
            ? `统计口径：全库在招直招岗位实时聚合 · 更新于 ${new Date(data.generated_at).toLocaleString('zh-CN')}`
            : '按 ATS 来源下钻查看 9 个核心字段覆盖率与缺口'
        }
        actions={
          <button type="button" onClick={onRefresh} disabled={refreshing} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? '计算中…' : '强制重算'}
          </button>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={8} cols={11} />
        ) : (
          <div className="overflow-x-auto">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>采集来源</th>
                  <th className="text-right">在招数</th>
                  {CORE_FIELDS.map((field) => (
                    <th key={field.key} className="text-right whitespace-nowrap">
                      {field.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sources.map((row) => (
                  <tr
                    key={`${row.is_total ? 'total' : 'src'}:${row.source}`}
                    style={row.is_total ? { backgroundColor: 'var(--ops-surface-2)', fontWeight: 700 } : undefined}
                  >
                    <td className="whitespace-nowrap font-semibold">
                      {sourceLabel(row.source, row.is_total)}
                    </td>
                    <td className="text-right font-mono text-xs">{fmt(row.total)}</td>
                    {CORE_FIELDS.map((field) => {
                      const rate = Number(row.rates?.[field.key] ?? 0);
                      const count = Number(row.counts?.[field.key] ?? 0);
                      return (
                        <td
                          key={field.key}
                          className="text-right font-mono text-xs whitespace-nowrap"
                          title={`${field.label}：${fmt(count)} / ${fmt(row.total)}`}
                        >
                          <span style={{ color: rateColor(rate), fontWeight: row.is_total ? 700 : 600 }}>
                            {rate.toFixed(1)}%
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>
    </div>
  );
}
