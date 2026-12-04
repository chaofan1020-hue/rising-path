/**
 * Logo 候选提取与图片校验（纯函数，无网络）。
 *
 * 为什么不直接调 favicon.im / google s2 在渲染时取图：那是把可用性押在别人
 * 身上，且 favicon 常常是 32px 的糊图。这里的目标是"从公司自己的站点上拿一张
 * 够用的图，落到我们自己的存储里"，渲染时不再依赖第三方。
 *
 * 优先级：apple-touch-icon（通常是 180px 方图）> icon sizes≥96 > og:image。
 * og:image 常是 1200×630 的分享大图，只接受接近方形的。
 */

export type LogoCandidate = { url: string; kind: 'apple-touch' | 'icon' | 'og' | 'favicon' };

const LINK_TAG = /<link\b[^>]*>/gi;
const ATTR = (tag: string, name: string): string | null => {
  const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = tag.match(re);
  return m ? (m[2] ?? m[3] ?? m[4] ?? null) : null;
};

function relOf(tag: string): string {
  return (ATTR(tag, 'rel') ?? '').toLowerCase();
}

function sizesOf(tag: string): number {
  const raw = ATTR(tag, 'sizes') ?? '';
  const nums = raw
    .split(/\s+/)
    .map((s) => Number.parseInt(s, 10))
    .filter((n) => Number.isFinite(n));
  return nums.length ? Math.max(...nums) : 0;
}

export function extractLogoCandidates(html: string, pageUrl: string): LogoCandidate[] {
  const out: LogoCandidate[] = [];
  const push = (href: string | null, kind: LogoCandidate['kind']) => {
    if (!href) return;
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('data:')) return;
    try {
      out.push({ url: new URL(trimmed, pageUrl).toString(), kind });
    } catch {
      /* 相对路径解析失败就丢弃 */
    }
  };

  const links = html.match(LINK_TAG) ?? [];
  for (const tag of links) {
    const rel = relOf(tag);
    if (rel.includes('apple-touch-icon')) push(ATTR(tag, 'href'), 'apple-touch');
  }
  for (const tag of links) {
    const rel = relOf(tag);
    if (!rel.includes('icon') || rel.includes('apple-touch')) continue;
    if (sizesOf(tag) >= 96) push(ATTR(tag, 'href'), 'icon');
  }
  const og =
    html.match(/<meta[^>]+property=["']og:image["'][^>]*>/i)?.[0] ??
    html.match(/<meta[^>]+content=["'][^"']+["'][^>]+property=["']og:image["'][^>]*>/i)?.[0];
  if (og) push(ATTR(og, 'content'), 'og');

  // 最后兜底：站点自己的 /favicon.ico。很多站首页只有 32px 的 rel=icon，
  // 但 /favicon.ico 里通常打包了 48/64/128 多档，取最大那档还能用。
  try {
    const origin = new URL(pageUrl).origin;
    push(`${origin}/favicon.ico`, 'favicon');
  } catch {
    /* pageUrl 不合法就不加兜底 */
  }

  // 去重，保留优先级顺序
  const seen = new Set<string>();
  return out.filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true)));
}

export type ImageInfo = { mime: string; width: number; height: number; ext: string };

/** 只看文件头，不解码整图。无法识别时返回 null。 */
export function inspectImage(buf: Buffer): ImageInfo | null {
  if (buf.length < 16) return null;
  // ICO：一个文件里打包多档尺寸，取最大那档（0 表示 256）
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) {
    const count = buf.readUInt16LE(4);
    if (count <= 0 || count > 64 || buf.length < 6 + count * 16) {
      return { mime: 'image/x-icon', width: 0, height: 0, ext: 'ico' };
    }
    let best = 0;
    for (let i = 0; i < count; i += 1) {
      const width = buf[6 + i * 16] || 256;
      if (width > best) best = width;
    }
    return { mime: 'image/x-icon', width: best, height: best, ext: 'ico' };
  }
  const svgHead = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (svgHead.startsWith('<svg') || svgHead.startsWith('<?xml')) {
    return { mime: 'image/svg+xml', width: 0, height: 0, ext: 'svg' };
  }
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return {
      mime: 'image/png',
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
      ext: 'png',
    };
  }
  // GIF
  if (buf.subarray(0, 3).toString('ascii') === 'GIF') {
    return { mime: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), ext: 'gif' };
  }
  // WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', width: 0, height: 0, ext: 'webp' };
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: 'image/jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), ext: 'jpg' };
      }
      i += 2 + len;
    }
    return { mime: 'image/jpeg', width: 0, height: 0, ext: 'jpg' };
  }
  return null;
}

/** og:image 通常是横图；方形或接近方形的才当作 logo 用。 */
export function isUsableLogo(info: ImageInfo, kind: LogoCandidate['kind']): boolean {
  if (info.mime === 'image/svg+xml') return kind !== 'og';
  if (kind === 'favicon') {
    // ICO 里最大档低于 48px 就太糊了，宁可用首字母
    return info.width >= 48 && info.width === info.height;
  }
  if (!info.width || !info.height) return kind !== 'og';
  const ratio = info.width / info.height;
  if (kind === 'og') return ratio >= 0.75 && ratio <= 1.35 && info.width >= 120 && info.height >= 120;
  return info.width >= 64 && ratio >= 0.6 && ratio <= 1.7;
}

export function safeSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'company';
}
