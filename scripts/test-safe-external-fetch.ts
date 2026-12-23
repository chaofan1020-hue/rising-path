import assert from 'node:assert/strict';
import { buildWorkdayCxsDetailUrl, buildWorkdayCxsDetailUrls, isForbiddenExternalAddress } from '../src/lib/safe-external-fetch';

for (const address of [
  '127.0.0.1',
  '10.0.0.1',
  '169.254.169.254',
  '172.16.0.1',
  '192.168.1.1',
  '::1',
  'fc00::1',
  'fe80::1',
  '::ffff:127.0.0.1',
]) {
  assert.equal(isForbiddenExternalAddress(address), true, `${address} must be blocked`);
}

assert.equal(isForbiddenExternalAddress('8.8.8.8'), false);
assert.equal(isForbiddenExternalAddress('2606:4700:4700::1111'), false);

assert.equal(
  buildWorkdayCxsDetailUrl('https://vanguard.wd5.myworkdayjobs.com/vanguard_external/job/Malvern-PA/example_181766/apply'),
  'https://vanguard.wd5.myworkdayjobs.com/wday/cxs/vanguard/vanguard_external/job/Malvern-PA/example_181766',
);
assert.equal(
  buildWorkdayCxsDetailUrl('https://citi.wd5.myworkdayjobs.com/en-US/2/job/Houston-Texas/example_25926650'),
  'https://citi.wd5.myworkdayjobs.com/wday/cxs/citi/2/job/Houston-Texas/example_25926650',
);
assert.deepEqual(
  buildWorkdayCxsDetailUrls('https://citi.wd5.myworkdayjobs.com/en-US/2/job/Houston-Texas/example_25926650'),
  [
    'https://citi.wd5.myworkdayjobs.com/wday/cxs/citi/2/job/Houston-Texas/example_25926650',
    'https://wd5.myworkdaysite.com/wday/cxs/citi/2/job/Houston-Texas/example_25926650',
  ],
);
// 官方 origin 必须排第一：前门只是 429 时的退路。
assert.equal(
  buildWorkdayCxsDetailUrls('https://citi.wd5.myworkdayjobs.com/2/job/x/y')[0],
  'https://citi.wd5.myworkdayjobs.com/wday/cxs/citi/2/job/x/y',
);
assert.deepEqual(
  buildWorkdayCxsDetailUrls('https://nxp.wd116.myworkdayjobs.com/careers/job/Eindhoven/Engineer_R1001'),
  [
    'https://nxp.wd116.myworkdayjobs.com/wday/cxs/nxp/careers/job/Eindhoven/Engineer_R1001',
    'https://wd116.myworkdaysite.com/wday/cxs/nxp/careers/job/Eindhoven/Engineer_R1001',
  ],
);
assert.deepEqual(buildWorkdayCxsDetailUrls('https://example.com/foo'), []);
console.log('safe external fetch address checks passed');
