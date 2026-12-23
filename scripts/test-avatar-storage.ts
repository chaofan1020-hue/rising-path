import assert from 'node:assert/strict';
import {
  AVATAR_STORAGE_BUCKET,
  detectAvatarMime,
  extractOwnedAvatarKey,
} from '../src/lib/avatar-storage';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

console.log('Running avatar-storage unit checks...');

check('detects valid JPEG magic bytes', () => {
  const buf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  assert.equal(detectAvatarMime(buf), 'image/jpeg');
});

check('detects valid PNG magic bytes', () => {
  const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  assert.equal(detectAvatarMime(buf), 'image/png');
});

check('detects valid WebP magic bytes', () => {
  const buf = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WEBP', 'ascii'),
  ]);
  assert.equal(detectAvatarMime(buf), 'image/webp');
});

check('detects valid GIF89a magic bytes', () => {
  const buf = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00', 'binary');
  assert.equal(detectAvatarMime(buf), 'image/gif');
});

check('rejects SVG / HTML / empty / short buffers', () => {
  assert.equal(detectAvatarMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(detectAvatarMime(Buffer.from('<html><script>alert(1)</script></html>')), null);
  assert.equal(detectAvatarMime(Buffer.alloc(0)), null);
  assert.equal(detectAvatarMime(Buffer.from([0xff, 0xd8, 0xff])), null);
});

check('extractOwnedAvatarKey matches only own bucket & userId prefix', () => {
  const uid = '11111111-2222-3333-4444-555555555555';
  const ownUrl = `https://supabase.liorvix.com/storage/v1/object/public/${AVATAR_STORAGE_BUCKET}/avatars/${uid}/abc-123.webp`;
  assert.equal(extractOwnedAvatarKey(ownUrl, uid), `avatars/${uid}/abc-123.webp`);

  // Another user's avatar must not match
  const otherUrl = `https://supabase.liorvix.com/storage/v1/object/public/${AVATAR_STORAGE_BUCKET}/avatars/other-user/abc-123.webp`;
  assert.equal(extractOwnedAvatarKey(otherUrl, uid), null);

  // External Google OAuth avatar must not match
  assert.equal(extractOwnedAvatarKey('https://lh3.googleusercontent.com/a/photo.jpg', uid), null);

  // Path traversal attempt must not match
  const traversal = `https://supabase.liorvix.com/storage/v1/object/public/${AVATAR_STORAGE_BUCKET}/avatars/${uid}/..%2Fother%2Ffile.png`;
  assert.equal(extractOwnedAvatarKey(traversal, uid), null);
});

console.log(`All ${passed} avatar-storage checks passed.`);
