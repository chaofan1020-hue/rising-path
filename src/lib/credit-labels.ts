import { pickLocale, type AppLocale } from '@/lib/request-locale';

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

const METRIC_LABELS_BY_LOCALE: Record<AppLocale, Record<string, string>> = {
  en: {
    resume_parse: 'Resume Parsing & Profile',
    resume_optimize: 'ATS Resume Optimization',
    resume_score: 'ATS Resume Scoring',
    resume_translate: 'Resume Translation',
    interview_minute: 'AI Mock Interview',
    interview_turn: 'AI Mock Interview',
    asr_minutes: 'Speech Recognition',
    tts_minutes: 'Speech Synthesis',
    application_profile: 'Application Profile',
    application_prefill: 'Smart Application Prefill',
    networking_recommendation: 'Networking Recommendations',
    ai_match: 'AI Job Match',
    career_plan_refine: 'Career Plan',
  },
  'zh-TW': {
    resume_parse: '履歷解析與畫像',
    resume_optimize: 'ATS 履歷優化',
    resume_score: 'ATS 履歷評分',
    resume_translate: '履歷中英翻譯',
    interview_minute: 'AI 模擬面試',
    interview_turn: 'AI 模擬面試',
    asr_minutes: '語音辨識',
    tts_minutes: '語音合成',
    application_profile: '求職檔案產生',
    application_prefill: '網申智慧預填',
    networking_recommendation: 'Networking 建議',
    ai_match: 'AI 選崗',
    career_plan_refine: '求職規劃',
  },
  'zh-CN': {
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
  },
};

const GRANT_CATEGORY_LABELS_BY_LOCALE: Record<AppLocale, Record<CreditGrantCategory, string>> = {
  en: {
    signup_welcome: 'Welcome bonus',
    campaign: 'Campaign bonus',
    beta_reward: 'Beta reward',
    referral: 'Referral reward',
    vip_bonus: 'Partner bonus',
    compensation: 'Service credit',
    consume_refund: 'Usage refund',
    purchase: 'Credit purchase',
    purchase_refund: 'Purchase refund',
    manual_grant: 'Official grant',
    system_rounding: 'Rounding adjustment',
    admin_adjust: 'Account adjustment',
    consume: 'Feature usage',
  },
  'zh-TW': {
    signup_welcome: '註冊贈送',
    campaign: '活動贈送',
    beta_reward: '內測福利',
    referral: '邀請獎勵',
    vip_bonus: '合作專屬',
    compensation: '服務補償',
    consume_refund: '異常退回',
    purchase: '儲值購買',
    purchase_refund: '退款扣回',
    manual_grant: '官方發放',
    system_rounding: '精度補足',
    admin_adjust: '帳務調整',
    consume: '功能消費',
  },
  'zh-CN': {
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
  },
};

export type LedgerClassification = {
  category: CreditGrantCategory;
  categoryLabel: string;
};

export function classifyCreditLedgerEntry(
  entry: {
    entry_type?: string | null;
    metric?: string | null;
    reason?: string | null;
    metadata?: Record<string, unknown> | null;
  },
  locale?: AppLocale,
): LedgerClassification {
  // Admin console callers omit `locale` and remain Simplified Chinese; user-facing APIs pass `resolveRequestLocale(request)`.
  const effectiveLocale: AppLocale = locale ?? 'zh-CN';
  const metricLabels = METRIC_LABELS_BY_LOCALE[effectiveLocale] || METRIC_LABELS_BY_LOCALE.en;
  const grantLabels = GRANT_CATEGORY_LABELS_BY_LOCALE[effectiveLocale] || GRANT_CATEGORY_LABELS_BY_LOCALE.en;

  const entryType = String(entry.entry_type || '').trim();
  const metric = String(entry.metric || '').trim();
  const reason = String(entry.reason || '').trim();
  const meta = (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}) as Record<string, unknown>;
  const source = typeof meta.source === 'string' ? meta.source.trim() : '';
  const metaCategory = typeof meta.grant_category === 'string' ? meta.grant_category.trim() : '';

  if (entryType === 'consume' || entryType === 'reserve') {
    return {
      category: 'consume',
      categoryLabel: metricLabels[metric] || pickLocale(effectiveLocale, {
        en: 'Feature usage',
        'zh-TW': '功能消耗',
        'zh-CN': '功能消耗',
      }),
    };
  }

  if (entryType === 'signup_grant' || source === 'signup_welcome') {
    return { category: 'signup_welcome', categoryLabel: grantLabels.signup_welcome };
  }

  if (entryType === 'purchase') {
    return { category: 'purchase', categoryLabel: grantLabels.purchase };
  }

  if (entryType === 'purchase_refund') {
    return { category: 'purchase_refund', categoryLabel: grantLabels.purchase_refund };
  }

  if (entryType === 'consume_refund' || entryType === 'refund') {
    return { category: 'consume_refund', categoryLabel: grantLabels.consume_refund };
  }

  if (entryType === 'admin_adjust' || entryType === 'adjustment') {
    if (source === 'migration_0199_ceil' || /向上取整/.test(reason)) {
      return { category: 'system_rounding', categoryLabel: grantLabels.system_rounding };
    }
    return { category: 'admin_adjust', categoryLabel: grantLabels.admin_adjust };
  }

  if (entryType === 'admin_grant' || entryType === 'grant') {
    if (metaCategory && metaCategory in grantLabels) {
      const cat = metaCategory as CreditGrantCategory;
      return { category: cat, categoryLabel: grantLabels[cat] };
    }
    if (/新用户注册|开通账户|注册礼遇|注册赠送/.test(reason)) {
      return { category: 'signup_welcome', categoryLabel: grantLabels.signup_welcome };
    }
    if (/内测|体验官|反馈奖励|灰度/.test(reason)) {
      return { category: 'beta_reward', categoryLabel: grantLabels.beta_reward };
    }
    if (/邀请|推荐好友|拉新/.test(reason)) {
      return { category: 'referral', categoryLabel: grantLabels.referral };
    }
    if (/校园|合作|机构|大使|专属/.test(reason)) {
      return { category: 'vip_bonus', categoryLabel: grantLabels.vip_bonus };
    }
    if (/补偿|赔偿|故障|异常退回/.test(reason)) {
      return { category: 'compensation', categoryLabel: grantLabels.compensation };
    }
    if (/活动|福利|节日|礼包|抽奖/.test(reason)) {
      return { category: 'campaign', categoryLabel: grantLabels.campaign };
    }
    return { category: 'manual_grant', categoryLabel: grantLabels.manual_grant };
  }

  return {
    category: 'admin_adjust',
    categoryLabel: metricLabels[metric] || pickLocale(effectiveLocale, {
      en: 'Credit change',
      'zh-TW': '積分變動',
      'zh-CN': '积分变动',
    }),
  };
}
