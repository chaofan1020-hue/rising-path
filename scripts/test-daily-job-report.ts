import assert from 'node:assert/strict';
import net from 'node:net';
import ExcelJS from 'exceljs';
import {
  buildDailyJobsWorkbook,
  computeNextScheduledRun,
  computeReportWindow,
  DAILY_REPORT_COLUMNS,
  normalizeDailyJobReportConfig,
  type DailyReportJobRow,
} from '@/lib/daily-job-report-excel';
import { buildMimeMessage, getSmtpReadiness, sendSmtpMail } from '@/lib/smtp-mailer';

async function testTimeWindowsAndScheduling() {
  // 2026-12-23 09:30:00 Beijing == 2026-12-23T01:30:00.000Z
  const bj0930 = new Date('2026-12-23T01:30:00.000Z');
  const winRolling = computeReportWindow(bj0930, '09:30', 'rolling_24h', true);
  assert.equal(winRolling.reportDateBj, '2026-12-23');
  assert.equal(winRolling.windowEnd.toISOString(), '2026-12-23T01:30:00.000Z');
  assert.equal(winRolling.windowStart.toISOString(), '2026-12-22T01:30:00.000Z');

  const winPrevDay = computeReportWindow(bj0930, '09:30', 'prev_day_bj', true);
  assert.equal(winPrevDay.reportDateBj, '2026-12-23');
  assert.equal(winPrevDay.windowStart.toISOString(), '2026-12-21T16:00:00.000Z'); // 12-22 00:00 BJ
  assert.equal(winPrevDay.windowEnd.toISOString(), '2026-12-22T16:00:00.000Z'); // 12-23 00:00 BJ

  // 08:00 BJ -> waits 90 minutes for 09:30 BJ today
  const bj0800 = new Date('2026-12-23T00:00:00.000Z');
  const planToday = computeNextScheduledRun(bj0800, '09:30', false);
  assert.equal(planToday.reportDateBj, '2026-12-23');
  assert.equal(planToday.delayMs, 90 * 60_000);
  assert.equal(planToday.isCatchup, false);

  // 09:42 BJ (within 30m grace window) -> catchup immediately
  const bj0942 = new Date('2026-12-23T01:42:00.000Z');
  const planCatchup = computeNextScheduledRun(bj0942, '09:30', false);
  assert.equal(planCatchup.reportDateBj, '2026-12-23');
  assert.equal(planCatchup.delayMs, 0);
  assert.equal(planCatchup.isCatchup, true);

  // 15:00 BJ (past grace window) -> schedules tomorrow 09:30 BJ
  const bj1500 = new Date('2026-12-23T07:00:00.000Z');
  const planTomorrow = computeNextScheduledRun(bj1500, '09:30', false);
  assert.equal(planTomorrow.reportDateBj, '2026-12-24');
  assert.equal(planTomorrow.nextRunAt.toISOString(), '2026-12-24T01:30:00.000Z');
  assert.equal(planTomorrow.isCatchup, false);

  // 08:00 BJ but already ran today -> tomorrow
  const planAlreadyRan = computeNextScheduledRun(bj0800, '09:30', true);
  assert.equal(planAlreadyRan.reportDateBj, '2026-12-24');
  assert.equal(planAlreadyRan.nextRunAt.toISOString(), '2026-12-24T01:30:00.000Z');
}

function testConfigNormalization() {
  const cfg = normalizeDailyJobReportConfig({
    enabled: true,
    recipients: ['Admin@Liorvix.com', 'admin@liorvix.com', ' ops@liorvix.com '],
    sendTimeBj: '10:00',
    windowMode: 'rolling_24h',
    continents: ['north_america', 'invalid_continent', 'europe'],
    employmentKinds: ['实习', '校招', 'bad_kind'],
    maxAttachmentMb: 50,
  });
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.recipients, ['admin@liorvix.com', 'ops@liorvix.com']);
  assert.equal(cfg.sendTimeBj, '10:00');
  assert.deepEqual(cfg.continents, ['north_america', 'europe']);
  assert.deepEqual(cfg.employmentKinds, ['实习', '校招']);
  assert.equal(cfg.maxAttachmentMb, 25);

  assert.throws(() => normalizeDailyJobReportConfig({ recipients: ['not-an-email'] }), /邮箱格式无效/);
  assert.throws(() => normalizeDailyJobReportConfig({ sendTimeBj: '25:99' }), /发送时间格式无效/);
}

async function testExcelSingleSheetGeneration() {
  const sampleRows: DailyReportJobRow[] = [
    {
      id: 101,
      company: '=EvilCorp',
      title: 'Software Engineer Intern',
      employment_kind: '实习',
      job_type: 'Intern',
      direction: 'SWE',
      job_function: 'engineering',
      region: 'United States',
      country_code: 'US',
      continent: 'north_america',
      city: 'San Francisco',
      workplace_type: 'hybrid',
      experience_text: '0-1 years',
      experience_requirement: null,
      experience_min_years: 0,
      experience_max_years: 1,
      salary_range: null,
      salary_min: 55,
      salary_max: 65,
      salary_currency: 'USD',
      salary_period: 'hour',
      sponsorship: 'yes',
      valid_through: '2027-01-15T00:00:00.000Z',
      posted_at: '2026-12-22T20:00:00.000Z',
      created_at: '2026-12-22T21:15:00.000Z',
      apply_url: 'https://careers.example.com/jobs/101',
      job_url: null,
      source_url: null,
    },
  ];

  const { buffer, fileName, jobCount } = await buildDailyJobsWorkbook(sampleRows, '2026-12-23');
  assert.equal(fileName, 'Liorvix_Daily_Jobs_2026-12-23.xlsx');
  assert.equal(jobCount, 1);
  assert.ok(buffer.length > 1000, 'workbook buffer should be non-empty');

  const parsed = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await parsed.xlsx.load(buffer as any);
  assert.equal(parsed.worksheets.length, 1, 'must produce exactly one single sheet');
  const sheet = parsed.worksheets[0];
  assert.equal(sheet.name, '新增岗位总表');

  const headers: string[] = [];
  for (let i = 1; i <= DAILY_REPORT_COLUMNS.length; i += 1) {
    headers.push(String(sheet.getRow(1).getCell(i).value));
  }
  assert.deepEqual(
    headers,
    DAILY_REPORT_COLUMNS.map((c) => c.header),
  );

  const row2 = sheet.getRow(2);
  assert.equal(row2.getCell(1).value, "'=EvilCorp");
  assert.equal(row2.getCell(2).value, 'Software Engineer Intern');
  assert.equal(row2.getCell(3).value, '实习');
  assert.equal(row2.getCell(7).value, '混合');
  assert.equal(row2.getCell(9).value, 'USD 55 - 65/hour');
  assert.equal(row2.getCell(10).value, '支持');
  assert.equal(row2.getCell(11).value, '2027-01-15');
  assert.equal(row2.getCell(12).value, '2026-12-23 04:00');
  assert.equal(row2.getCell(13).value, '2026-12-23 05:15');
  assert.deepEqual(row2.getCell(14).value, {
    text: 'https://careers.example.com/jobs/101',
    hyperlink: 'https://careers.example.com/jobs/101',
  });
}

async function testSmtpMimeAndLocalDelivery() {
  assert.equal(getSmtpReadiness({}).ready, false);
  assert.equal(
    getSmtpReadiness({ SMTP_HOST: 'smtp.example.com', SMTP_ADMIN_EMAIL: 'noreply@liorvix.com' }).ready,
    true,
  );

  const mime = buildMimeMessage(
    { fromEmail: 'noreply@liorvix.com', fromName: 'Liorvix 运营台' },
    {
      to: ['admin@liorvix.com'],
      subject: '[Liorvix] 每日新增岗位总表 2026-12-23',
      text: '测试纯文本\n.开头一行',
      html: '<p>测试 HTML</p>',
      attachments: [
        {
          filename: 'Liorvix_Daily_Jobs_2026-12-23.xlsx',
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          content: Buffer.from('PK\x03\x04dummy'),
        },
      ],
    },
  );
  assert.ok(mime.includes('Content-Type: multipart/mixed;'));
  assert.ok(mime.includes('Content-Type: multipart/alternative;'));
  assert.ok(mime.includes('filename*=UTF-8\'\'Liorvix_Daily_Jobs_2026-12-23.xlsx'));

  // Spin up an in-process mock SMTP server to verify end-to-end protocol exchange
  const receivedCommands: string[] = [];
  let receivedData = '';
  const server = net.createServer((socket) => {
    let inData = false;
    let buf = '';
    socket.write('220 mock-smtp.local ESMTP Ready\r\n');
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (inData) {
        const endIdx = buf.indexOf('\r\n.\r\n');
        if (endIdx !== -1) {
          receivedData = buf.slice(0, endIdx);
          buf = buf.slice(endIdx + 5);
          inData = false;
          socket.write('250 2.0.0 Ok: queued as MOCK123\r\n');
        }
        return;
      }
      let nl = buf.indexOf('\r\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        receivedCommands.push(line);
        if (line.startsWith('EHLO')) {
          socket.write('250-mock-smtp.local\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (line.startsWith('AUTH PLAIN')) {
          socket.write('235 2.7.0 Authentication successful\r\n');
        } else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) {
          socket.write('250 2.1.0 Ok\r\n');
        } else if (line === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          break;
        } else if (line === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        }
        nl = buf.indexOf('\r\n');
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  try {
    const res = await sendSmtpMail(
      {
        to: ['admin@liorvix.com'],
        subject: '每日报表测试',
        text: 'hello',
        html: '<p>hello</p>',
        attachments: [
          {
            filename: 'Liorvix_Daily_Jobs_2026-12-23.xlsx',
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            content: Buffer.from('excel-bytes'),
          },
        ],
      },
      {
        host: '127.0.0.1',
        port: addr.port,
        user: 'smtp-user',
        pass: 'smtp-pass',
        fromEmail: 'noreply@liorvix.com',
        fromName: 'Liorvix',
      },
    );
    assert.deepEqual(res.accepted, ['admin@liorvix.com']);
    assert.ok(receivedCommands.some((c) => c.startsWith('AUTH PLAIN ')));
    assert.ok(receivedCommands.includes('MAIL FROM:<noreply@liorvix.com>'));
    assert.ok(receivedCommands.includes('RCPT TO:<admin@liorvix.com>'));
    assert.ok(receivedData.includes('Liorvix_Daily_Jobs_2026-12-23.xlsx'));
  } finally {
    server.close();
  }
}

async function main() {
  await testTimeWindowsAndScheduling();
  testConfigNormalization();
  await testExcelSingleSheetGeneration();
  await testSmtpMimeAndLocalDelivery();
  console.log('PASS: daily job report tests (time windows, scheduler, config, single-sheet xlsx, smtp delivery)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
