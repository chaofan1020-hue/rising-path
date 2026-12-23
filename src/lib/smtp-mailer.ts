import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  fromEmail: string;
  fromName: string;
}

export interface SmtpAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface SendMailInput {
  to: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: SmtpAttachment[];
  timeoutMs?: number;
}

export interface SmtpReadiness {
  ready: boolean;
  host: string | null;
  port: number;
  fromEmail: string | null;
  fromName: string;
  missing: string[];
}

export function readSmtpConfigFromEnv(env: Record<string, string | undefined> = process.env): SmtpConfig {
  const host = (env.SMTP_HOST || '').trim();
  const portNum = Number(env.SMTP_PORT || '587');
  const port = Number.isInteger(portNum) && portNum > 0 && portNum <= 65535 ? portNum : 587;
  const user = (env.SMTP_USER || '').trim();
  const pass = env.SMTP_PASS || '';
  const fromEmail = (env.SMTP_FROM_EMAIL || env.SMTP_ADMIN_EMAIL || '').trim();
  const fromName = (env.SMTP_FROM_NAME || env.SMTP_SENDER_NAME || 'Liorvix').trim() || 'Liorvix';
  return { host, port, user, pass, fromEmail, fromName };
}

export function getSmtpReadiness(env: Record<string, string | undefined> = process.env): SmtpReadiness {
  const cfg = readSmtpConfigFromEnv(env);
  const missing: string[] = [];
  if (!cfg.host) missing.push('SMTP_HOST');
  if (!cfg.fromEmail) missing.push('SMTP_ADMIN_EMAIL');
  if (cfg.user && !cfg.pass) missing.push('SMTP_PASS');
  return {
    ready: missing.length === 0,
    host: cfg.host || null,
    port: cfg.port,
    fromEmail: cfg.fromEmail || null,
    fromName: cfg.fromName,
    missing,
  };
}

function encodeMimeWord(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function wrapBase64(buf: Buffer): string {
  const raw = buf.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < raw.length; i += 76) {
    lines.push(raw.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function dotStuff(mime: string): string {
  return mime.replace(/\r?\n/g, '\r\n').replace(/(^|\r\n)\./g, '$1..');
}

export function buildMimeMessage(
  cfg: Pick<SmtpConfig, 'fromEmail' | 'fromName'>,
  input: SendMailInput,
): string {
  const domain = cfg.fromEmail.split('@')[1] || 'liorvix.com';
  const msgId = `<${Date.now()}.${crypto.randomBytes(8).toString('hex')}@${domain}>`;
  const fromHeader = `${encodeMimeWord(sanitizeHeaderValue(cfg.fromName))} <${sanitizeHeaderValue(cfg.fromEmail)}>`;
  const toHeader = input.to.map((addr) => sanitizeHeaderValue(addr)).join(', ');
  const subjectHeader = encodeMimeWord(sanitizeHeaderValue(input.subject));
  const dateHeader = new Date().toUTCString();

  const mixedBoundary = `----=_LrxMix_${crypto.randomBytes(12).toString('hex')}`;
  const altBoundary = `----=_LrxAlt_${crypto.randomBytes(12).toString('hex')}`;
  const attachments = input.attachments || [];

  const headers = [
    `From: ${fromHeader}`,
    `To: ${toHeader}`,
    `Subject: ${subjectHeader}`,
    `Date: ${dateHeader}`,
    `Message-ID: ${msgId}`,
    'MIME-Version: 1.0',
  ];

  const textPart = [
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(input.text, 'utf8')),
  ].join('\r\n');

  const bodyBlock = input.html
    ? [
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        '',
        `--${altBoundary}`,
        textPart,
        `--${altBoundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(Buffer.from(input.html, 'utf8')),
        `--${altBoundary}--`,
      ].join('\r\n')
    : textPart;

  if (attachments.length === 0) {
    return `${headers.join('\r\n')}\r\n${bodyBlock}\r\n`;
  }

  const parts: string[] = [`--${mixedBoundary}\r\n${bodyBlock}`];
  for (const att of attachments) {
    const safeName = sanitizeHeaderValue(att.filename);
    const encodedAscii = encodeMimeWord(safeName);
    const encodedRfc2231 = encodeURIComponent(safeName).replace(/['()*]/g, (c) =>
      `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    parts.push(
      [
        `--${mixedBoundary}`,
        `Content-Type: ${att.contentType}; name="${encodedAscii}"`,
        `Content-Disposition: attachment; filename="${encodedAscii}"; filename*=UTF-8''${encodedRfc2231}`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(att.content),
      ].join('\r\n'),
    );
  }
  parts.push(`--${mixedBoundary}--`);

  return `${headers.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${mixedBoundary}"\r\n\r\n${parts.join('\r\n')}\r\n`;
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

class SmtpConnection {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = '';
  private pending: {
    resolve: (res: SmtpResponse) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private lines: string[] = [];
  private closedError: Error | null = null;

  constructor(socket: net.Socket | tls.TLSSocket, private readonly timeoutMs: number) {
    this.socket = socket;
    this.bindSocket(socket);
  }

  private bindSocket(sock: net.Socket | tls.TLSSocket): void {
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => this.onData(chunk));
    sock.on('error', (err: Error) => this.failAll(err));
    sock.on('close', () => this.failAll(new Error('SMTP connection closed unexpectedly')));
  }

  private failAll(err: Error): void {
    if (!this.closedError) this.closedError = err;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      clearTimeout(p.timer);
      p.reject(err);
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx = this.buffer.indexOf('\r\n');
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      this.lines.push(line);
      if (/^\d{3} /.test(line) && this.pending) {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        const captured = this.lines;
        this.lines = [];
        p.resolve({ code: Number(line.slice(0, 3)), lines: captured });
      }
      idx = this.buffer.indexOf('\r\n');
    }
  }

  readResponse(): Promise<SmtpResponse> {
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending) {
          this.pending = null;
          reject(new Error(`SMTP response timeout after ${this.timeoutMs}ms`));
        }
      }, this.timeoutMs);
      this.pending = { resolve, reject, timer };
    });
  }

  async command(cmd: string, expectedCodes: number[]): Promise<SmtpResponse> {
    const respPromise = this.readResponse();
    this.socket.write(`${cmd}\r\n`);
    const resp = await respPromise;
    if (!expectedCodes.includes(resp.code)) {
      throw new Error(`SMTP error ${resp.code}: ${resp.lines.join(' | ')}`);
    }
    return resp;
  }

  async upgradeStartTls(servername: string): Promise<void> {
    const raw = this.socket;
    raw.removeAllListeners('data');
    raw.removeAllListeners('error');
    raw.removeAllListeners('close');
    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const sock = tls.connect({ socket: raw, servername, rejectUnauthorized: true }, () => resolve(sock));
      sock.once('error', reject);
    });
    this.socket = tlsSocket;
    this.buffer = '';
    this.lines = [];
    this.bindSocket(tlsSocket);
  }

  async sendData(mime: string): Promise<SmtpResponse> {
    const respPromise = this.readResponse();
    const payload = `${dotStuff(mime)}\r\n.\r\n`;
    await new Promise<void>((resolve, reject) => {
      this.socket.write(payload, 'utf8', (err) => (err ? reject(err) : resolve()));
    });
    const resp = await respPromise;
    if (resp.code !== 250) {
      throw new Error(`SMTP DATA rejected (${resp.code}): ${resp.lines.join(' | ')}`);
    }
    return resp;
  }

  close(): void {
    try {
      this.socket.end();
      this.socket.destroy();
    } catch {
      // ignore close errors
    }
  }
}

export async function sendSmtpMail(
  input: SendMailInput,
  overrideConfig?: SmtpConfig,
): Promise<{ accepted: string[]; response: string }> {
  const cfg = overrideConfig || readSmtpConfigFromEnv();
  if (!cfg.host || !cfg.fromEmail) {
    throw new Error('SMTP 未配置完整（缺少 SMTP_HOST 或 SMTP_ADMIN_EMAIL）');
  }
  const recipients = Array.from(new Set(input.to.map((e) => e.trim()).filter(Boolean)));
  if (recipients.length === 0) {
    throw new Error('收件人列表为空');
  }

  const timeoutMs = input.timeoutMs ?? 45_000;
  const socket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`SMTP connect timeout (${cfg.host}:${cfg.port})`)), timeoutMs);
    const done = (sock: net.Socket | tls.TLSSocket) => {
      clearTimeout(timer);
      resolve(sock);
    };
    const fail = (err: Error) => {
      clearTimeout(timer);
      reject(err);
    };
    if (cfg.port === 465) {
      const sock = tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, () => done(sock));
      sock.once('error', fail);
    } else {
      const sock = net.connect({ host: cfg.host, port: cfg.port }, () => done(sock));
      sock.once('error', fail);
    }
  });

  const conn = new SmtpConnection(socket, timeoutMs);
  const heloHost = cfg.fromEmail.split('@')[1] || 'liorvix.com';

  try {
    const greeting = await conn.readResponse();
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting failed (${greeting.code}): ${greeting.lines.join(' | ')}`);
    }

    let ehlo = await conn.command(`EHLO ${heloHost}`, [250]);
    const supportsStartTls = ehlo.lines.some((line) => /STARTTLS/i.test(line));
    if (cfg.port !== 465 && supportsStartTls) {
      await conn.command('STARTTLS', [220]);
      await conn.upgradeStartTls(cfg.host);
      ehlo = await conn.command(`EHLO ${heloHost}`, [250]);
    }

    if (cfg.user) {
      const caps = ehlo.lines.join('\n').toUpperCase();
      if (caps.includes('AUTH') && caps.includes('PLAIN')) {
        const token = Buffer.from(`\u0000${cfg.user}\u0000${cfg.pass}`, 'utf8').toString('base64');
        await conn.command(`AUTH PLAIN ${token}`, [235]);
      } else {
        await conn.command('AUTH LOGIN', [334]);
        await conn.command(Buffer.from(cfg.user, 'utf8').toString('base64'), [334]);
        await conn.command(Buffer.from(cfg.pass, 'utf8').toString('base64'), [235]);
      }
    }

    await conn.command(`MAIL FROM:<${sanitizeHeaderValue(cfg.fromEmail)}>`, [250]);
    for (const rcpt of recipients) {
      await conn.command(`RCPT TO:<${sanitizeHeaderValue(rcpt)}>`, [250, 251]);
    }
    await conn.command('DATA', [354]);
    const mime = buildMimeMessage(cfg, { ...input, to: recipients });
    const dataResp = await conn.sendData(mime);
    try {
      await conn.command('QUIT', [221]);
    } catch {
      // ignore QUIT failures after DATA accepted
    }
    return { accepted: recipients, response: dataResp.lines.join(' | ') };
  } finally {
    conn.close();
  }
}
