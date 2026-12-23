// 地区招聘逻辑知识库（Region Hiring DNA）
// 分层第一权重：不同地区的招聘逻辑差异，比不同公司之间的差异还要大。
// 一个面字节北京的学生，和面字节新加坡的学生——简历写法、面试语言、考察重点全都不一样。

export type RegionKey = 'us' | 'uk' | 'sg' | 'cn_t1' | 'cn_t2' | 'ca' | 'hk' | 'au';

export interface RegionDNA {
  key: RegionKey;
  name: string;           // 中文名
  nameEn: string;         // 英文名
  atsPreferences: string[];   // ATS 筛选偏好
  resumeStyle: string[];      // 简历写法规则
  interviewRhythm: string[];  // 面试节奏与考察权重
  visaNotes: string;          // 签证/身份依赖度
  keySignals: string[];       // 简历关键标签（没有会被刷/有了会加分）
}

export const REGION_DNA: Record<RegionKey, RegionDNA> = {
  us: {
    key: 'us',
    name: '美国（硅谷/纽约）',
    nameEn: 'United States',
    atsPreferences: [
      '极度看重刷题记录（LeetCode 数量/进度，技术岗）',
      'Tech Stack 与 JD 的关键词精确匹配度',
      '实习公司知名度（FAANG/大厂实习显著加分）',
      '简历中未标明当前签证状态会被系统自动剔除',
    ],
    resumeStyle: [
      '严格一页以内',
      '动词开头（Led/Built/Drove/Optimized）',
      '每条经历必须有量化结果',
      '不写照片、年龄、性别等个人信息',
    ],
    interviewRhythm: [
      '重算法重代码，技术考察强度高',
      '行为面 BQ 是单独一轮，约占 30-45% 时间聊软技能',
      '自我介绍要有"故事线"，tell me about yourself 常常是整场面试成败的关键',
      'STAR 原则是默认回答结构',
    ],
    visaNotes: 'H1B/OPT 是核心考量，签证状态必须前置标明',
    keySignals: ['签证状态', 'LeetCode 进度', '是否人在美国', 'Tech Stack 关键词'],
  },
  uk: {
    key: 'uk',
    name: '英国',
    nameEn: 'United Kingdom',
    atsPreferences: [
      '看重学历等级（First / Distinction 优先）',
      '实习公司知名度',
      'G5 毕业显著加分',
      '学术成绩权重高于其他地区',
    ],
    resumeStyle: [
      '两页以内',
      '不带照片',
      'CV 风格偏正式',
      '强调学术成绩和社团活动',
    ],
    interviewRhythm: [
      '重行为面（BQ 占 50% 以上）',
      '重案例面（尤其咨询方向）',
      '技术题权重相对国内低',
      ' competency-based questions 是主流，需准备大量具体事例',
    ],
    visaNotes: 'PSW 签证是加分项（不占用工签名额），有 PSW 在简历上会显著提高通过率',
    keySignals: ['签证状态', '学校等级（G5/罗素集团）', '有无 PSW', '学术排名（First/2:1）'],
  },
  sg: {
    key: 'sg',
    name: '新加坡',
    nameEn: 'Singapore',
    atsPreferences: [
      '本地实习/项目权重极高（证明本地适应力）',
      '英语能力要求高（全英文面试）',
      'NUS/NTU/SMU 三校毕业生有加分',
      '国际经验与跨文化适应能力',
    ],
    resumeStyle: [
      '中英双语或纯英文',
      '一页以内',
      '排版国际化',
      '强调国际经验和适应能力',
    ],
    interviewRhythm: [
      '高频行为面（几乎每轮都会穿插 BQ）',
      '技术和行为面混合占比大',
      '业务理解面更注重东南亚视角（Grab/Sea 等本地生态）',
    ],
    visaNotes: 'EP 签证依赖学历+薪资门槛，名校+高薪 offer 才稳',
    keySignals: ['新加坡本地经验', '英文水平', '东南亚市场理解', 'EP 工签匹配度'],
  },
  ca: {
    key: 'ca',
    name: '加拿大',
    nameEn: 'Canada',
    atsPreferences: [
      '金融业为主，东部城市与香港、大陆联动求职',
      'co-op 项目是重要实习入口，看重成绩与申请',
      '8 个月以上正规项目可获得工签，2 年项目通常可获 3 年工签',
      '本地实习与跨文化适应能力加分',
    ],
    resumeStyle: [
      '中英双语或纯英文',
      '强调 co-op、项目制学习和本地经历',
      '排版国际化为佳',
    ],
    interviewRhythm: [
      '金融前台岗位看重行为面试和沟通能力',
      'co-op 申请常要求成绩、简历和在线申请',
      '商科合作雇主常见于四大、投行和跨国公司',
    ],
    visaNotes: '毕业后 90 天内申请工签，只有一次机会；工签时长与项目时长相关。',
    keySignals: ['工签状态', 'co-op 经历', '加拿大本地项目', '成绩门槛'],
  },
  hk: {
    key: 'hk',
    name: '香港',
    nameEn: 'Hong Kong',
    atsPreferences: [
      '投行、销售交易、私人理财是主流方向',
      '优先有大陆背景的海外留学生或清北学生',
      '本科占多数，但研究生也有机会',
      '目标校与校友资源影响显著',
    ],
    resumeStyle: [
      '英文简历为主，可附中文版本',
      '强调大陆业务理解与跨境经验',
      '排版专业、紧凑',
    ],
    interviewRhythm: [
      '金融岗位以行为面试和商业认知为主',
      '申请时间线早于美国，通常前一年 7-8 月开始',
      '12 月底前完成主要录取，1-2 月零星补招',
    ],
    visaNotes: '海外学生需考虑工作签证支持；金融雇主通常有成熟签证流程。',
    keySignals: ['大陆背景', '目标校', '投行/金融实习', '中英文能力'],
  },
  au: {
    key: 'au',
    name: '澳大利亚',
    nameEn: 'Australia',
    atsPreferences: [
      '金融业为主，集中在悉尼、墨尔本、珀斯',
      '商科和法律是投行优先专业',
      '招聘人数少，建议同步申请亚太地区',
      'Networking 对拿面试作用明显',
    ],
    resumeStyle: [
      '英文简历',
      '强调金融方向相关经历',
      '按当地招聘习惯控制长度',
    ],
    interviewRhythm: [
      '全职申请 3/4 月截止，实习 6/7 月截止',
      '面试到录取周期短，通常一周内结束',
      '香港投行会为澳洲学生提供 12 月开始的暑期实习',
    ],
    visaNotes: '南半球季节与北半球相反，招聘时间线需单独判断。',
    keySignals: ['澳洲本地经历', '金融实习', 'Networking', '亚太双申'],
  },
  cn_t1: {
    key: 'cn_t1',
    name: '国内一线（北上深杭）',
    nameEn: 'China Tier-1 Cities',
    atsPreferences: [
      '看重实习公司知名度（大厂实习是硬通货）',
      '学校档次（985/211/海归）',
      '项目量化结果密度',
      '技术栈与岗位匹配度',
    ],
    resumeStyle: [
      '可中可英',
      '一页（更推荐）或两页',
      '可放照片',
      '可写政治面貌（国企/事业单位方向）',
    ],
    interviewRhythm: [
      '技术面占绝对主导（互联网）',
      '业务面深挖项目细节，追问极深',
      '行为面（性格面）比重低但必须有',
      '常有多轮交叉面，压力面常见',
    ],
    visaNotes: '无签证问题（国内学生/海归回国无限制）',
    keySignals: ['学校档次', '实习公司档次', '技术栈匹配度', '中文逻辑表达'],
  },
  cn_t2: {
    key: 'cn_t2',
    name: '国内二三线（新一线/省会）',
    nameEn: 'China Tier-2/3 Cities',
    atsPreferences: [
      '本地高校/省内高校有明显优势（地域锁定）',
      '本地实习权重极高',
      '稳定性信号（是否愿意长期留下）',
    ],
    resumeStyle: [
      '可中文一页或两页',
      '注重地域相关经历',
      '强调本地资源和人脉',
    ],
    interviewRhythm: [
      '更偏向稳定性和业务匹配',
      '硬核技术权重低于一线',
      '用人文化偏向"本地化+长期稳定"',
      '常问"为什么选择这个城市"',
    ],
    visaNotes: '无签证问题',
    keySignals: ['是否本地人（隐性地域偏好）', '本地实习/项目', '长期留任意愿'],
  },
};

// ============ 招聘时间线（Hiring Seasons） ============
// 用于判断当前是否在招聘窗口内，驱动驾驶舱阶段判断

export interface HiringSeason {
  fallStart: number;   // 秋招开始月份（8-12）
  fallEnd: number;     // 秋招结束月份
  springStart: number; // 春招开始月份（1-4）
  springEnd: number;   // 春招结束月份
}

export const HIRING_SEASONS: Record<RegionKey, HiringSeason> = {
  us:     { fallStart: 8,  fallEnd: 11, springStart: 1,  springEnd: 3  },
  uk:     { fallStart: 9,  fallEnd: 12, springStart: 1,  springEnd: 4  },
  sg:     { fallStart: 8,  fallEnd: 11, springStart: 1,  springEnd: 3  },
  ca:     { fallStart: 9,  fallEnd: 11, springStart: 1,  springEnd: 4  },
  hk:     { fallStart: 7,  fallEnd: 12, springStart: 1,  springEnd: 3  },
  au:     { fallStart: 3,  fallEnd: 4,  springStart: 6,  springEnd: 7  },
  cn_t1:  { fallStart: 8,  fallEnd: 11, springStart: 2,  springEnd: 4  },
  cn_t2:  { fallStart: 8,  fallEnd: 11, springStart: 2,  springEnd: 4  },
};

/**
 * 判断当前是否在招聘窗口内（含窗口前 1 个月的准备期）
 */
export function isInHiringWindow(region: RegionKey, month: number): boolean {
  const s = HIRING_SEASONS[region];
  if (!s) return false;
  const inFall = month >= s.fallStart && month <= s.fallEnd;
  const inSpring = month >= s.springStart && month <= s.springEnd;
  const nearFall = !inFall && !inSpring && month >= s.fallStart - 1 && month < s.fallStart;
  const nearSpring = !inFall && !inSpring && month >= s.springStart - 1 && month < s.springStart;
  return inFall || inSpring || nearFall || nearSpring;
}

/**
 * 根据毕业年份 + 地区判断用户是否应进入投递期
 *  gradYear - currentYear ≤ 0 → 今年/已毕业 → 黄金投递期
 *  gradYear - currentYear = 1 → 明年毕业 → 看是否在招聘窗口
 *  gradYear - currentYear ≥ 2 → 准备期
 */
export function shouldBeApplying(
  gradYear: number | undefined,
  region: RegionKey | null,
  currentYear: number,
  currentMonth: number,
): boolean {
  if (gradYear === undefined) return false;        // 无毕业年份 → 保守进准备期
  const yearsUntilGrad = gradYear - currentYear;
  if (yearsUntilGrad <= 0) return true;            // 今年/已毕业 → 投递期
  if (yearsUntilGrad >= 2) return false;           // 还有 2+ 年 → 准备期
  // 明年毕业 → 看招聘窗口
  if (yearsUntilGrad === 1) {
    if (!region) return false;                     // 无地区 → 保守准备期
    return isInHiringWindow(region, currentMonth);
  }
  return false;
}

// 地区别名归并：未精调地区映射到最近的精调地区逻辑
// hk → 国内一线逻辑与英联邦混合，就近归 cn_t1；ca → us；au → uk；eu → uk（英联邦体系）
const REGION_ALIAS: Record<string, RegionKey> = {
  '美国': 'us', '美國': 'us', 'usa': 'us', 'us': 'us', 'america': 'us', 'united states': 'us',
  '硅谷': 'us', '纽约': 'us', '加拿大': 'us', 'canada': 'us', 'ca': 'us', '北美': 'us',
  '英国': 'uk', '英國': 'uk', 'uk': 'uk', 'britain': 'uk', '伦敦': 'uk', '倫敦': 'uk',
  '澳大利亚': 'uk', '澳洲': 'uk', 'australia': 'uk', 'au': 'uk',
  '欧洲': 'uk', 'eu': 'uk', 'europe': 'uk', '德国': 'uk', '法国': 'uk', '荷兰': 'uk',
  '新加坡': 'sg', 'sg': 'sg', 'singapore': 'sg',
  '香港': 'cn_t1', 'hk': 'cn_t1', 'hong kong': 'cn_t1', 'hongkong': 'cn_t1',
  '北京': 'cn_t1', '上海': 'cn_t1', '深圳': 'cn_t1', '杭州': 'cn_t1', '广州': 'cn_t1',
  '国内一线': 'cn_t1', '北上深杭': 'cn_t1', '北上广深': 'cn_t1', '一线': 'cn_t1', 'cn': 'cn_t1', '中国': 'cn_t1', '国内': 'cn_t1',
  '成都': 'cn_t2', '武汉': 'cn_t2', '西安': 'cn_t2', '南京': 'cn_t2', '苏州': 'cn_t2',
  '长沙': 'cn_t2', '郑州': 'cn_t2', '合肥': 'cn_t2', '佛山': 'cn_t2', '东莞': 'cn_t2',
  '国内二三线': 'cn_t2', '新一线': 'cn_t2', '二三线': 'cn_t2', '省会': 'cn_t2',
  '日本': 'cn_t1', 'jp': 'cn_t1', 'japan': 'cn_t1', '东京': 'cn_t1',
};

// 归一化地区输入 → RegionKey。无法识别时返回 null（由调用方决定默认值）
const REGION_ALIAS_OVERRIDES: Record<string, RegionKey> = {
  '\u52a0\u62ff\u5927': 'ca',
  '\u591a\u4f26\u591a': 'ca',
  '\u6e29\u54e5\u534e': 'ca',
  'canada': 'ca',
  'ca': 'ca',
  '\u9999\u6e2f': 'hk',
  'hk': 'hk',
  'hong kong': 'hk',
  'hongkong': 'hk',
  '\u6fb3\u5927\u5229\u4e9a': 'au',
  '\u6fb3\u6d32': 'au',
  '\u6069\u5c3c': 'au',
  '\u58a8\u5c14\u672c': 'au',
  'australia': 'au',
  'au': 'au',
};

export function resolveRegionKey(input?: string | null): RegionKey | null {
  if (!input) return null;
  const norm = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!norm) return null;
  if (norm in REGION_DNA) return norm as RegionKey;
  if (REGION_ALIAS_OVERRIDES[norm]) return REGION_ALIAS_OVERRIDES[norm];
  if (REGION_ALIAS[norm]) return REGION_ALIAS[norm];
  // 双向包含匹配（如"美国纽约"、"上海市"）
  const aliasTable = { ...REGION_ALIAS, ...REGION_ALIAS_OVERRIDES };
  for (const [alias, key] of Object.entries(aliasTable)) {
    if (norm.includes(alias) || alias.includes(norm)) return key;
  }
  return null;
}

// 构建地区规则 prompt 块（面试官标尺 / ATS 优化共用）
const REGION_KEY_SIGNALS_EN: Record<RegionKey, string[]> = {
  us: ['work authorization / visa status', 'LeetCode readiness', 'US location availability', 'exact tech stack keywords'],
  uk: ['visa status', 'university tier (G5 / Russell Group)', 'PSW eligibility', 'degree classification (First / 2:1)'],
  sg: ['local Singapore experience', 'English fluency', 'Southeast Asia market context', 'EP eligibility'],
  ca: ['work permit status', 'co-op experience', 'local Canadian projects', 'academic standing'],
  hk: ['Mainland China business context', 'target university', 'finance / IB internship', 'bilingual English & Chinese'],
  au: ['local Australian experience', 'finance internship', 'networking referrals', 'APAC dual-track applications'],
  cn_t1: ['university tier', 'internship brand recognition', 'tech stack match', 'structured Chinese communication'],
  cn_t2: ['local ties / relocation readiness', 'local internship or project', 'long-term stability signal'],
};

const REGION_KEY_SIGNALS_TW: Record<RegionKey, string[]> = {
  us: ['簽證狀態', 'LeetCode 進度', '是否人在美國', 'Tech Stack 關鍵詞'],
  uk: ['簽證狀態', '學校等級（G5/羅素集團）', '有無 PSW', '學術排名（First/2:1）'],
  sg: ['新加坡本地經驗', '英文程度', '東南亞市場理解', 'EP 工簽匹配度'],
  ca: ['工簽狀態', 'co-op 經歷', '加拿大本地專案', '成績門檻'],
  hk: ['大陸背景', '目標校', '投行/金融實習', '中英文能力'],
  au: ['澳洲本地經歷', '金融實習', 'Networking', '亞太雙申'],
  cn_t1: ['學校檔次', '實習公司檔次', '技術棧匹配度', '中文邏輯表達'],
  cn_t2: ['是否本地人（隱性地域偏好）', '本地實習/專案', '長期留任意願'],
};

const REGION_NAME_TW: Record<RegionKey, string> = {
  us: '美國（矽谷/紐約）',
  uk: '英國',
  sg: '新加坡',
  ca: '加拿大',
  hk: '香港',
  au: '澳洲',
  cn_t1: '中國大陸一線（北上深杭）',
  cn_t2: '中國大陸二三線（新一線/省會）',
};

export function getLocalizedRegionName(key: RegionKey, locale: 'en' | 'zh-TW' | 'zh-CN' = 'en'): string {
  if (locale === 'en') return REGION_DNA[key].nameEn;
  if (locale === 'zh-TW') return REGION_NAME_TW[key] || REGION_DNA[key].name;
  return REGION_DNA[key].name;
}

export function getLocalizedRegionKeySignals(key: RegionKey, locale: 'en' | 'zh-TW' | 'zh-CN' = 'en'): string[] {
  if (locale === 'en') return REGION_KEY_SIGNALS_EN[key] || REGION_DNA[key].keySignals;
  if (locale === 'zh-TW') return REGION_KEY_SIGNALS_TW[key] || REGION_DNA[key].keySignals;
  return REGION_DNA[key].keySignals;
}

export function buildRegionBlock(key: RegionKey, lang: 'zh' | 'en' = 'zh'): string {
  const dna = REGION_DNA[key];
  if (lang === 'en') {
    return [
      `Target Region Hiring Logic — ${dna.nameEn}:`,
      `- ATS preferences: ${dna.atsPreferences.join('; ')}`,
      `- Interview rhythm: ${dna.interviewRhythm.join('; ')}`,
      `- Visa context: ${dna.visaNotes}`,
      `- Key resume signals: ${(REGION_KEY_SIGNALS_EN[key] || dna.keySignals).join(', ')}`,
    ].join('\n');
  }
  return [
    `【目标地区招聘逻辑 — ${dna.name}】`,
    `- ATS 偏好：${dna.atsPreferences.join('；')}`,
    `- 面试节奏：${dna.interviewRhythm.join('；')}`,
    `- 签证背景：${dna.visaNotes}`,
    `- 简历关键信号：${dna.keySignals.join('、')}`,
  ].join('\n');
}
