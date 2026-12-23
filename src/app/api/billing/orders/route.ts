import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { getBillingConfig, getBillingReadiness } from '@/lib/billing-config';
import { BILLING_DISPLAY_CURRENCY, orderDisplayUsdCents, planCatalogUsdCents } from '@/lib/billing-fx';
import { getBillingProvider, type BillingPaymentChannel, type BillingProviderName } from '@/lib/billing-provider';
import { BillingProviderDisabledError } from '@/lib/billing-errors';
import { cancelOpenOrder, findOpenOrder, getCheckoutSnapshot } from '@/lib/billing-order-service';
import { paymentExpiryDate } from '@/lib/billing-status';
import { paymentReturnUrl } from '@/lib/payment-handoff';
import { normalizePaymentReturnPath } from '@/lib/payment-return';
import { pickLocale, resolveRequestLocale, type AppLocale } from '@/lib/request-locale';
import { getSupabaseClient } from '@/storage/database/supabase-client';

const CHANNELS = new Set<BillingPaymentChannel>(['alipay_page']);

function orderNo(): string {
  return `LV${Date.now().toString(36).toUpperCase()}${randomBytes(5).toString('hex').toUpperCase()}`;
}

function providerFor(channel: BillingPaymentChannel): BillingProviderName {
  return channel === 'alipay_page' ? 'alipay' : 'manual_beta';
}

function localizedPlanName(name: unknown, locale: AppLocale = 'en'): string {
  if (!name || typeof name !== 'object') return '';
  const values = name as Record<string, string>;
  return pickLocale(locale, {
    en: values.en || values['zh-TW'] || values['zh-CN'] || '',
    'zh-TW': values['zh-TW'] || values['zh-CN'] || values.en || '',
    'zh-CN': values['zh-CN'] || values['zh-TW'] || values.en || '',
  });
}

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request, request.nextUrl.searchParams.get('locale'));
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse(request, locale);
  const { data, error } = await getSupabaseClient()
    .from('billing_orders')
    .select('id,order_no,plan_code,status,provider,amount,amount_minor,currency,credits_granted,metadata,paid_at,refunded_at,created_at,updated_at')
    .eq('user_id', auth.user.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) {
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'BILLING_ORDERS_QUERY_FAILED',
          message: pickLocale(locale, {
            en: 'Failed to load orders',
            'zh-TW': '讀取訂單失敗',
            'zh-CN': '读取订单失败',
          }),
        },
      },
      { status: 500 },
    );
  }
  return NextResponse.json({
    data: (data || []).map((item) => {
      const amountMinor = item.amount_minor === null ? null : Number(item.amount_minor);
      const metadata = (item.metadata && typeof item.metadata === 'object') ? item.metadata as Record<string, unknown> : {};
      return {
        ...item,
        amountMinor,
        creditsGranted: Number(item.credits_granted || 0),
        displayCurrency: typeof metadata.display_currency === 'string' ? metadata.display_currency : BILLING_DISPLAY_CURRENCY,
        displayAmountMinor: orderDisplayUsdCents(metadata, amountMinor || 0),
      };
    }),
    error: null,
  });
}

export async function POST(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse(request, locale);
  const config = getBillingConfig();
  if (!config.enabled) {
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'BILLING_DISABLED',
          message: pickLocale(locale, {
            en: 'Payments are not available yet',
            'zh-TW': '付款功能尚未開放',
            'zh-CN': '支付功能尚未开放',
          }),
        },
      },
      { status: 503 },
    );
  }

  try {
    const body = await request.json() as Record<string, unknown>;
    locale = resolveRequestLocale(request, body.locale);
    const planCode = typeof body.planCode === 'string' ? body.planCode.trim() : '';
    const channel = typeof body.channel === 'string' ? body.channel as BillingPaymentChannel : null;
    const returnPath = normalizePaymentReturnPath(body.returnPath);
    if (body.amount != null || body.amountMinor != null || body.credits != null || body.price != null || body.displayAmountMinor != null) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'AMOUNT_NOT_CLIENT_SETTABLE',
            message: pickLocale(locale, {
              en: 'Payment amount is determined by the plan and cannot be submitted by the client',
              'zh-TW': '付款金額由方案決定，不能由頁面提交',
              'zh-CN': '支付金额由套餐决定，不能由页面提交',
            }),
          },
        },
        { status: 400 },
      );
    }
    if (!/^[a-z0-9_\-]{2,80}$/i.test(planCode) || !channel || !CHANNELS.has(channel)) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'INVALID_BILLING_ORDER',
            message: pickLocale(locale, {
              en: 'Invalid plan or payment method',
              'zh-TW': '方案或付款方式無效',
              'zh-CN': '套餐或支付方式无效',
            }),
          },
        },
        { status: 400 },
      );
    }
    const providerName = providerFor(channel);
    const readiness = getBillingReadiness();
    const providerReadiness = providerName === 'wechat' ? readiness.wechat : readiness.alipay;
    if (!providerReadiness.enabled || !providerReadiness.configured) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'BILLING_PROVIDER_DISABLED',
            message: pickLocale(locale, {
              en: 'This payment channel is not configured yet',
              'zh-TW': '付款管道尚未設定完成',
              'zh-CN': '支付渠道尚未配置完成',
            }),
          },
        },
        { status: 503 },
      );
    }
    const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip')?.trim() || '';
    const currency = config.defaultCurrency;
    const client = getSupabaseClient();
    const { data: plan, error: planError } = await client
      .from('billing_plans')
      .select('id,plan_code,plan_type,name,currency,amount_minor,display_currency,display_amount_minor,credits,version,is_active')
      .eq('plan_code', planCode)
      .eq('currency', currency)
      .eq('is_active', true)
      .maybeSingle();
    if (planError) throw new Error(planError.message);
    if (!plan) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'BILLING_PLAN_NOT_FOUND',
            message: pickLocale(locale, {
              en: 'Plan not found or no longer available',
              'zh-TW': '方案不存在或已下架',
              'zh-CN': '套餐不存在或已下架',
            }),
          },
        },
        { status: 404 },
      );
    }
    if (plan.plan_type === 'subscription') {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'BILLING_PLAN_NOT_PAYABLE',
            message: pickLocale(locale, {
              en: 'Auto-renewing subscriptions are not available yet',
              'zh-TW': '訂閱方案尚未開放自動續費',
              'zh-CN': '订阅套餐尚未开放自动续费',
            }),
          },
        },
        { status: 409 },
      );
    }
    const amountMinor = Number(plan.amount_minor);
    const displayAmountMinor = planCatalogUsdCents(plan);
    const credits = Number(plan.credits);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !Number.isFinite(credits) || credits <= 0) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'BILLING_PLAN_NOT_PAYABLE',
            message: pickLocale(locale, {
              en: 'This plan is currently unavailable for purchase',
              'zh-TW': '目前方案暫不可購買',
              'zh-CN': '当前套餐暂不可购买',
            }),
          },
        },
        { status: 409 },
      );
    }

    const openOrder = await findOpenOrder(auth.user.id);
    if (openOrder) {
      const existing = await getCheckoutSnapshot(openOrder.id, auth.user.id);
      const existingMetadata = openOrder.metadata && typeof openOrder.metadata === 'object' ? openOrder.metadata : {};
      const samePlan = openOrder.plan_code === planCode;
      const sameChannel = existing?.payment?.channel === channel;
      const sameReturnPath = normalizePaymentReturnPath(existingMetadata.return_path) === returnPath;
      const notExpired = !existing?.payment?.expiresAt || new Date(existing.payment.expiresAt).getTime() > Date.now();
      if (samePlan && sameChannel && sameReturnPath && notExpired && existing?.order.status === 'pending') {
        return NextResponse.json({ data: existing, error: null }, { status: 200 });
      }
      const cancelled = await cancelOpenOrder(openOrder.id, auth.user.id);
      if (cancelled.code === 'BILLING_ORDER_ALREADY_PAID') {
        return NextResponse.json(
          {
            data: cancelled.checkout,
            error: {
              code: 'BILLING_ORDER_ALREADY_PAID',
              message: pickLocale(locale, {
                en: 'An existing order has already been paid',
                'zh-TW': '已有訂單完成付款',
                'zh-CN': '已有订单完成支付',
              }),
            },
          },
          { status: 409 },
        );
      }
    }

    // The channel-facing order number must be the same string that ends up in
    // billing_orders.order_no. Callbacks and queries look the order up by
    // order_no, so two different numbers here made every real payment land on
    // ORDER_NOT_FOUND / PAYMENT_ATTEMPT_NOT_FOUND.
    const businessOrderNo = orderNo();
    const { data: order, error: orderError } = await client
      .from('billing_orders')
      .insert({
        user_id: auth.user.id,
        order_no: businessOrderNo,
        plan_id: plan.id,
        plan_code: plan.plan_code,
        provider: providerName,
        status: 'pending',
        amount: (amountMinor / 100).toFixed(2),
        amount_minor: amountMinor,
        currency: plan.currency,
        credits_granted: credits,
        price_version: plan.version,
        metadata: {
          channel,
          source: 'checkout',
          charge_currency: plan.currency,
          display_currency: plan.display_currency || BILLING_DISPLAY_CURRENCY,
          display_amount_minor: displayAmountMinor,
          return_path: returnPath,
        },
      })
      .select('id,order_no,plan_code,status,amount_minor,currency,credits_granted,created_at,updated_at,paid_at,provider')
      .single();
    if (orderError?.code === '23505') {
      const raced = await findOpenOrder(auth.user.id);
      if (raced) return NextResponse.json({ data: await getCheckoutSnapshot(raced.id, auth.user.id), error: null }, { status: 200 });
    }
    if (orderError || !order) throw new Error(orderError?.message || '订单创建失败');

    let createdMerchantOrderNo: string | null = null;
    try {
      const provider = getBillingProvider(providerName);
      const notifyUrl = providerName === 'wechat' ? process.env.WECHAT_PAY_NOTIFY_URL : process.env.ALIPAY_NOTIFY_URL;
      const expiresAt = paymentExpiryDate(120);
      const payment = await provider.createPaymentSession({
        userId: auth.user.id,
        orderNo: businessOrderNo,
        planCode,
        amountMinor,
        currency: plan.currency as 'CNY' | 'USD',
        channel,
        notifyUrl,
        returnUrl: paymentReturnUrl(returnPath),
        clientIp,
        description: localizedPlanName(plan.name, locale) || planCode,
        expiresAt,
      });
      createdMerchantOrderNo = payment.merchantOrderNo;
      const { error: attemptError } = await client.from('payment_attempts').insert({
        order_id: order.id,
        provider: providerName,
        channel,
        merchant_order_no: payment.merchantOrderNo,
        provider_trade_no: payment.providerTradeNo || null,
        status: payment.status,
        amount_minor: amountMinor,
        currency: plan.currency,
        qr_code: payment.qrCode || null,
        redirect_url: payment.redirectUrl || null,
        expires_at: payment.expiresAt || expiresAt.toISOString(),
      });
      if (attemptError) throw new Error(attemptError.message);
      const checkout = await getCheckoutSnapshot(order.id, auth.user.id);
      return NextResponse.json({ data: checkout, error: null }, { status: 201 });
    } catch (error) {
      if (createdMerchantOrderNo) {
        try { await getBillingProvider(providerName).closePayment({ merchantOrderNo: createdMerchantOrderNo }); } catch { /* best effort */ }
      }
      await client.from('billing_orders').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', order.id).eq('status', 'pending');
      throw error;
    }
  } catch (error) {
    console.error('[Billing] order creation failed:', error instanceof Error ? error.message : error);
    if (error instanceof BillingProviderDisabledError) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'BILLING_PROVIDER_DISABLED',
            message: pickLocale(locale, {
              en: 'This payment channel is not configured yet',
              'zh-TW': '付款管道尚未設定完成',
              'zh-CN': '支付渠道尚未配置完成',
            }),
          },
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'BILLING_ORDER_CREATE_FAILED',
          message: pickLocale(locale, {
            en: 'Failed to create payment order',
            'zh-TW': '建立付款訂單失敗',
            'zh-CN': '创建支付订单失败',
          }),
        },
      },
      { status: 502 },
    );
  }
}
