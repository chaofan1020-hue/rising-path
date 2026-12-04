import assert from 'node:assert/strict';

import { extractLogoCandidates, inspectImage, isUsableLogo } from '../src/lib/logo-candidates';

// 1. 没有 sizes 的 rel=icon（veeva.io / welbehealth 这类）必须被收进来
const html = `<!doctype html><html><head>
<link rel="apple-touch-icon" href="/apple.png">
<link rel="icon" sizes="192x192" href="/icon-192.png">
<link rel="shortcut icon" href="/-/media/touch.png?rev=1&amp;hash=AB">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,PHN2Zy8+">
<link rel="mask-icon" href="/mask.svg">
<link rel="icon" sizes="32x32" href="/icon-32.png">
<link rel="icon" href="/wp-content/uploads/icon.png">
<meta property="og:image" content="https://cdn.example.com/og.png">
<meta name="twitter:image" content="https://cdn.example.com/tw.png">
<link rel="preload" data-href="/nope.png" as="image">
</head></html>`;

const candidates = extractLogoCandidates(html, 'https://example.com/company/');
assert.deepEqual(
  candidates.map((c) => [c.kind, c.url]),
  [
    ['apple-touch', 'https://example.com/apple.png'],
    ['icon', 'https://example.com/icon-192.png'],
    ['icon', 'https://example.com/-/media/touch.png?rev=1&hash=AB'],
    ['icon', 'https://example.com/wp-content/uploads/icon.png'],
    ['og', 'https://cdn.example.com/og.png'],
    ['favicon', 'https://example.com/favicon.ico'],
  ],
);

// 2. data: 与 32px 显式声明都被丢弃；无 sizes 的保留
assert.equal(candidates.some((c) => c.url.includes('data:')), false);
assert.equal(candidates.some((c) => c.url.includes('icon-32.png')), false);
assert.equal(candidates.some((c) => c.url.includes('mask.svg')), false);
assert.equal(candidates.some((c) => c.url.includes('nope.png')), false);

// 3. 去重：同一个 URL 只出现一次
const dup = extractLogoCandidates(
  '<link rel="icon" href="/i.png"><link rel="shortcut icon" href="/i.png">',
  'https://example.com/',
);
assert.deepEqual(dup.map((c) => c.url), ['https://example.com/i.png', 'https://example.com/favicon.ico']);

// 4. 尺寸门槛：ICO 最大档 ≥48 可用，PNG icon ≥64，og 必须近方形
const ico = (width: number) => {
  const buf = Buffer.alloc(6 + 16);
  buf.writeUInt16LE(1, 2);
  buf.writeUInt16LE(1, 4);
  buf[6] = width === 256 ? 0 : width;
  return inspectImage(buf);
};
assert.equal(isUsableLogo(ico(48)!, 'icon'), true);
assert.equal(isUsableLogo(ico(32)!, 'icon'), false);
assert.equal(isUsableLogo(ico(48)!, 'favicon'), true);
assert.equal(isUsableLogo({ mime: 'image/png', width: 180, height: 180, ext: 'png' }, 'apple-touch'), true);
assert.equal(isUsableLogo({ mime: 'image/png', width: 48, height: 48, ext: 'png' }, 'icon'), false);
assert.equal(isUsableLogo({ mime: 'image/svg+xml', width: 0, height: 0, ext: 'svg' }, 'icon'), true);
assert.equal(isUsableLogo({ mime: 'image/png', width: 1200, height: 630, ext: 'png' }, 'og'), false);

console.log('logo candidate tests passed');
