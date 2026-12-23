import ExcelJS from 'exceljs';
import { EMPLOYMENT_KIND_CODES } from '@/lib/job-employment-kind';

export type DailyReportWindowMode = 'rolling_24h' | 'prev_day_bj';

export const DAILY_REPORT_CONTINENT_OPTIONS = [
  { code: 'north_america', label: '北美' },
  { code: 'europe', label: '欧洲' },
  { code: 'asia', label: '亚洲' },
  { code: 'oceania', label: '澳洲/大洋洲' },
  { code: 'south_america', label: '南美' },
  { code: 'africa', label: '非洲' },
] as const;

export type DailyReportContinentCode = (typeof DAILY_REPORT_CONTINENT_OPTIONS)[number]['code'];

const VALID_CONTINENTS = new Set<string>(DAILY_REPORT_CONTINENT_OPTIONS.map((o) => o.code));
const VALID_EMPLOYMENT_KINDS = new Set<string>(EMPLOYMENT_KIND_CODES);

export interface DailyJobReportConfig {
  enabled: boolean;
  recipients: string[];
  sendTimeBj: string; // HH:MM (UTC+8)
  windowMode: DailyReportWindowMode;
  continents: string[];
  employmentKinds: string[];
  maxAttachmentMb: number;
  updatedBy: string | null;
  updatedAt: string | null;
}

export const DEFAULT_DAILY_JOB_REPORT_CONFIG: DailyJobReportConfig = {
  enabled: false,
  recipients: [],
  sendTimeBj: '09:30',
  windowMode: 'rolling_24h',
  continents: [],
  employmentKinds: [],
  maxAttachmentMb: 8,
  updatedBy: null,
  updatedAt: null,
};

export interface DailyReportJobRow {
  id: number;
  company: string | null;
  title: string | null;
  employment_kind: string | null;
  job_type: string | null;
  direction: string | null;
  job_function: string | null;
  region: string | null;
  country_code: string | null;
  continent: string | null;
  city: string | null;
  workplace_type: string | null;
  experience_text: string | null;
  experience_requirement: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  salary_range: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: string | null;
  sponsorship: string | null;
  valid_through: string | null;
  posted_at: string | null;
  created_at: string | null;
  apply_url: string | null;
  job_url: string | null;
  source_url: string | null;
}

const BJ_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseSendTimeBj(sendTimeBj: string): { hour: number; minute: number } {
  const m = TIME_RE.exec(sendTimeBj.trim());
  if (!m) throw new Error('发送时间格式无效，需为 HH:MM（00:00–23:59）');
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function normalizeDailyJobReportConfig(
  input: Partial<DailyJobReportConfig>,
  base: DailyJobReportConfig = DEFAULT_DAILY_JOB_REPORT_CONFIG,
): Omit<DailyJobReportConfig, 'updatedBy' | 'updatedAt'> {
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : base.enabled;
  const sendTimeBj = typeof input.sendTimeBj === 'string' ? input.sendTimeBj.trim() : base.sendTimeBj;
  parseSendTimeBj(sendTimeBj);

  const windowMode: DailyReportWindowMode =
    input.windowMode === 'prev_day_bj' || input.windowMode === 'rolling_24h'
      ? input.windowMode
      : base.windowMode;

  const rawRecipients = Array.isArray(input.recipients) ? input.recipients : base.recipients;
  const recipients: string[] = [];
  const seen = new Set<string>();
  for (const item of rawRecipients) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!clean) continue;
    if (!EMAIL_RE.test(clean)) {
      throw new Error(`收件人邮箱格式无效：${item.trim()}`);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      recipients.push(clean);
    }
  }
  if (recipients.length > 30) {
    throw new Error('收件人邮箱最多配置 30 个');
  }

  const rawContinents = Array.isArray(input.continents) ? input.continents : base.continents;
  const continents = Array.from(
    new Set(rawContinents.filter((c): c is string => typeof c === 'string' && VALID_CONTINENTS.has(c))),
  );

  const rawKinds = Array.isArray(input.employmentKinds) ? input.employmentKinds : base.employmentKinds;
  const employmentKinds = Array.from(
    new Set(rawKinds.filter((k): k is string => typeof k === 'string' && VALID_EMPLOYMENT_KINDS.has(k))),
  );

  const maxAttachmentMbRaw =
    typeof input.maxAttachmentMb === 'number' && Number.isFinite(input.maxAttachmentMb)
      ? input.maxAttachmentMb
      : base.maxAttachmentMb;
  const maxAttachmentMb = Math.min(25, Math.max(1, Math.round(maxAttachmentMbRaw * 100) / 100));

  return { enabled, recipients, sendTimeBj, windowMode, continents, employmentKinds, maxAttachmentMb };
}

export function getBeijingDateString(date: Date): string {
  const bj = new Date(date.getTime() + BJ_OFFSET_MS);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatBeijingDateTime(isoOrDate: string | Date | null | undefined): string {
  if (!isoOrDate) return '—';
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '—';
  const bj = new Date(d.getTime() + BJ_OFFSET_MS);
  const y = bj.getUTCFullYear();
  const mo = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const da = String(bj.getUTCDate()).padStart(2, '0');
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mm = String(bj.getUTCMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${hh}:${mm}`;
}

export function formatBeijingDateOnly(isoOrDate: string | Date | null | undefined): string {
  if (!isoOrDate) return '—';
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '—';
  return getBeijingDateString(d);
}

/**
 * 将北京时间某日 HH:MM 转为精确 UTC Date。
 */
export function beijingDateTimeToUtc(dateBj: string, hour: number, minute: number): Date {
  const [y, m, d] = dateBj.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hour, minute, 0, 0) - BJ_OFFSET_MS);
}

export interface ReportWindow {
  reportDateBj: string;
  windowStart: Date;
  windowEnd: Date;
  windowMode: DailyReportWindowMode;
}

/**
 * 计算报表统计窗口：
 * - rolling_24h: [end - 24h, end)（定时触发时锚定当日 sendTimeBj，手动/预览时锚定 now）
 * - prev_day_bj: [昨日 00:00 北京时间, 今日 00:00 北京时间)
 */
export function computeReportWindow(
  now: Date,
  sendTimeBj: string,
  windowMode: DailyReportWindowMode,
  anchorToScheduledMinute = false,
): ReportWindow {
  const todayBj = getBeijingDateString(now);
  if (windowMode === 'prev_day_bj') {
    const todayMidnightUtc = beijingDateTimeToUtc(todayBj, 0, 0);
    return {
      reportDateBj: todayBj,
      windowStart: new Date(todayMidnightUtc.getTime() - DAY_MS),
      windowEnd: todayMidnightUtc,
      windowMode,
    };
  }

  let end = new Date(now.getTime());
  if (anchorToScheduledMinute) {
    const { hour, minute } = parseSendTimeBj(sendTimeBj);
    end = beijingDateTimeToUtc(todayBj, hour, minute);
  }
  return {
    reportDateBj: todayBj,
    windowStart: new Date(end.getTime() - DAY_MS),
    windowEnd: end,
    windowMode,
  };
}

/**
 * 计算精准单次定时器的下一次触发时刻（UTC Date）与延迟毫秒数。
 * - 若今天尚未到设定时间：返回今天设定时刻。
 * - 若今天已过设定时间但在 graceMinutes（默认 30 分钟）补发窗内且今天尚未执行：返回立即触发（delayMs = 0）。
 * - 否则返回明天设定时刻。
 */
export function computeNextScheduledRun(
  now: Date,
  sendTimeBj: string,
  alreadyRanTodayBj: boolean,
  graceMinutes = 30,
): { nextRunAt: Date; delayMs: number; reportDateBj: string; isCatchup: boolean } {
  const { hour, minute } = parseSendTimeBj(sendTimeBj);
  const todayBj = getBeijingDateString(now);
  const todayTarget = beijingDateTimeToUtc(todayBj, hour, minute);
  const diffMs = todayTarget.getTime() - now.getTime();

  if (!alreadyRanTodayBj && diffMs >= 0) {
    return { nextRunAt: todayTarget, delayMs: diffMs, reportDateBj: todayBj, isCatchup: false };
  }

  if (!alreadyRanTodayBj && diffMs < 0 && Math.abs(diffMs) <= graceMinutes * 60_000) {
    return { nextRunAt: now, delayMs: 0, reportDateBj: todayBj, isCatchup: true };
  }

  const tomorrowDate = new Date(todayTarget.getTime() + DAY_MS);
  const tomorrowBj = getBeijingDateString(tomorrowDate);
  const tomorrowTarget = beijingDateTimeToUtc(tomorrowBj, hour, minute);
  return {
    nextRunAt: tomorrowTarget,
    delayMs: Math.max(1_000, tomorrowTarget.getTime() - now.getTime()),
    reportDateBj: tomorrowBj,
    isCatchup: false,
  };
}

function safeCellText(value: string | null | undefined): string {
  const clean = (value || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '—';
  // Prevent spreadsheet formula injection for untrusted strings
  if (/^[=@]/.test(clean)) return `'${clean}`;
  return clean;
}

function formatWorkplace(raw: string | null | undefined): string {
  const v = (raw || '').trim().toLowerCase();
  if (!v) return '—';
  if (v === 'remote') return '远程';
  if (v === 'hybrid') return '混合';
  if (v === 'onsite' || v === 'on-site' || v === 'on_site') return '现场';
  return safeCellText(raw);
}

function formatExperience(row: DailyReportJobRow): string {
  if (row.experience_text?.trim()) return safeCellText(row.experience_text);
  if (row.experience_requirement?.trim()) return safeCellText(row.experience_requirement);
  if (row.experience_min_years != null || row.experience_max_years != null) {
    const min = row.experience_min_years;
    const max = row.experience_max_years;
    if (min != null && max != null) return min === max ? `${min} 年` : `${min}–${max} 年`;
    if (min != null) return `${min}+ 年`;
    if (max != null) return `≤${max} 年`;
  }
  return '—';
}

function formatSalary(row: DailyReportJobRow): string {
  if (row.salary_range?.trim()) return safeCellText(row.salary_range);
  if (row.salary_min != null || row.salary_max != null) {
    const cur = (row.salary_currency || '').trim().toUpperCase();
    const period = row.salary_period ? `/${row.salary_period}` : '';
    const min = row.salary_min != null ? row.salary_min.toLocaleString('en-US') : '';
    const max = row.salary_max != null ? row.salary_max.toLocaleString('en-US') : '';
    const range = min && max ? `${min} - ${max}` : min || max;
    return `${cur ? `${cur} ` : ''}${range}${period}`.trim();
  }
  return '—';
}

function formatSponsor(raw: string | null | undefined): string {
  const v = (raw || '').trim().toLowerCase();
  if (!v || v === 'unknown') return '未公开';
  if (v === 'yes' || v === 'true' || v === 'available' || v === 'supported') return '支持';
  if (v === 'no' || v === 'false' || v === 'unavailable' || v === 'not_available') return '不支持';
  return safeCellText(raw);
}

function pickDirectUrl(row: DailyReportJobRow): string {
  const raw = (row.apply_url || row.job_url || row.source_url || '').trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  return '';
}

export const DAILY_REPORT_COLUMNS = [
  { header: '公司', key: 'company', width: 24 },
  { header: '岗位名称', key: 'title', width: 38 },
  { header: '岗位类型', key: 'kind', width: 12 },
  { header: '方向', key: 'direction', width: 18 },
  { header: '国家/地区', key: 'region', width: 22 },
  { header: '城市', key: 'city', width: 18 },
  { header: '工作模式', key: 'workplace', width: 11 },
  { header: '经验要求', key: 'experience', width: 16 },
  { header: '薪资范围', key: 'salary', width: 22 },
  { header: 'Sponsor', key: 'sponsor', width: 11 },
  { header: '截止日期', key: 'deadline', width: 13 },
  { header: '发布时间', key: 'postedAt', width: 18 },
  { header: '入库时间', key: 'createdAt', width: 18 },
  { header: '直投链接', key: 'url', width: 46 },
] as const;

export async function buildDailyJobsWorkbook(
  rows: DailyReportJobRow[],
  reportDateBj: string,
): Promise<{ buffer: Buffer; fileName: string; jobCount: number }> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Liorvix';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('新增岗位总表', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = DAILY_REPORT_COLUMNS.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width,
  }));

  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Microsoft YaHei', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0C181A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      bottom: { style: 'medium', color: { argb: 'FFE6FC5C' } },
    };
  });

  rows.forEach((row, index) => {
    const url = pickDirectUrl(row);
    const kind = row.employment_kind && row.employment_kind !== 'unknown'
      ? row.employment_kind
      : row.job_type || '—';
    const excelRow = sheet.addRow({
      company: safeCellText(row.company),
      title: safeCellText(row.title),
      kind: safeCellText(kind),
      direction: safeCellText(row.direction || row.job_function),
      region: safeCellText(row.region || row.country_code),
      city: safeCellText(row.city),
      workplace: formatWorkplace(row.workplace_type),
      experience: formatExperience(row),
      salary: formatSalary(row),
      sponsor: formatSponsor(row.sponsorship),
      deadline: formatBeijingDateOnly(row.valid_through),
      postedAt: formatBeijingDateTime(row.posted_at),
      createdAt: formatBeijingDateTime(row.created_at),
      url: url || '—',
    });

    excelRow.height = 20;
    const isAlt = index % 2 === 1;
    excelRow.eachCell((cell, colNumber) => {
      cell.font = {
        name: 'Microsoft YaHei',
        size: 10,
        color: { argb: colNumber === 14 && url ? 'FF1D4ED8' : 'FF1C2430' },
        underline: colNumber === 14 && Boolean(url),
      };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7F8F5' } };
      }
    });

    if (url) {
      excelRow.getCell(14).value = { text: url, hyperlink: url };
    }
  });

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, rows.length + 1), column: DAILY_REPORT_COLUMNS.length },
  };

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const fileName = `Liorvix_Daily_Jobs_${reportDateBj}.xlsx`;
  return { buffer, fileName, jobCount: rows.length };
}
