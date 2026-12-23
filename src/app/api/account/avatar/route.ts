import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import {
  deleteAvatarFileBestEffort,
  detectAvatarMime,
  uploadAvatarFile,
} from '@/lib/avatar-storage';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

const MAX_AVATAR_SIZE = 5 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse(request, locale);

  try {
    const formData = await request.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'AVATAR_FILE_REQUIRED',
            message: pickLocale(locale, {
              en: 'Please select an avatar image',
              'zh-TW': '請選擇頭像檔案',
              'zh-CN': '请选择头像文件',
            }),
          },
        },
        { status: 400 },
      );
    }
    if (file.size === 0 || file.size > MAX_AVATAR_SIZE) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'AVATAR_FILE_TOO_LARGE',
            message: pickLocale(locale, {
              en: 'Avatar image cannot exceed 5MB',
              'zh-TW': '頭像檔案不能超過 5MB',
              'zh-CN': '头像文件不能超过 5MB',
            }),
          },
        },
        { status: 413 },
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const detectedMime = detectAvatarMime(buffer);
    if (!detectedMime) {
      return NextResponse.json(
        {
          data: null,
          error: {
            code: 'AVATAR_FILE_TYPE',
            message: pickLocale(locale, {
              en: 'Only valid JPG, PNG, WebP, or GIF images are supported',
              'zh-TW': '頭像僅支援有效的 JPG、PNG、WebP 或 GIF 圖片',
              'zh-CN': '头像仅支持有效的 JPG、PNG、WebP 或 GIF 图片',
            }),
          },
        },
        { status: 400 },
      );
    }

    const { data: existing } = await auth.client
      .from('profiles')
      .select('avatar_url')
      .eq('id', auth.user.id)
      .maybeSingle();
    const previousAvatarUrl = typeof existing?.avatar_url === 'string' ? existing.avatar_url : null;

    const avatarUrl = await uploadAvatarFile(buffer, auth.user.id, detectedMime);
    const { data, error } = await auth.client
      .from('profiles')
      .upsert({ id: auth.user.id, avatar_url: avatarUrl, updated_at: new Date().toISOString() }, { onConflict: 'id' })
      .select('id,display_name,avatar_url,preferred_region,updated_at')
      .single();
    if (error) {
      await deleteAvatarFileBestEffort(avatarUrl, auth.user.id);
      throw new Error(error.message);
    }

    if (previousAvatarUrl && previousAvatarUrl !== avatarUrl) {
      void deleteAvatarFileBestEffort(previousAvatarUrl, auth.user.id);
    }

    return NextResponse.json({
      data: {
        id: data.id,
        email: auth.user.email || null,
        displayName: data.display_name,
        avatarUrl: data.avatar_url,
        preferredRegion: data.preferred_region || null,
        updatedAt: data.updated_at,
      },
      error: null,
    });
  } catch (error) {
    console.error('[Account] Avatar upload failed:', error);
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'AVATAR_UPLOAD_FAILED',
          message: pickLocale(locale, {
            en: 'Failed to upload avatar. Please try again later.',
            'zh-TW': '頭像上傳失敗，請稍後重試',
            'zh-CN': '头像上传失败，请稍后重试',
          }),
        },
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse(request, locale);

  try {
    const { data: existing } = await auth.client
      .from('profiles')
      .select('avatar_url')
      .eq('id', auth.user.id)
      .maybeSingle();
    const previousAvatarUrl = typeof existing?.avatar_url === 'string' ? existing.avatar_url : null;

    const { data, error } = await auth.client
      .from('profiles')
      .upsert({ id: auth.user.id, avatar_url: null, updated_at: new Date().toISOString() }, { onConflict: 'id' })
      .select('id,display_name,avatar_url,preferred_region,updated_at')
      .single();
    if (error) throw new Error(error.message);

    if (previousAvatarUrl) {
      void deleteAvatarFileBestEffort(previousAvatarUrl, auth.user.id);
    }

    return NextResponse.json({
      data: {
        id: data.id,
        email: auth.user.email || null,
        displayName: data.display_name,
        avatarUrl: null,
        preferredRegion: data.preferred_region || null,
        updatedAt: data.updated_at,
      },
      error: null,
    });
  } catch (error) {
    console.error('[Account] Avatar delete failed:', error);
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'AVATAR_DELETE_FAILED',
          message: pickLocale(locale, {
            en: 'Failed to remove avatar. Please try again later.',
            'zh-TW': '移除頭像失敗，請稍後重試',
            'zh-CN': '移除头像失败，请稍后重试',
          }),
        },
      },
      { status: 500 },
    );
  }
}
