import { pickLocale, type AppLocale } from '@/lib/request-locale';

export type CreditMetricCost = Record<string, number>;

export type CreditPriceRule = {
  metric: string;
  display_name: string;
  unit_name: string;
  creditCost: number;
  maxUnitsPerRequest: number | null;
  notes: string | null;
};

const METRIC_DISPLAY_LABELS: Record<string, { en: string; 'zh-TW': string; 'zh-CN': string }> = {
  resume_parse: { en: 'Resume Parsing & Profile', 'zh-TW': '履歷解析與畫像', 'zh-CN': '简历解析与画像' },
  resume_optimize: { en: 'ATS Resume Optimization', 'zh-TW': 'ATS 履歷優化', 'zh-CN': 'ATS 简历优化' },
  resume_score: { en: 'ATS Resume Scoring', 'zh-TW': 'ATS 履歷評分', 'zh-CN': 'ATS 简历评分' },
  interview_minute: { en: 'AI Mock Interview', 'zh-TW': 'AI 模擬面試', 'zh-CN': 'AI 模拟面试' },
  application_profile: { en: 'Application Profile Generation', 'zh-TW': '求職檔案產生', 'zh-CN': '求职档案生成' },
  application_prefill: { en: 'Smart Application Prefill', 'zh-TW': '網申智慧預填', 'zh-CN': '网申智能预填' },
  networking_recommendation: { en: 'Networking Recommendations', 'zh-TW': 'Networking 建議', 'zh-CN': 'Networking 建议' },
  resume_translate: { en: 'Resume Translation', 'zh-TW': '履歷中英翻譯', 'zh-CN': '简历中英翻译' },
};

const UNIT_NAME_LABELS: Record<string, { en: string; 'zh-TW': string; 'zh-CN': string }> = {
  次: { en: 'run', 'zh-TW': '次', 'zh-CN': '次' },
  份: { en: 'resume', 'zh-TW': '份', 'zh-CN': '份' },
  分钟: { en: 'min', 'zh-TW': '分鐘', 'zh-CN': '分钟' },
  分鐘: { en: 'min', 'zh-TW': '分鐘', 'zh-CN': '分钟' },
  页: { en: 'page', 'zh-TW': '頁', 'zh-CN': '页' },
  頁: { en: 'page', 'zh-TW': '頁', 'zh-CN': '页' },
};

export function localizeCreditMetricName(metric: string, fallback: string, locale: AppLocale = 'en'): string {
  const entry = METRIC_DISPLAY_LABELS[metric];
  return entry ? pickLocale(locale, entry) : fallback;
}

export function localizeCreditUnitName(unitName: string, locale: AppLocale = 'en'): string {
  const trimmed = unitName.trim();
  const entry = UNIT_NAME_LABELS[trimmed];
  return entry ? pickLocale(locale, entry) : unitName;
}

/** Seed defaults used only until the live catalog loads. */
export const CREDIT_COST_FALLBACKS: CreditMetricCost = {
  resume_parse: 20,
  resume_optimize: 15,
  resume_score: 5,
  interview_minute: 10,
  application_profile: 20,
  application_prefill: 8,
  networking_recommendation: 3,
  resume_translate: 5,
};

export function formatCreditCost(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(value);
}

export function creditCostFromRules(
  prices: Array<{ metric?: string; creditCost?: number }> | null | undefined,
  metric: string,
  fallback = CREDIT_COST_FALLBACKS[metric],
): number {
  const rule = (prices || []).find((item) => item.metric === metric);
  const next = Number(rule?.creditCost);
  if (Number.isFinite(next) && next > 0) return next;
  return fallback;
}

export function mapCreditPriceRows(
  rows: Array<{
    metric?: string | null;
    display_name?: string | null;
    unit_name?: string | null;
    credit_cost?: number | string | null;
    max_units_per_request?: number | string | null;
    notes?: string | null;
  }> | null | undefined,
  locale?: AppLocale,
): CreditPriceRule[] {
  return (rows || []).flatMap((item) => {
    const metric = typeof item.metric === 'string' ? item.metric.trim() : '';
    const creditCost = Number(item.credit_cost);
    if (!metric || !Number.isFinite(creditCost) || creditCost <= 0) return [];
    const maxRaw = item.max_units_per_request;
    const maxUnits = maxRaw === null || maxRaw === undefined || maxRaw === '' ? null : Number(maxRaw);
    const rawDisplayName = typeof item.display_name === 'string' && item.display_name.trim() ? item.display_name : metric;
    const rawUnitName = typeof item.unit_name === 'string' ? item.unit_name : '';
    return [{
      metric,
      display_name: locale ? localizeCreditMetricName(metric, rawDisplayName, locale) : rawDisplayName,
      unit_name: locale ? localizeCreditUnitName(rawUnitName, locale) : rawUnitName,
      creditCost,
      maxUnitsPerRequest: Number.isFinite(maxUnits) ? maxUnits : null,
      notes: typeof item.notes === 'string' ? item.notes : null,
    }];
  });
}

export function pricesToCostMap(prices: Array<{ metric: string; creditCost: number }>): CreditMetricCost {
  const next = { ...CREDIT_COST_FALLBACKS };
  for (const item of prices) {
    if (item.metric && Number.isFinite(item.creditCost) && item.creditCost > 0) {
      next[item.metric] = item.creditCost;
    }
  }
  return next;
}
