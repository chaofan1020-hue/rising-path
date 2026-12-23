import { randomUUID } from 'node:crypto';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const AVATAR_STORAGE_BUCKET = 'risingpath-assets';

export type AllowedAvatarMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

/**
 * Verify image binary magic bytes instead of trusting the client-supplied MIME header.
 * Rejects SVG/HTML/corrupt uploads even when disguised as PNG/JPEG.
 */
export function detectAvatarMime(buffer: Buffer): AllowedAvatarMime | null {
  if (!buffer || buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  const gifSig = buffer.subarray(0, 6).toString('ascii');
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function extensionForType(contentType: AllowedAvatarMime): string {
  switch (contentType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
  }
}

/**
 * Extracts our bucket storage key only if the URL points to this user's own
 * avatars/<userId>/... object in AVATAR_STORAGE_BUCKET. External URLs (e.g. Google OAuth)
 * or other users' keys return null so they are never touched.
 */
export function extractOwnedAvatarKey(avatarUrl: string | null | undefined, userId: string): string | null {
  if (!avatarUrl || !userId) return null;
  try {
    const parsed = new URL(avatarUrl);
    const marker = `/storage/v1/object/public/${AVATAR_STORAGE_BUCKET}/`;
    const idx = parsed.pathname.indexOf(marker);
    if (idx < 0) return null;
    const rawKey = decodeURIComponent(parsed.pathname.slice(idx + marker.length));
    const expectedPrefix = `avatars/${userId}/`;
    if (!rawKey.startsWith(expectedPrefix)) return null;
    const rest = rawKey.slice(expectedPrefix.length);
    if (!rest || rest.includes('/') || rest.includes('..')) return null;
    return rawKey;
  } catch {
    return null;
  }
}

export async function uploadAvatarFile(
  buffer: Buffer,
  userId: string,
  contentType: AllowedAvatarMime,
): Promise<string> {
  const key = `avatars/${userId}/${randomUUID()}.${extensionForType(contentType)}`;
  const storage = getSupabaseClient().storage.from(AVATAR_STORAGE_BUCKET);
  const { error } = await storage.upload(key, buffer, {
    contentType,
    cacheControl: '31536000',
    upsert: false,
  });
  if (error) throw new Error(`Avatar upload failed: ${error.message}`);
  return storage.getPublicUrl(key).data.publicUrl;
}

export async function deleteAvatarFileBestEffort(
  avatarUrl: string | null | undefined,
  userId: string,
): Promise<void> {
  const key = extractOwnedAvatarKey(avatarUrl, userId);
  if (!key) return;
  try {
    const storage = getSupabaseClient().storage.from(AVATAR_STORAGE_BUCKET);
    const { error } = await storage.remove([key]);
    if (error) {
      console.warn('[Account] Old avatar cleanup failed:', { key, message: error.message });
    }
  } catch (err) {
    console.warn('[Account] Old avatar cleanup error:', err);
  }
}
