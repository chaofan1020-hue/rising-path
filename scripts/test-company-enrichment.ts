/**
 * 公司基础画像采集的离线测试入口（不联网）。
 *
 * 纯 node:assert + 计数 + 失败 exit 1，与 scripts/test-job-card-v2.ts 同风格。
 * 用例按模块拆在 scripts/company-enrichment-tests/ 下（单文件 ≤400 行）：
 *   normalize-and-sec.spec  名称归一 / 规模分档 / SEC EDGAR 匹配与映射
 *   wikidata-wikipedia.spec P31 门控 / 同名候选 / 实体映射 / Wikipedia summary
 *   merge.spec              合并优先级 / 只补空 / 总部 / 官网推导
 *   merge-status.spec       上市状态 / 证据形状 / profile_status / 最终 patch
 *   site.spec               官网描述质量门槛
 *
 * 运行：pnpm run test:company-enrichment
 */
import './company-enrichment-tests/normalize-and-sec.spec';
import './company-enrichment-tests/wikidata-wikipedia.spec';
import './company-enrichment-tests/merge.spec';
import './company-enrichment-tests/merge-status.spec';
import './company-enrichment-tests/site.spec';
import './company-enrichment-tests/site-fallback.spec';

import { checks } from './company-enrichment-tests/harness';

const total = checks();
if (total < 35) {
  console.error(`✗ 只跑了 ${total} 个检查，要求至少 35 个`);
  process.exit(1);
}
console.log(`company-enrichment: ${total} checks passed`);
