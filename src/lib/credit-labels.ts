export type CreditGrantCategory =
  | 'signup_welcome'
  | 'campaign'
  | 'beta_reward'
  | 'referral'
  | 'vip_bonus'
  | 'compensation'
  | 'consume_refund'
  | 'purchase'
  | 'purchase_refund'
  | 'manual_grant'
  | 'system_rounding'
  | 'admin_adjust'
  | 'consume';

export type AdminGrantScenario = {
  id: 'campaign' | 'beta_reward' | 'referral' | 'vip_bonus' | 'compensation' | 'consume_refund' | 'manual_grant' | 'admin_adjust';
  label: string;
  entryType: 'admin_grant' | 'consume_refund' | 'admin_adjust';
  grantCategory: CreditGrantCategory;
  defaultReason: string;
};

export const ADMIN_GRANT_SCENARIOS: readonly AdminGrantScenario[] = [
  {
    id: 'campaign',
    label: '活动赠送',
    entryType: 'admin_grant',
    grantCategory: 'campaign',
    defaultReason: '运营活动赠送积分',
  },
  {
    id: 'beta_reward',
    label: '内测福利',
    entryType: 'admin_grant',
    grantCategory: 'beta_reward',
    defaultReason: '内测体验官专属积分',
  },
  {
    id: 'referral',
    label: '邀请奖励',
    entryType: 'admin_grant',
    grantCategory: 'referral',
    defaultReason: '邀请好友奖励积分',
  },
  {
    id: 'vip_bonus',
    label: '合作专属',
    entryType: 'admin_grant',
    grantCategory: 'vip_bonus',
    defaultReason: '校园/合作机构专属赠分',
  },
  {
    id: 'compensation',
    label: '服务补偿',
    entryType: 'admin_grant',
    grantCategory: 'compensation',
    defaultReason: '服务体验补偿积分',
  },
  {
    id: 'consume_refund',
    label: '异常退回',
    entryType: 'consume_refund',
    grantCategory: 'consume_refund',
    defaultReason: '异常消费积分退回',
  },
  {
    id: 'manual_grant',
    label: '官方发放',
    entryType: 'admin_grant',
    grantCategory: 'manual_grant',
    defaultReason: '官方客服发放积分',
  },
  {
    id: 'admin_adjust',
    label: '人工调账',
    entryType: 'admin_adjust',
    grantCategory: 'admin_adjust',
    defaultReason: '管理员人工调账',
  },
] as const;

const SCENARIO_BY_ID = new Map<string, AdminGrantScenario>(
  ADMIN_GRANT_SCENARIOS.map((item) => [item.id, item]),
);

export function resolveAdminGrantScenario(rawId: unknown, rawEntryType?: unknown): AdminGrantScenario {
  if (typeof rawId === 'string') {
    const exact = SCENARIO_BY_ID.get(rawId.trim());
    if (exact) return exact;
  }
  const t = typeof rawEntryType === 'string' ? rawEntryType.trim() : '';
  if (t === 'adjustment' || t === 'admin_adjust') return SCENARIO_BY_ID.get('admin_adjust')!;
  if (t === 'consume_refund') return SCENARIO_BY_ID.get('consume_refund')!;
  return SCENARIO_BY_ID.get('manual_grant')!;
}

const METRIC_LABELS: Record<string, string> = {
  resume_parse: '简历解析与画像',
  resume_optimize: 'ATS 简历优化',
  resume_score: 'ATS 简历评分',
  resume_translate: '简历中英翻译',
  interview_minute: 'AI 模拟面试',
  interview_turn: 'AI 模拟面试',
  asr_minutes: '语音识别',
  tts_minutes: '语音合成',
  application_profile: '求职档案生成',
  application_prefill: '网申智能预填',
  networking_recommendation: 'Networking 建议',
  ai_match: 'AI 选岗',
  career_plan_refine: '求职规划',
};

const GRANT_CATEGORY_LABELS: Record<CreditGrantCategory, string> = {
  signup_welcome: '注册赠送',
  campaign: '活动赠送',
  beta_reward: '内测福利',
  referral: '邀请奖励',
  vip_bonus: '合作专属',
  compensation: '服务补偿',
  consume_refund: '异常退回',
  purchase: '充值购买',
  purchase_refund: '退款扣回',
  manual_grant: '官方发放',
  system_rounding: '精度补足',
  admin_adjust: '账务调整',
  consume: '功能消费',
};

export type LedgerClassification = {
  category: CreditGrantCategory;
  categoryLabel: string;
};

export function classifyCreditLedgerEntry(entry: {
  entry_type?: string | null;
  metric?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown> | null;
}): LedgerClassification {
  const entryType = String(entry.entry_type || '').trim();
  const metric = String(entry.metric || '').trim();
  const reason = String(entry.reason || '').trim();
  const meta = (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}) as Record<string, unknown>;
  const source = typeof meta.source === 'string' ? meta.source.trim() : '';
  const metaCategory = typeof meta.grant_category === 'string' ? meta.grant_category.trim() : '';

  if (entryType === 'consume' || entryType === 'reserve') {
    return {
      category: 'consume',
      categoryLabel: METRIC_LABELS[metric] || '功能消耗',
    };
  }

  if (entryType === 'signup_grant' || source === 'signup_welcome') {
    return { category: 'signup_welcome', categoryLabel: GRANT_CATEGORY_LABELS.signup_welcome };
  }

  if (entryType === 'purchase') {
    return { category: 'purchase', categoryLabel: GRANT_CATEGORY_LABELS.purchase };
  }

  if (entryType === 'purchase_refund') {
    return { category: 'purchase_refund', categoryLabel: GRANT_CATEGORY_LABELS.purchase_refund };
  }

  if (entryType === 'consume_refund' || entryType === 'refund') {
    return { category: 'consume_refund', categoryLabel: GRANT_CATEGORY_LABELS.consume_refund };
  }

  if (entryType === 'admin_adjust' || entryType === 'adjustment') {
    if (source === 'migration_0199_ceil' || /向上取整/.test(reason)) {
      return { category: 'system_rounding', categoryLabel: GRANT_CATEGORY_LABELS.system_rounding };
    }
    return { category: 'admin_adjust', categoryLabel: GRANT_CATEGORY_LABELS.admin_adjust };
  }

  if (entryType === 'admin_grant' || entryType === 'grant') {
    if (metaCategory && metaCategory in GRANT_CATEGORY_LABELS) {
      const cat = metaCategory as CreditGrantCategory;
      return { category: cat, categoryLabel: GRANT_CATEGORY_LABELS[cat] };
    }
    if (/新用户注册|开通账户|注册礼遇|注册赠送/.test(reason)) {
      return { category: 'signup_welcome', categoryLabel: GRANT_CATEGORY_LABELS.signup_welcome };
    }
    if (/内测|体验官|反馈奖励|灰度/.test(reason)) {
      return { category: 'beta_reward', categoryLabel: GRANT_CATEGORY_LABELS.beta_reward };
    }
    if (/邀请|推荐好友|拉新/.test(reason)) {
      return { category: 'referral', categoryLabel: GRANT_CATEGORY_LABELS.referral };
    }
    if (/校园|合作|机构|大使|专属/.test(reason)) {
      return { category: 'vip_bonus', categoryLabel: GRANT_CATEGORY_LABELS.vip_bonus };
    }
    if (/补偿|赔偿|故障|异常退回/.test(reason)) {
      return { category: 'compensation', categoryLabel: GRANT_CATEGORY_LABELS.compensation };
    }
    if (/活动|福利|节日|礼包|抽奖/.test(reason)) {
      return { category: 'campaign', categoryLabel: GRANT_CATEGORY_LABELS.campaign };
    }
    return { category: 'manual_grant', categoryLabel: GRANT_CATEGORY_LABELS.manual_grant };
  }

  return {
    category: 'admin_adjust',
    categoryLabel: METRIC_LABELS[metric] || '积分变动',
  };
}
