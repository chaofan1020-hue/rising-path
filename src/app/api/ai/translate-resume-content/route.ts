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
    const client = auth.client;
    const { resumeId, content, userInfo } = await request.json();

    if (!resumeId || typeof content !== 'string' || !content.trim()) {
      return NextResponse.json({ error: '简历ID和内容不能为空' }, { status: 400 });
    }
    if (content.length > 30_000) {
      return NextResponse.json({ error: '简历内容过长，超出单次翻译限制' }, { status: 413 });
    }
    const serializedUserInfo = JSON.stringify(userInfo ?? {}, null, 2);
    if (serializedUserInfo.length > 15_000) {
      return NextResponse.json({ error: '用户信息过长，超出单次翻译限制' }, { status: 413 });
    }

    const chineseChars = (content.match(/[\u4e00-\u9fa5]/g) || []).length;
    const isChinese = chineseChars > content.length * 0.1;
    const targetLanguage = isChinese ? 'english' : 'chinese';

    const llmClient = createTextProviderClient({ requestHeaders: request.headers });

    const prompt = `请将以下简历内容翻译成${targetLanguage === 'english' ? '英文' : '中文'}。

原简历内容：
${content}

用户信息（JSON格式）：
${serializedUserInfo}

要求：
1. 翻译所有文本内容为${targetLanguage === 'english' ? '英文' : '中文'}
2. 专业术语可保留原语言（如技术名词Python、React等）
3. 公司名称、学校名称如果是知名机构，使用官方翻译或保持原语言
4. 返回JSON格式，包含 translated_content 和 user_info 两个字段
5. user_info 结构保持不变，只翻译其中的文本值

返回格式：
{
  "translated_content": "翻译后的完整简历内容",
  "user_info": {
    "name": "翻译后的姓名",
    "email": "邮箱（不变）",
    "phone": "电话（不变）",
    "education": ["翻译后的教育经历"],
    "experience": ["翻译后的工作经历"],
    "skills": ["翻译后的技能"]
  }
}

只返回JSON，不要其他说明文字。`;

    const { translatedContent, translatedUserInfo } = await withCreditCharge(
      {
        userId: auth.user.id,
        metric: 'resume_translate',
        bizType: 'resume',
        bizId: resumeId,
        reason: targetLanguage === 'english' ? '简历翻译（英文）' : '简历翻译（中文）',
        metadata: { resume_id: resumeId, target_language: targetLanguage === 'english' ? 'en' : 'zh' },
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
          feature: 'resume_translate_content',
          resumeId,
          metadata: { target_language: targetLanguage === 'english' ? 'en' : 'zh' },
        }, () => undefined);

        const parsed = extractFirstJsonObject(generated.content);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('TRANSLATE_INVALID_JSON');
        }
        const translatedData = parsed as { translated_content?: unknown; user_info?: unknown };
        if (typeof translatedData.translated_content !== 'string' || !translatedData.translated_content.trim()) {
          throw new Error('TRANSLATE_INVALID_JSON');
        }
        const nextContent = translatedData.translated_content;
        const nextUserInfo = translatedData.user_info ?? userInfo;

        const { error: updateError } = await client
          .from('resumes')
          .update({
            parsed_content: nextContent,
            user_info: nextUserInfo,
          })
          .eq('id', resumeId)
          .eq('user_id', auth.user.id);

        if (updateError) {
          throw new Error(`TRANSLATE_SAVE_FAILED:${updateError.message}`);
        }

        return { translatedContent: nextContent, translatedUserInfo: nextUserInfo };
      },
    );

    return NextResponse.json({
      resume: {
        parsed_content: translatedContent,
        user_info: translatedUserInfo,
      },
    });
  } catch (error) {
    console.error('Translation error:', error);
    const creditErr = creditResponse(error);
    if (creditErr) return creditErr;
    if (error instanceof Error && error.message === 'TRANSLATE_INVALID_JSON') {
      return NextResponse.json({ error: '翻译结果格式无效，请重试' }, { status: 502 });
    }
    return NextResponse.json(
      { error: '翻译失败' },
      { status: 500 },
    );
  }
}
