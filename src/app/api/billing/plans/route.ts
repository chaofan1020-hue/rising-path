import { NextRequest, NextResponse } from 'next/server';
import { getBillingConfig, getBillingReadiness } from '@/lib/billing-config';
import { BILLING_DISPLAY_CURRENCY, planCatalogUsdCents } from '@/lib/billing-fx';
import { pickLocale, resolveRequestLocale, type AppLocale } from '@/lib/request-locale';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const dynamic = 'force-dynamic';

function pickLocalizedJsonText(value: unknown, locale: AppLocale): string | null {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const map = value as Record<string, string>;
  return pickLocale(locale, {
    en: map.en || map['zh-TW'] || map['zh-CN'] || '',
    'zh-TW': map['zh-TW'] || map['zh-CN'] || map.en || '',
    'zh-CN': map['zh-CN'] || map['zh-TW'] || map.en || '',
  }) || null;
}

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request, request.nextUrl.searchParams.get('locale'));
  const { defaultCurrency } = getBillingConfig();
  const { data, error } = await getSupabaseClient()
    .from('billing_plans')
    .select('plan_code,plan_type,name,description,currency,amount_minor,display_currency,display_amount_minor,credits,duration_days,display_order,version,metadata')
    .eq('is_active', true)
    .eq('currency', defaultCurrency)
    .order('display_order', { ascending: true });

  if (error) {
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'BILLING_PLANS_QUERY_FAILED',
          message: pickLocale(locale, {
            en: 'Failed to load plans',
            'zh-TW': '讀取方案失敗',
            'zh-CN': '读取套餐失败',
          }),
        },
      },
      { status: 500 },
    );
  }

  const readiness = getBillingReadiness();
  return NextResponse.json({
    data: (data || []).map((plan) => {
      const amountMinor = Number(plan.amount_minor || 0);
      return {
        ...plan,
        localizedName: pickLocalizedJsonText(plan.name, locale),
        localizedDescription: pickLocalizedJsonText(plan.description, locale),
        amountMinor,
        credits: Number(plan.credits || 0),
        durationDays: plan.duration_days === null ? null : Number(plan.duration_days),
        chargeCurrency: plan.currency,
        displayCurrency: plan.display_currency || BILLING_DISPLAY_CURRENCY,
        displayAmountMinor: planCatalogUsdCents(plan),
      };
    }),
    billing: {
      enabled: getBillingConfig().enabled,
      // This rollout exposes only Alipay computer website payment.
      wechatEnabled: false,
      alipayEnabled: readiness.alipay.enabled && readiness.alipay.configured,
      checkoutReady: readiness.alipay.enabled && readiness.alipay.configured,
      displayCurrency: BILLING_DISPLAY_CURRENCY,
      chargeCurrency: defaultCurrency,
    },
    error: null,
  });
}
