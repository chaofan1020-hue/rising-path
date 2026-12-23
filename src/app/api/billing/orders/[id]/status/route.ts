import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { getCheckoutSnapshot } from '@/lib/billing-order-service';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
  const checkout = await getCheckoutSnapshot(Number(id), auth.user.id);
  if (!checkout) {
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'BILLING_ORDER_NOT_FOUND',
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
  return NextResponse.json({ data: checkout, error: null });
}
