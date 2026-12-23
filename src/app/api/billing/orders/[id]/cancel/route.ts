import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { cancelOpenOrder } from '@/lib/billing-order-service';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const locale = resolveRequestLocale(request);
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse(request, locale);
  const { id } = await params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'INVALID_ORDER_ID',
          message: pickLocale(locale, {
            en: 'Invalid order ID',
            'zh-TW': '訂單 ID 無效',
            'zh-CN': '订单 ID 无效',
          }),
        },
      },
      { status: 400 },
    );
  }
  const result = await cancelOpenOrder(Number(id), auth.user.id);
  if (result.code === 'BILLING_ORDER_NOT_FOUND') {
    return NextResponse.json(
      {
        data: null,
        error: {
          code: result.code,
          message: pickLocale(locale, {
            en: 'Order not found',
            'zh-TW': '訂單不存在',
            'zh-CN': '订单不存在',
          }),
        },
      },
      { status: 404 },
    );
  }
  if (result.code === 'BILLING_ORDER_ALREADY_PAID') {
    return NextResponse.json(
      {
        data: result.checkout,
        error: {
          code: result.code,
          message: pickLocale(locale, {
            en: 'Order is already paid; credits will be added automatically',
            'zh-TW': '訂單已付款，積分將自動入帳',
            'zh-CN': '订单已支付，积分将自动到账',
          }),
        },
      },
      { status: 409 },
    );
  }
  if (result.code !== 'CANCELLED') {
    return NextResponse.json(
      {
        data: result.checkout,
        error: {
          code: result.code,
          message: pickLocale(locale, {
            en: 'This order cannot be cancelled',
            'zh-TW': '目前訂單無法取消',
            'zh-CN': '当前订单不能取消',
          }),
        },
      },
      { status: 409 },
    );
  }
  return NextResponse.json({ data: result.checkout, error: null });
}
