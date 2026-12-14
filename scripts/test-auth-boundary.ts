import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

import { getAuthContext } from '../src/lib/auth-server';
import { isLocalDevAuthEnabled } from '../src/lib/dev-auth';
import {
  GUEST_JOB_PREVIEW_LIMIT,
  isGuestJobBrowseEnabled,
  resolveGuestListWindow,
} from '../src/lib/guest-job-access';

async function main() {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevLocalDev = process.env.LOCAL_DEV_AUTH;
  const prevGuestBrowse = process.env.GUEST_JOB_BROWSE;

  try {
    // 1. LOCAL_DEV_AUTH 默认关闭
    delete process.env.LOCAL_DEV_AUTH;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    assert.equal(isLocalDevAuthEnabled(), false, 'LOCAL_DEV_AUTH 未配置时必须默认关闭');

    process.env.LOCAL_DEV_AUTH = 'true';
    assert.equal(isLocalDevAuthEnabled(), true, '非生产且显式 LOCAL_DEV_AUTH=true 时允许开启');

    // 2. 即使 LOCAL_DEV_AUTH=true，无 Bearer token 且无 dev header 也必须返回 null（禁止静默登录）
    const anonymousReq = new NextRequest('http://127.0.0.1:5200/api/resume');
    assert.equal(await getAuthContext(anonymousReq), null, '无 token/dev header 时禁止静默进入 local-dev');

    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    assert.equal(isLocalDevAuthEnabled(), false, '生产环境禁止开启 LOCAL_DEV_AUTH');

    // 3. GUEST_JOB_BROWSE 开关默认开启，支持 false/0 紧急回滚
    delete process.env.GUEST_JOB_BROWSE;
    assert.equal(isGuestJobBrowseEnabled(), true);
    process.env.GUEST_JOB_BROWSE = 'false';
    assert.equal(isGuestJobBrowseEnabled(), false);
    process.env.GUEST_JOB_BROWSE = '0';
    assert.equal(isGuestJobBrowseEnabled(), false);
    delete process.env.GUEST_JOB_BROWSE;

    // 4. 访客 20 条窗口夹紧与第 21 条拦截
    const w0 = resolveGuestListWindow(new URLSearchParams('offset=0&limit=40'));
    assert.equal(w0.allowed, true);
    if (w0.allowed) {
      assert.equal(w0.guestLimit, GUEST_JOB_PREVIEW_LIMIT);
      assert.equal(w0.clampedParams.get('limit'), '20');
      assert.equal(w0.clampedParams.get('offset'), '0');
    }

    const w15 = resolveGuestListWindow(new URLSearchParams('offset=15&limit=20'));
    assert.equal(w15.allowed, true);
    if (w15.allowed) {
      assert.equal(w15.guestLimit, 5);
      assert.equal(w15.clampedParams.get('limit'), '5');
      assert.equal(w15.clampedParams.get('offset'), '15');
    }

    const w20 = resolveGuestListWindow(new URLSearchParams('offset=20&limit=20'));
    assert.equal(w20.allowed, false, 'offset >= 20 必须拒绝');

    const page2 = resolveGuestListWindow(new URLSearchParams('page=2&limit=20'));
    assert.equal(page2.allowed, false, 'page=2&limit=20 偏移量 20 必须拒绝');

    console.log('auth boundary tests passed');
  } finally {
    if (prevNodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;

    if (prevLocalDev === undefined) delete process.env.LOCAL_DEV_AUTH;
    else process.env.LOCAL_DEV_AUTH = prevLocalDev;

    if (prevGuestBrowse === undefined) delete process.env.GUEST_JOB_BROWSE;
    else process.env.GUEST_JOB_BROWSE = prevGuestBrowse;
  }
}

void main();
