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

const EXACT_REASON_TRANSLATIONS: ReadonlyArray<{
  patterns: readonly string[];
  copy: { en: string; 'zh-TW': string; 'zh-CN': string };
}> = [
  {
    patterns: ['积分账户取整补齐', '旧版积分小数余额向上取整补足', '積分帳戶取整補足', 'Credit balance rounding adjustment'],
    copy: {
      en: 'Credit balance rounding adjustment',
      'zh-TW': '積分帳戶取整補足',
      'zh-CN': '积分账户取整补齐',
    },
  },
  {
    patterns: ['预扣积分', '預扣積分', 'Credit hold'],
    copy: {
      en: 'Credit hold',
      'zh-TW': '預扣積分',
      'zh-CN': '预扣积分',
    },
  },
  {
    patterns: ['AI 调用失败退回积分', 'AI 呼叫失敗退回積分', 'Refunded due to AI request failure'],
    copy: {
      en: 'Refunded due to AI request failure',
      'zh-TW': 'AI 呼叫失敗退回積分',
      'zh-CN': 'AI 调用失败退回积分',
    },
  },
  {
    patterns: ['过期预扣自动退回积分', '历史过期预扣自动退回积分', '逾期預扣自動退回積分', 'Auto-refunded expired credit hold'],
    copy: {
      en: 'Auto-refunded expired credit hold',
      'zh-TW': '逾期預扣自動退回積分',
      'zh-CN': '过期预扣自动退回积分',
    },
  },
  {
    patterns: ['按实际语音时长结算', '依實際語音時長結算', 'Settled by actual audio duration'],
    copy: {
      en: 'Settled by actual audio duration',
      'zh-TW': '依實際語音時長結算',
      'zh-CN': '按实际语音时长结算',
    },
  },
  {
    patterns: ['语音调用未产生有效用量，已退回', '語音呼叫未產生有效用量，已退回', 'No billable audio usage; credits refunded'],
    copy: {
      en: 'No billable audio usage; credits refunded',
      'zh-TW': '語音呼叫未產生有效用量，已退回',
      'zh-CN': '语音调用未产生有效用量，已退回',
    },
  },
  {
    patterns: ['语音识别失败，已退回预留积分', '語音辨識失敗，已退回預留積分', 'Speech recognition failed; held credits refunded'],
    copy: {
      en: 'Speech recognition failed; held credits refunded',
      'zh-TW': '語音辨識失敗，已退回預留積分',
      'zh-CN': '语音识别失败，已退回预留积分',
    },
  },
  {
    patterns: ['语音合成失败，已退回预留积分', '語音合成失敗，已退回預留積分', 'Speech synthesis failed; held credits refunded'],
    copy: {
      en: 'Speech synthesis failed; held credits refunded',
      'zh-TW': '語音合成失敗，已退回預留積分',
      'zh-CN': '语音合成失败，已退回预留积分',
    },
  },
  {
    patterns: ['TTS 连接已关闭', '語音合成連線已關閉', 'Speech synthesis connection closed'],
    copy: {
      en: 'Speech synthesis connection closed',
      'zh-TW': '語音合成連線已關閉',
      'zh-CN': 'TTS 连接已关闭',
    },
  },
  {
    patterns: ['支付退款扣回积分', '支付退款扣回積分', 'Credits deducted for payment refund'],
    copy: {
      en: 'Credits deducted for payment refund',
      'zh-TW': '支付退款扣回積分',
      'zh-CN': '支付退款扣回积分',
    },
  },
  {
    patterns: ['支付退款失败，积分已恢复', '支付退款失敗，積分已恢復', 'Payment refund failed; credits restored'],
    copy: {
      en: 'Payment refund failed; credits restored',
      'zh-TW': '支付退款失敗，積分已恢復',
      'zh-CN': '支付退款失败，积分已恢复',
    },
  },
  {
    patterns: ['支付渠道退款回调', '支付管道退款回呼', 'Payment provider refund callback'],
    copy: {
      en: 'Payment provider refund callback',
      'zh-TW': '支付管道退款回呼',
      'zh-CN': '支付渠道退款回调',
    },
  },
  {
    patterns: ['支付渠道退款失败', '支付管道退款失敗', 'Payment provider refund failed'],
    copy: {
      en: 'Payment provider refund failed',
      'zh-TW': '支付管道退款失敗',
      'zh-CN': '支付渠道退款失败',
    },
  },
  {
    patterns: ['运营活动赠送积分', '營運活動贈送積分', 'Campaign bonus credits'],
    copy: {
      en: 'Campaign bonus credits',
      'zh-TW': '營運活動贈送積分',
      'zh-CN': '运营活动赠送积分',
    },
  },
  {
    patterns: ['内测体验官专属积分', '內測體驗官專屬積分', 'Beta tester exclusive credits'],
    copy: {
      en: 'Beta tester exclusive credits',
      'zh-TW': '內測體驗官專屬積分',
      'zh-CN': '内测体验官专属积分',
    },
  },
  {
    patterns: ['邀请好友奖励积分', '邀請好友獎勵積分', 'Referral reward credits'],
    copy: {
      en: 'Referral reward credits',
      'zh-TW': '邀請好友獎勵積分',
      'zh-CN': '邀请好友奖励积分',
    },
  },
  {
    patterns: ['校园/合作机构专属赠分', '校園／合作機構專屬贈分', 'Campus & partner exclusive credits'],
    copy: {
      en: 'Campus & partner exclusive credits',
      'zh-TW': '校園／合作機構專屬贈分',
      'zh-CN': '校园/合作机构专属赠分',
    },
  },
  {
    patterns: ['服务体验补偿积分', '服務體驗補償積分', 'Service compensation credits'],
    copy: {
      en: 'Service compensation credits',
      'zh-TW': '服務體驗補償積分',
      'zh-CN': '服务体验补偿积分',
    },
  },
  {
    patterns: ['异常消费积分退回', '異常消費積分退回', 'Refund for abnormal credit deduction'],
    copy: {
      en: 'Refund for abnormal credit deduction',
      'zh-TW': '異常消費積分退回',
      'zh-CN': '异常消费积分退回',
    },
  },
  {
    patterns: ['官方客服发放积分', '官方客服發放積分', 'Official support credit grant'],
    copy: {
      en: 'Official support credit grant',
      'zh-TW': '官方客服發放積分',
      'zh-CN': '官方客服发放积分',
    },
  },
  {
    patterns: ['管理员人工调账', '管理員人工調帳', 'Manual account adjustment'],
    copy: {
      en: 'Manual account adjustment',
      'zh-TW': '管理員人工調帳',
      'zh-CN': '管理员人工调账',
    },
  },
  {
    patterns: ['ATS 简历优化', 'ATS 履歷優化', 'ATS Resume Optimization'],
    copy: {
      en: 'ATS Resume Optimization',
      'zh-TW': 'ATS 履歷優化',
      'zh-CN': 'ATS 简历优化',
    },
  },
  {
    patterns: ['ATS 简历评分对比', 'ATS 履歷評分對比', 'ATS Resume Score Comparison'],
    copy: {
      en: 'ATS Resume Score Comparison',
      'zh-TW': 'ATS 履歷評分對比',
      'zh-CN': 'ATS 简历评分对比',
    },
  },
  {
    patterns: ['简历翻译（英文）', '履歷翻譯（英文）', 'Resume translation (English)'],
    copy: {
      en: 'Resume translation (English)',
      'zh-TW': '履歷翻譯（英文）',
      'zh-CN': '简历翻译（英文）',
    },
  },
  {
    patterns: ['简历翻译（中文）', '履歷翻譯（中文）', 'Resume translation (Chinese)'],
    copy: {
      en: 'Resume translation (Chinese)',
      'zh-TW': '履歷翻譯（中文）',
      'zh-CN': '简历翻译（中文）',
    },
  },
  {
    patterns: ['网申智能预填', '網申智慧預填', 'Smart application autofill'],
    copy: {
      en: 'Smart application autofill',
      'zh-TW': '網申智慧預填',
      'zh-CN': '网申智能预填',
    },
  },
  {
    patterns: ['Networking 人脉建议', 'Networking 人脈建議', 'Networking recommendations'],
    copy: {
      en: 'Networking recommendations',
      'zh-TW': 'Networking 人脈建議',
      'zh-CN': 'Networking 人脉建议',
    },
  },
  {
    patterns: ['求职档案 AI 生成', '求職檔案 AI 產生', 'AI application profile generation'],
    copy: {
      en: 'AI application profile generation',
      'zh-TW': '求職檔案 AI 產生',
      'zh-CN': '求职档案 AI 生成',
    },
  },
  {
    patterns: ['未提交有效回答，免扣积分', '未提交有效回答，免扣積分', 'No valid answer submitted; no credits charged'],
    copy: {
      en: 'No valid answer submitted; no credits charged',
      'zh-TW': '未提交有效回答，免扣積分',
      'zh-CN': '未提交有效回答，免扣积分',
    },
  },
];

const EXACT_REASON_MAP = new Map<string, { en: string; 'zh-TW': string; 'zh-CN': string }>();
for (const entry of EXACT_REASON_TRANSLATIONS) {
  for (const pattern of entry.patterns) {
    EXACT_REASON_MAP.set(pattern, entry.copy);
  }
}

export function localizeCreditLedgerReason(rawReason: string | null | undefined, locale: AppLocale = 'en'): string | null {
  if (typeof rawReason !== 'string') return rawReason ?? null;
  const trimmed = rawReason.trim();
  if (!trimmed) return null;

  const exact = EXACT_REASON_MAP.get(trimmed);
  if (exact) return pickLocale(locale, exact);

  // Voice synthesis duration settlement: "语音合成 3.3 秒，按实际时长结算"
  let m = trimmed.match(/^(?:语音合成|語音合成)\s*([\d.]+)\s*秒[，,]\s*(?:按|依)(?:实际|實際)(?:时|時)(?:长|長)(?:结算|結算)$/)
    || trimmed.match(/^Speech synthesis\s*·\s*([\d.]+)s\s*\(settled by actual duration\)$/i);
  if (m) {
    const sec = m[1];
    return pickLocale(locale, {
      en: `Speech synthesis · ${sec}s (settled by actual duration)`,
      'zh-TW': `語音合成 ${sec} 秒，依實際時長結算`,
      'zh-CN': `语音合成 ${sec} 秒，按实际时长结算`,
    });
  }

  // Voice recognition duration settlement: "语音识别 20.9 秒，按实际时长结算"
  m = trimmed.match(/^(?:语音识别|語音辨識)\s*([\d.]+)\s*秒[，,]\s*(?:按|依)(?:实际|實際)(?:时|時)(?:长|長)(?:结算|結算)$/)
    || trimmed.match(/^Speech recognition\s*·\s*([\d.]+)s\s*\(settled by actual duration\)$/i);
  if (m) {
    const sec = m[1];
    return pickLocale(locale, {
      en: `Speech recognition · ${sec}s (settled by actual duration)`,
      'zh-TW': `語音辨識 ${sec} 秒，依實際時長結算`,
      'zh-CN': `语音识别 ${sec} 秒，按实际时长结算`,
    });
  }

  // Signup welcome bonus with credit count: "新用户注册赠送 300 积分"
  m = trimmed.match(/^(?:新用户注册赠送|新用戶註冊贈送)\s*([\d.]+)\s*(?:积分|積分)$/)
    || trimmed.match(/^Welcome bonus:\s*([\d.]+)\s*credits$/i);
  if (m) {
    const amount = m[1];
    return pickLocale(locale, {
      en: `Welcome bonus: ${amount} credits`,
      'zh-TW': `新用戶註冊贈送 ${amount} 積分`,
      'zh-CN': `新用户注册赠送 ${amount} 积分`,
    });
  }

  // AI Mock Interview with company & minutes: "AI 模拟面试 · Google（12 分钟）"
  m = trimmed.match(/^(?:AI\s*模拟面试|AI\s*模擬面試|AI\s*Mock\s*Interview)\s*[·•]\s*(.+?)\s*[（(]\s*(\d+)\s*(?:分钟|分鐘|min)\s*[）)]$/i);
  if (m) {
    const company = m[1].trim();
    const mins = m[2];
    return pickLocale(locale, {
      en: `AI Mock Interview · ${company} (${mins} min)`,
      'zh-TW': `AI 模擬面試 · ${company}（${mins} 分鐘）`,
      'zh-CN': `AI 模拟面试 · ${company}（${mins} 分钟）`,
    });
  }

  // AI Mock Interview without company: "AI 模拟面试（5 分钟）"
  m = trimmed.match(/^(?:AI\s*模拟面试|AI\s*模擬面試|AI\s*Mock\s*Interview)\s*[（(]\s*(\d+)\s*(?:分钟|分鐘|min)\s*[）)]$/i);
  if (m) {
    const mins = m[1];
    return pickLocale(locale, {
      en: `AI Mock Interview (${mins} min)`,
      'zh-TW': `AI 模擬面試（${mins} 分鐘）`,
      'zh-CN': `AI 模拟面试（${mins} 分钟）`,
    });
  }

  // ATS Resume Optimization with target: "ATS 简历优化 · Meridian AI"
  m = trimmed.match(/^(?:ATS\s*简历优化|ATS\s*履歷優化|ATS\s*Resume\s*Optimization)\s*[·•]\s*(.+)$/i);
  if (m) {
    const target = m[1].trim();
    return pickLocale(locale, {
      en: `ATS Resume Optimization · ${target}`,
      'zh-TW': `ATS 履歷優化 · ${target}`,
      'zh-CN': `ATS 简历优化 · ${target}`,
    });
  }

  // Resume Parse & Profile with filename: "简历解析与画像 · resume.pdf"
  m = trimmed.match(/^(?:简历解析与画像|履歷解析與畫像|Resume\s*Parsing\s*&\s*Profile|Resume\s*Parse\s*&\s*Profile)\s*[·•]\s*(.+)$/i);
  if (m) {
    const file = m[1].trim();
    return pickLocale(locale, {
      en: `Resume Parsing & Profile · ${file}`,
      'zh-TW': `履歷解析與畫像 · ${file}`,
      'zh-CN': `简历解析与画像 · ${file}`,
    });
  }

  // Re-parse resume with filename: "重新解析简历 · resume.pdf"
  m = trimmed.match(/^(?:重新解析简历|重新解析履歷|Re-parse\s*resume)\s*[·•]\s*(.+)$/i);
  if (m) {
    const file = m[1].trim();
    return pickLocale(locale, {
      en: `Re-parse resume · ${file}`,
      'zh-TW': `重新解析履歷 · ${file}`,
      'zh-CN': `重新解析简历 · ${file}`,
    });
  }

  return trimmed;
}
