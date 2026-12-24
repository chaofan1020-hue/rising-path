import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { createTextProviderClient } from '@/lib/ai/text-provider';
import { consumeTrackedTextStream } from '@/lib/ai-usage';
import { creditResponse, withCreditCharge } from '@/lib/credits';
import { extractFirstJsonObject } from '@/lib/json-extract';

export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse();
    const rateLimit = await consumeAuthRateLimit(`ai-translate:user:${auth.user.id}`, 10, 600, 600);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: '翻译请求过于频繁，请稍后再试' },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 30)) } },
      );
    }
    const { resumeData, targetLanguage } = await request.json();

    if (!resumeData || typeof resumeData !== 'object') {
      return NextResponse.json({ error: '简历数据不能为空' }, { status: 400 });
    }
    const serializedResume = JSON.stringify(resumeData, null, 2);
    if (serializedResume.length > 40_000) {
      return NextResponse.json({ error: '简历内容过长，超出单次翻译限制' }, { status: 413 });
    }

    const llmClient = createTextProviderClient({ requestHeaders: request.headers });

    const prompt = `请将以下简历数据翻译成${targetLanguage === 'english' ? '英文' : '中文'}。

简历数据（JSON格式）：
${serializedResume}

要求：
1. 保持JSON结构完全不变
2. 将所有内容翻译成${targetLanguage === 'english' ? '英文' : '中文'}
3. 专业术语保持准确（如技术名词可保留英文原文）
4. 公司名称、学校名称如果是知名机构，保持原语言或使用官方英文名
5. 只返回翻译后的JSON，不要其他说明文字

请返回翻译后的JSON数据。`;

    const translatedData = await withCreditCharge(
      {
        userId: auth.user.id,
        metric: 'resume_translate',
        reason: targetLanguage === 'english' ? '简历翻译（英文）' : '简历翻译（中文）',
        metadata: { target_language: targetLanguage === 'english' ? 'en' : 'zh' },
      },
      async () => {
        const generated = await consumeTrackedTextStream(llmClient, [
          {
            role: 'system',
            content: '你是一个专业的简历翻译专家，擅长在中文和英文之间翻译简历内容。请始终以有效的JSON格式输出。',
          },
          { role: 'user', content: prompt },
        ], { temperature: 0.3 }, {
          userId: auth.user.id,
          feature: 'resume_translate',
          metadata: { target_language: targetLanguage === 'english' ? 'en' : 'zh' },
        }, () => undefined);

        const parsed = extractFirstJsonObject(generated.content);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('TRANSLATE_INVALID_JSON');
        }
        return parsed;
      },
    );

    return NextResponse.json({ resume_data: translatedData });
  } catch (error) {
    console.error('Translation error:', error);
    const creditErr = creditResponse(error);
    if (creditErr) return creditErr;
    return NextResponse.json(
      { error: '翻译失败，请重试' },
      { status: 500 },
    );
  }
}
