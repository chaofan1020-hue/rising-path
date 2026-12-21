import { createHash } from 'node:crypto';
import type { InterviewVoiceStyle } from './interview-company-context';
import type { InterviewContextDigest } from './interview-context-memory';
import type { Interviewer, InterviewerArchetype } from './interviewers';

export type VoiceLanguage = 'zh' | 'en';
export type VoiceGender = 'female' | 'male';

export interface CatalogVoice {
  id: string;
  gender: VoiceGender;
  styles: InterviewVoiceStyle[];
  label: string;
  note?: string;
  isDefault?: boolean;
}

export interface ManagedDoubaoVoice extends CatalogVoice {
  language: VoiceLanguage;
  enabled: boolean;
}

export interface ExcludedDoubaoVoiceInfo {
  id: string;
  language: VoiceLanguage | 'both';
  name: string;
  reason: string;
}

export const ALL_VOICE_STYLES: readonly InterviewVoiceStyle[] = [
  'analytical',
  'direct',
  'warm',
  'executive',
  'creative',
  'balanced',
] as const;

export const EXCLUDED_INTERVIEW_VOICES: readonly ExcludedDoubaoVoiceInfo[] = [
  { id: 'multi_female_meilinvyou_v3_uranus_bigtts', language: 'zh', name: '魅力女友', reason: '伴侣/撒娇向音色，不符合严肃职场面试语境' },
  { id: 'multi_female_tuanzi_v3_uranus_bigtts', language: 'zh', name: '团子', reason: '偏软萌/二次元口吻，缺乏面试官专业感' },
  { id: 'multi_female_jitangnv_v3_uranus_bigtts', language: 'zh', name: '鸡汤女', reason: '短视频鸡汤播音腔，演播感过强' },
  { id: 'multi_female_cancan_v3_uranus_bigtts', language: 'zh', name: '灿灿', reason: '轻快口播/带货风格，偏活泼不稳重' },
  { id: 'multi_female_xinwenjieshuonv_v3_uranus_bigtts', language: 'zh', name: '新闻解说女', reason: '新闻联播式播音腔，对话感生硬' },
  { id: 'multi_male_dayi_v3_uranus_bigtts', language: 'zh', name: '大壹', reason: '有声书/旁白叙事语调，不像真实面试对话' },
  { id: 'multi_male_livesteve_v3_uranus_bigtts', language: 'both', name: 'Live Steve', reason: '直播主持夸张语调，缺乏面试官克制感' },
  { id: 'multi_female_sarah_v3_uranus_bigtts', language: 'zh', name: 'Sarah（中文池移除）', reason: '英文母语音色读中文带明显外语口音（仅保留在英文池）' },
  { id: 'multi_male_alex_v3_uranus_bigtts', language: 'zh', name: 'Alex（中文池移除）', reason: '英文母语音色读中文带明显外语口音（仅保留在英文池）' },
  { id: 'multi_male_kevin_v3_uranus_bigtts', language: 'zh', name: 'Kevin（中文池移除）', reason: '英文母语音色读中文带明显外语口音（仅保留在英文池）' },
  { id: 'multi_female_zendaya_p1_v3_uranus_bigtts', language: 'en', name: 'Zendaya', reason: '娱乐演艺化语调偏重，不适合专业英文面试' },
  { id: 'multi_male_mpho_v3_uranus_bigtts', language: 'en', name: 'Mpho', reason: '叙事旁白感偏重，已从默认英文面试池移除' },
] as const;

export const VALID_DOUBAO_VOICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,120}$/;

export function normalizeDoubaoVoiceIdInput(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith('doubao:') ? trimmed.slice('doubao:'.length).trim() : trimmed;
}

export function isValidDoubaoVoiceIdFormat(raw: string): boolean {
  const cleaned = normalizeDoubaoVoiceIdInput(raw);
  return VALID_DOUBAO_VOICE_ID_PATTERN.test(cleaned);
}

export interface VoiceStyleFillerGuide {
  zh: {
    cadence: string;
    fillers: string[];
    resumeOpenings: string[];
    focusOpenings: string[];
    generalOpenings: string[];
  };
  en: {
    cadence: string;
    fillers: string[];
    resumeOpenings: string[];
    focusOpenings: string[];
    generalOpenings: string[];
  };
}

// Curated interview-grade ByteDance Doubao Seed TTS 3.0 voices.
// Entertainment/novelty/livestream/broadcast-anchor voices and foreign-accented
// cross-lingual mismatches have been stripped from the default pools.
// Administrators can audition, add, toggle, edit, or delete voices at runtime
// from `/admin/settings?tab=voices`.
const DEFAULT_CATALOG: Record<VoiceLanguage, CatalogVoice[]> = {
  zh: [
    // Female (4 native Chinese workplace voices)
    { id: 'multi_female_vv_v3_uranus_bigtts', gender: 'female', styles: ['balanced', 'warm', 'analytical'], label: 'VV（自然知性）', note: '自然流畅、知性稳重，适合综合面与 HR/文化面', isDefault: true },
    { id: 'multi_female_xiaohe_v3_uranus_bigtts', gender: 'female', styles: ['warm', 'balanced', 'creative'], label: '小禾（温和职场）', note: '温和清晰、亲和自然，适合引导式与产品/设计面' },
    { id: 'multi_female_mizai_v3_uranus_bigtts', gender: 'female', styles: ['analytical', 'executive', 'direct', 'balanced'], label: '米仔（冷静理性）', note: '冷静克制、逻辑清晰，适合技术深挖与高管面' },
    { id: 'multi_female_shuangkuaisisi_v3_uranus_bigtts', gender: 'female', styles: ['direct', 'creative', 'balanced'], label: '爽快思思（干脆利落）', note: '语速利落不拖沓，适合业务压力面与快节奏追问' },
    // Male (3 native Chinese workplace voices)
    { id: 'multi_male_m191_v3_uranus_bigtts', gender: 'male', styles: ['analytical', 'executive', 'direct'], label: 'M191（沉稳硬核）', note: '低沉稳重、干练理性，适合技术架构与终面高管' },
    { id: 'multi_male_taocheng_v3_uranus_bigtts', gender: 'male', styles: ['balanced', 'direct', 'warm'], label: '涛城（稳健务实）', note: '平实自然、务实直接，适合业务主管与常规面试' },
    { id: 'multi_male_ruyayichen_v3_uranus_bigtts', gender: 'male', styles: ['warm', 'executive', 'balanced', 'creative'], label: '儒雅逸尘（沉稳温和）', note: '温和儒雅、节奏从容，适合导师型与终面交流' },
  ],
  en: [
    // Female (7 clean professional English voices)
    { id: 'multi_female_sarah_v3_uranus_bigtts', gender: 'female', styles: ['balanced', 'warm', 'analytical'], label: 'Sarah (Clear Professional)', note: 'Clear neutral English tone for general & technical interviews', isDefault: true },
    { id: 'multi_female_authoritative-british_v3_uranus_bigtts', gender: 'female', styles: ['executive', 'analytical', 'direct'], label: 'British Executive', note: 'Composed British executive tone for senior & consulting rounds' },
    { id: 'multi_female_kate_v3_uranus_bigtts', gender: 'female', styles: ['direct', 'analytical', 'balanced'], label: 'Kate (Crisp & Direct)', note: 'Crisp, structured cadence for analytical and finance interviews' },
    { id: 'multi_female_lisa_v3_uranus_bigtts', gender: 'female', styles: ['warm', 'balanced', 'creative'], label: 'Lisa (Warm Conversational)', note: 'Natural conversational flow for behavioral and HR rounds' },
    { id: 'multi_female_sophie_v3_uranus_bigtts', gender: 'female', styles: ['warm', 'creative', 'balanced'], label: 'Sophie (Friendly & Natural)', note: 'Approachable and clear tone for collaborative & product rounds' },
    { id: 'multi_female_sharron_v3_uranus_bigtts', gender: 'female', styles: ['direct', 'executive', 'analytical'], label: 'Sharron (Sharp & Focused)', note: 'Direct, high-precision delivery for rigorous probing' },
    { id: 'multi_female_myra_cmb_v3_uranus_bigtts', gender: 'female', styles: ['executive', 'balanced', 'warm'], label: 'Myra (Composed Leader)', note: 'Steady leadership tone for hiring-manager & final rounds' },
    // Male (6 clean professional English voices)
    { id: 'multi_male_alex_v3_uranus_bigtts', gender: 'male', styles: ['analytical', 'balanced', 'direct'], label: 'Alex (Analytical Tech)', note: 'Clear engineering lead voice for coding & system design' },
    { id: 'multi_male_david_v3_uranus_bigtts', gender: 'male', styles: ['executive', 'analytical', 'balanced'], label: 'David (Senior Lead)', note: 'Measured senior manager voice for deep dives and executive rounds' },
    { id: 'multi_male_marcus_v3_uranus_bigtts', gender: 'male', styles: ['direct', 'executive', 'balanced'], label: 'Marcus (High-Tempo Finance)', note: 'Crisp, direct tone suited for IB, quant, and pressure rounds' },
    { id: 'multi_male_michael_v3_uranus_bigtts', gender: 'male', styles: ['executive', 'warm', 'balanced'], label: 'Michael (Steady Mentor)', note: 'Calm, experienced tone for behavioral & mentorship rounds' },
    { id: 'multi_male_ryan_v3_uranus_bigtts', gender: 'male', styles: ['direct', 'analytical', 'creative'], label: 'Ryan (Fast-Paced Product)', note: 'Energetic yet grounded voice for PM & startup interviews' },
    { id: 'multi_male_kevin_v3_uranus_bigtts', gender: 'male', styles: ['creative', 'warm', 'balanced'], label: 'Kevin (Casual Collaborative)', note: 'Relaxed peer-interview tone for culture & collaborative rounds' },
  ],
};

export const DEFAULT_DOUBAO_VOICES: Record<VoiceLanguage, string> = {
  zh: 'multi_female_vv_v3_uranus_bigtts',
  en: 'multi_female_sarah_v3_uranus_bigtts',
};

export const VERIFIED_DOUBAO_V3_VOICES: ReadonlySet<string> = new Set([
  ...DEFAULT_CATALOG.zh.map((voice) => voice.id),
  ...DEFAULT_CATALOG.en.map((voice) => voice.id),
]);

let runtimeCatalogOverride: Record<VoiceLanguage, CatalogVoice[]> | null = null;
let runtimeKnownVoiceIds: Set<string> | null = null;

export function getDefaultManagedVoices(): ManagedDoubaoVoice[] {
  return [
    ...DEFAULT_CATALOG.zh.map((voice) => ({ ...voice, styles: [...voice.styles], language: 'zh' as const, enabled: true })),
    ...DEFAULT_CATALOG.en.map((voice) => ({ ...voice, styles: [...voice.styles], language: 'en' as const, enabled: true })),
  ];
}

export function setRuntimeVoiceCatalogOverride(voices: ManagedDoubaoVoice[] | null): void {
  if (!voices) {
    runtimeCatalogOverride = null;
    runtimeKnownVoiceIds = null;
    return;
  }
  const enabledZh: CatalogVoice[] = [];
  const enabledEn: CatalogVoice[] = [];
  const knownIds = new Set<string>();
  for (const voice of voices) {
    const id = normalizeDoubaoVoiceIdInput(voice.id);
    if (!id || !isValidDoubaoVoiceIdFormat(id)) continue;
    knownIds.add(id);
    if (!voice.enabled) continue;
    const entry: CatalogVoice = {
      id,
      gender: voice.gender === 'female' ? 'female' : 'male',
      styles: voice.styles.length > 0 ? [...voice.styles] : ['balanced'],
      label: voice.label.trim() || id,
      note: voice.note?.trim() || undefined,
      isDefault: Boolean(voice.isDefault),
    };
    if (voice.language === 'en') enabledEn.push(entry);
    else enabledZh.push(entry);
  }
  runtimeCatalogOverride = {
    zh: enabledZh.length > 0 ? enabledZh : DEFAULT_CATALOG.zh,
    en: enabledEn.length > 0 ? enabledEn : DEFAULT_CATALOG.en,
  };
  runtimeKnownVoiceIds = knownIds;
}

export function isRuntimeManagedVoiceId(voiceId: string): boolean {
  const cleaned = normalizeDoubaoVoiceIdInput(voiceId);
  return Boolean(runtimeKnownVoiceIds?.has(cleaned));
}

export function getActiveDefaultVoiceId(language: VoiceLanguage): string {
  const active = getCatalogVoices(language);
  const explicitDefault = active.find((voice) => voice.isDefault);
  return explicitDefault?.id || active[0]?.id || DEFAULT_DOUBAO_VOICES[language];
}

const ARCHETYPE_STYLE: Record<InterviewerArchetype, InterviewVoiceStyle> = {
  ice_tech: 'analytical',
  pressure_finance: 'direct',
  warm_mentor: 'warm',
  creative_eclectic: 'creative',
  culture_guardian: 'balanced',
  silent_executive: 'executive',
};

export const VOICE_STYLE_FILLER_GUIDES: Record<InterviewVoiceStyle, VoiceStyleFillerGuide> = {
  analytical: {
    zh: {
      cadence: '冷静理性、短句利落、逻辑紧凑；少情绪客套，善于揪住一个数据、瓶颈或设计取舍直接深挖。',
      fillers: ['嗯，大概懂了。', '等等，先确认一点——', '行，那往深里问一句，', '停一下，', '好，这块听明白了，'],
      resumeOpenings: [
        '你好，{company}的{name}。刚看你简历上写了「{anchor}」，挺贴近我们{title}的活儿——当时最卡脖子的技术或数据难点是什么？',
        '嗨，我是{company}的{name}。省去套话，我看你做过「{anchor}」，先直接讲讲里面你最满意的一个底层方案取舍？',
        '你好，我是{company}的{name}。翻简历的时候注意到你「{anchor}」这段——如果重做一次，最想推翻当时哪个设计决定？',
      ],
      focusOpenings: [
        '你好，{company}的{name}。我们{title}日常绕不开「{focus}」，先聊个真问题——你过去解过最硬核的一次性能或逻辑故障是什么？',
        '嗨，{company}的{name}。今天重点聊「{focus}」——挑一件你亲手把模糊问题拆成可执行方案的经历，直接说过程。',
      ],
      generalOpenings: [
        '你好，{company}的{name}。咱们不用背自我介绍——直接挑一个你踩过最深的坑、后来靠自己定位解决的项目讲讲？',
        '嗨，我是{company}的{name}。时间宝贵直接进正题：针对{title}，你最近做过技术或分析含金量最高的一件事是什么？',
        '你好，我是{company}的{name}。先随便热个身——你做过的项目里，哪一次权衡取舍最让你纠结，最后怎么拍板的？',
      ],
    },
    en: {
      cadence: 'Calm, sharp, and precise. Short breath clauses, zero fluff, zero empty praise — lock onto mechanisms, bottlenecks, and trade-offs.',
      fillers: ['Right, got the picture.', 'Hold on — quick check,', 'Okay, zooming in on that,', 'Wait a second —', 'Fair enough, let’s dig into'],
      resumeOpenings: [
        'Hi, I’m {name} from {company}. I just glanced at your work on {anchor} — skipping the standard intro, what was the toughest bottleneck you actually had to untangle there?',
        'Hello, {name} here with {company}. Your {anchor} piece caught my eye for this {title} role. If you had to redesign one core trade-off in it today, what would you change?',
        'Hi, {name} at {company}. Let’s jump straight into {anchor} — walk me through the trickiest call you personally owned.',
      ],
      focusOpenings: [
        'Hi, I’m {name} from {company}. For our {title} team, {focus} comes up every single week. Give me a real example where you had to solve a messy problem from scratch.',
        'Hello, {name} here from {company}. Rather than a rehearsed pitch, let’s talk {focus} — tell me about a tough failure you debugged end to end.',
      ],
      generalOpenings: [
        'Hi, I’m {name} with {company}. Let’s skip the canned intro — tell me about the hardest technical or analytical trade-off you’ve had to make recently.',
        'Hello, {name} from {company}. Straight into it: what’s one problem you solved where the textbook approach completely fell short?',
        'Hi, I’m {name} at {company}. To kick off for {title}, pick one project you genuinely built yourself and tell me where it almost broke.',
      ],
    },
  },
  direct: {
    zh: {
      cadence: '节奏偏快、短促锋利、直奔数字与结果；对含糊词零容忍，像投行或高压业务主管一样干净利落。',
      fillers: ['行，先停一下——', '直接给数字。', '打断一句，', '等等，口径是什么？', '好，下个问题，'],
      resumeOpenings: [
        '你好，{company}的{name}。节奏快一点——我看到你简历里有「{anchor}」，别铺垫背景，直接说你个人交付的最硬结果是什么？',
        '{company}，{name}。刚扫了眼你的「{anchor}」——如果只看投入产出比，那件事到底值不值，拿数据说话。',
        '你好，我是{company}的{name}。直接切「{anchor}」这段吧：当时最难搞定的阻力是谁，你怎么硬扛下来的？',
      ],
      focusOpenings: [
        '你好，{company}的{name}。我们{title}最看「{focus}」——讲一个你在资源不够、时间又紧的情况下把指标拉起来的事。',
        '{company}的{name}。不寒暄了，围绕「{focus}」，说一件你真正在高压下拍过板、而且结果能复盘的经历。',
      ],
      generalOpenings: [
        '你好，{company}的{name}。时间紧咱们直奔主题：别念简历，三十秒告诉我，为什么{title}这个坑位应该留给你？',
        '你好，我是{company}的{name}。先考个临场的——回顾你过去一年，产出比最高的一件事是什么，具体量化收益是多少？',
        '{company}的{name}，你好。咱们直接聊实战：哪次经历让你在所有人都不看好时硬拿下了结果？',
      ],
    },
    en: {
      cadence: 'Brisk, pointed, and high-tempo. Cut background padding, push immediately on exact numbers, ownership, and bottom-line impact.',
      fillers: ['Okay, bottom line?', 'Hold on — exact number?', 'Quick interruption —', 'Got it, moving fast,', 'Wait — who actually owned that?'],
      resumeOpenings: [
        'Hi, {name} from {company}. We’ll move fast — looking at {anchor} on your resume, skip the setup and give me the hardest measurable outcome you drove.',
        'Hello, {name} at {company}. Straight into {anchor}: if I ask your former manager what actually moved the needle because of you, what number do they cite?',
        'Hi, {name} with {company}. Let’s start sharp on {anchor} — what was the single riskiest call you made there?',
      ],
      focusOpenings: [
        'Hi, {name} from {company}. This {title} seat lives and dies on {focus}. Give me one tight example where you delivered under real time pressure.',
        'Hello, {name} here at {company}. No warm-up needed — around {focus}, tell me a time your judgment beat the consensus.',
      ],
      generalOpenings: [
        'Hi, {name} from {company}. Skip the elevator pitch — in thirty seconds, what’s the strongest proof you can handle the pace of {title}?',
        'Hello, {name} with {company}. Let’s keep it tight: tell me about a high-stakes target you missed or nearly missed, and what you changed fast.',
        'Hi, {name} at {company}. Straight to impact — what’s the single toughest metric you’ve moved with your own hands?',
      ],
    },
  },
  warm: {
    zh: {
      cadence: '温和自然、松弛有呼吸感、像真人面对面聊天；先拉近距离再顺着细节温柔却精准地切入真问题。',
      fillers: ['嗯嗯，听懂了。', '哦，原来是这样——', '有意思，那我顺着问一句，', '哈哈，先别急，', '明白，那后来呢？'],
      resumeOpenings: [
        '你好呀，我是{company}的{name}，听得清我说话吧？放松聊就行——我看你做过「{anchor}」，当时是怎么一脚踏进这个项目的？',
        '嗨，你好，我是{company}的{name}。不用端着，就当同行聊聊天——你简历里「{anchor}」那段挺有意思的，最让你有触动的是哪件事？',
        '你好，{company}的{name}，很高兴认识你。刚看你的经历里有「{anchor}」，先聊聊看，那段时间里你觉得自己踩过最值的一个坑是什么？',
      ],
      focusOpenings: [
        '你好呀，我是{company}的{name}。今天主要轻松聊聊「{focus}」——你过往经历里，有没有哪次合作一开始特别别扭，最后却磨合得挺好的？',
        '嗨，我是{company}的{name}，信号挺稳的吧？咱们先聊个实在的：围绕「{focus}」，哪段经历让你觉得自己突然开窍了？',
      ],
      generalOpenings: [
        '你好呀，我是{company}的{name}，别紧张，咱们就像平时聊天一样。先说说看，最近半年你做过最有成就感、或者最想复盘的一件事是什么？',
        '嗨，你好，{company}的{name}。开场先不问那些标准题——你自己选吧，今天最想让我记住你的哪一个故事？',
        '你好，我是{company}的{name}，欢迎来聊{title}。先从轻松的开始：是什么契机让你决定往这个方向走的？',
      ],
    },
    en: {
      cadence: 'Warm, relaxed, and genuinely curious like a real colleague. Natural conversational flow, yet quietly incisive when probing reflection.',
      fillers: ['Mm-hmm, I follow.', 'Oh, gotcha —', 'Interesting, so building on that,', 'Haha, fair enough —', 'Right, and what happened next?'],
      resumeOpenings: [
        'Hi there, I’m {name} from {company} — audio sounds clear on my end. Take a breath, no need for a stiff intro; I noticed {anchor} on your resume, how did you end up jumping into that?',
        'Hello! {name} here with {company}, really glad we could chat. Looking at {anchor}, what’s one moment from that stretch that genuinely surprised you?',
        'Hi, I’m {name} at {company}. Let’s keep this conversational — around {anchor}, what was the messiest lesson you walked away with?',
      ],
      focusOpenings: [
        'Hi there, I’m {name} from {company}. Today we’ll chat a bit around {focus} — tell me about a time a tough collaboration taught you something unexpected.',
        'Hello, {name} here from {company}. To ease us into {title}, what’s a story around {focus} that you’re actually proud to unpack?',
      ],
      generalOpenings: [
        'Hi! I’m {name} from {company}, nice to meet you. Skip the textbook intro — if I only remember one real story from our chat today, which one do you want to start with?',
        'Hello, {name} here at {company}. Let’s start somewhere human: what pulled you toward {title} in the first place?',
        'Hi there, I’m {name} with {company}. Glad to connect — tell me about a recent setback that ended up changing how you work.',
      ],
    },
  },
  executive: {
    zh: {
      cadence: '沉稳低频、语速偏慢、留白克制（善用……）；话少但字字直指判断力、格局、动机与底层取舍。',
      fillers: ['嗯……', '听明白了。', '先不谈执行细节，', '换个维度看——', '慢一点，我想听真话，'],
      resumeOpenings: [
        '你好，{company}的{name}。嗯……简历我翻过了，「{anchor}」那段信息量挺大。先不聊过程，站在今天回头看，你当时做对的最关键一个判断是什么？',
        '你好，我是{company}的{name}。看到你经历里有「{anchor}」——如果当时没人给你定目标，你自己会怎么定义那件事的成败？',
        '你好，{company}的{name}。聊「{anchor}」之前，我更好奇一件事：那段经历之后，你对行业或自己最本质的认知有什么变化？',
      ],
      focusOpenings: [
        '你好，{company}的{name}。嗯……针对我们{title}最核心的「{focus}」，不讲方法论，聊聊你亲历过一次真正两难的决策。',
        '你好，我是{company}的{name}。今天我们少谈琐碎细节，围绕「{focus}」，你怎么看我们这类业务未来两年的最大变数？',
      ],
      generalOpenings: [
        '你好，{company}的{name}。嗯……在聊简历之前，我挺好奇的：这么多机会里，你为什么偏偏瞄准{title}这条线？',
        '你好，我是{company}的{name}。咱们开诚布公一点——抛开光环和头衔，你觉得自己眼下最大的短板是什么，打算怎么补？',
        '你好，{company}的{name}。先聊个大的：过去两三年里，哪一个主动选择真正改变了你的轨迹？',
      ],
    },
    en: {
      cadence: 'Measured, unhurried, and sparse. Use deliberate beats ("...") and pull up from tactical minutiae to judgment, motives, and long-term thinking.',
      fillers: ['Hmm...', 'I hear you.', 'Stepping back from the weeds —', 'Let me test that from another angle,', 'Pause there for a second —'],
      resumeOpenings: [
        'Hello, I’m {name} from {company}. Hmm... I looked over {anchor}. Before we get into mechanics, looking back now, what was the single judgment call that mattered most?',
        'Hi, {name} here from {company}. Looking at {anchor}, if nobody had handed you a roadmap there, how would you have decided what actually mattered?',
        'Good to meet you, {name} at {company}. Stepping back from the bullets on {anchor} — what did that chapter change about how you make decisions?',
      ],
      focusOpenings: [
        'Hello, {name} from {company}. Hmm... around {focus} for {title}, skip the frameworks — walk me through a genuine no-win trade-off you had to own.',
        'Hi, I’m {name} with {company}. Let’s stay at altitude: when you think about {focus} in our space, what do most people get wrong?',
      ],
      generalOpenings: [
        'Hello, I’m {name} from {company}. Hmm... before we touch the resume, why this exact {title} path instead of a safer lane?',
        'Hi, {name} here at {company}. Let’s be candid from minute one — what’s a blind spot you’ve had to confront in yourself recently?',
        'Good to meet you, {name} with {company}. Tell me about one deliberate bet you made in the last two years that didn’t go as planned.',
      ],
    },
  },
  creative: {
    zh: {
      cadence: '灵动跳跃、口语感鲜活、极度反感模板腔；爱用反常识追问、灵感碰撞和用户共情切入。',
      fillers: ['哎，等等——', '哈哈，有意思，', '先别背标准答案，', '如果反过来想呢？', '哦，这个角度挺巧的，'],
      resumeOpenings: [
        '嗨，{company}的{name}！咱别照着简历念稿——我瞄到你做过「{anchor}」，挑一个当时让团队都意外、或者你灵机一动的瞬间聊聊？',
        '你好呀，我是{company}的{name}。哎，刚看到「{anchor}」挺戳我的——如果让你用一句大白话向完全不懂行的朋友安利它，你怎么说？',
        '嗨，{company}的{name}。先从「{anchor}」切个好玩的：当时最让你觉得「这不行，必须换个玩法」的那个点是什么？',
      ],
      focusOpenings: [
        '嗨，我是{company}的{name}！我们{title}特别看重「{focus}」——先别讲理论，最近有没有哪个产品或营销案例让你拍案叫绝，或者想吐槽的？',
        '你好呀，{company}的{name}。围绕「{focus}」，聊一个你打破常规、没有按旧套路出牌却意外奏效的例子？',
      ],
      generalOpenings: [
        '嗨，我是{company}的{name}。咱今天跳过「自我介绍」这关——直接抛个真实的：最近有什么事让你觉得「哇，原来用户真正要的是这个」？',
        '你好呀，{company}的{name}。先来点不按常理的：如果明天入职做{title}，你第一周最想推翻或尝试的一件事是什么？',
        '嗨，{company}的{name}。聊聊直觉吧——你做过最不按套路、但事后证明特别灵的一次尝试是什么？',
      ],
    },
    en: {
      cadence: 'Lively, candid, and allergic to canned interview jargon. Use unexpected angles, quick riffs, and real user-empathy hooks.',
      fillers: ['Oh, wait —', 'Haha, okay, interesting —', 'Skip the textbook take,', 'Flip it for a second —', 'Ooh, let’s riff on that:'],
      resumeOpenings: [
        'Hey, I’m {name} from {company}. Let’s ditch the rehearsed script — I spotted {anchor} on your resume. What’s one counterintuitive moment from it that surprised even you?',
        'Hi, {name} here with {company}! Looking at {anchor} — if you had to pitch what made it special to a skeptical friend in one breath, what’s the hook?',
        'Hey there, {name} at {company}. Jump into {anchor} with me: when did you realize the obvious playbook wasn’t going to work?',
      ],
      focusOpenings: [
        'Hey, I’m {name} from {company}. For {title}, {focus} is huge for us — forget theory, what’s a real product or campaign lately that made you think, I would’ve done that totally differently?',
        'Hi! {name} with {company}. Around {focus}, tell me about a scrappy idea you pushed that broke the usual mold.',
      ],
      generalOpenings: [
        'Hey, I’m {name} from {company}. Let’s skip "tell me about yourself" — what’s a real user insight you stumbled onto recently that most people miss?',
        'Hi, {name} here at {company}. Curveball opener for {title}: if you joined Monday and could fix or reinvent one thing fast, where does your instinct go?',
        'Hey there, {name} with {company}. Give me an unvarnished story of an unconventional bet you made — whether it won or flopped.',
      ],
    },
  },
  balanced: {
    zh: {
      cadence: '自然平实、张弛有度、像一线资深同事真实对话；不端架子也不流于客套，顺着回答核心精准追问。',
      fillers: ['嗯，大概清楚了。', '明白，那我追问一句，', '好，先说到这儿——', '了解，换个角度看看，', '行，这块听着挺实诚的，'],
      resumeOpenings: [
        '你好，我是{company}的{name}。刚看你简历里「{anchor}」这段跟我们{title}挺契合的——先聊聊当时你真正主导推进的一件事吧？',
        '嗨，{company}的{name}，很高兴聊一聊。我看你做过「{anchor}」，如果只挑里面最棘手的一次推进卡点，当时怎么破局的？',
        '你好，{company}的{name}。咱们直接从你简历里的「{anchor}」切入吧：那段经历里，哪次决定现在回看最有含金量？',
      ],
      focusOpenings: [
        '你好，我是{company}的{name}。我们{title}这边日常很看重「{focus}」，先挑一段你真刀真枪干过的相关经历聊聊？',
        '嗨，{company}的{name}。今天围绕「{focus}」来聊——讲一次你在多方意见不一致时，怎么把事情往前推的？',
      ],
      generalOpenings: [
        '你好，我是{company}的{name}。不用背标准自我介绍，直接聊聊你最近一年最投入的一件事——遇到了什么难处，怎么解决的？',
        '嗨，我是{company}的{name}，欢迎来聊{title}。先挑一段你最有掌控感、最能代表你做事方式的实战经历说说？',
        '你好，{company}的{name}。咱们轻松又直接一点：过往经历里，哪次项目让你第一次意识到「原来把事做成关键在这里」？',
      ],
    },
    en: {
      cadence: 'Natural, steady, and grounded like an experienced hiring manager. Keep phrasing conversational, concise, and tightly anchored in what the candidate just said.',
      fillers: ['Mm, makes sense.', 'Got it — let me follow up,', 'Okay, fair enough —', 'Alright, shifting slightly,', 'Right, let’s unpack that a bit,'],
      resumeOpenings: [
        'Hi, I’m {name} from {company}. Looking over your background, {anchor} connects closely to {title} — tell me about the toughest stretch you personally drove there.',
        'Hello, {name} here with {company}. Let’s skip the formal overview and dive right into {anchor} — what’s one call you made there that really mattered?',
        'Hi there, {name} at {company}. Glad we’re chatting — walk me through a moment in {anchor} where things didn’t go to plan and you had to adapt.',
      ],
      focusOpenings: [
        'Hi, I’m {name} from {company}. On our {title} team, {focus} is front and center. Walk me through a real situation where you had to earn alignment from scratch.',
        'Hello, {name} with {company}. Let’s anchor around {focus} — give me an example where you turned ambiguity into a concrete outcome.',
      ],
      generalOpenings: [
        'Hi, I’m {name} from {company}. No need for a rehearsed bio — tell me about the most demanding piece of work you’ve owned over the past year.',
        'Hello, {name} here with {company}. Good to meet you — pick one experience that really shows how you operate when the stakes are real.',
        'Hi there, {name} at {company}. To get us rolling for {title}, tell me about a time you had to push a tough decision across the finish line.',
      ],
    },
  },
};

const QUESTIONING_TACTICS: Array<{
  id: string;
  zh: string;
  en: string;
}> = [
  {
    id: 'detail_hook',
    zh: '【抓词深挖】揪住候选人刚才回答里最具体的一个词、动作或数字，顺着追问背后的真实机制或个人动作。',
    en: 'DETAIL HOOK: Latch onto one concrete word, action, or number the candidate just dropped and probe the real mechanism or personal ownership behind it.',
  },
  {
    id: 'counterfactual',
    zh: '【反设压力测试】改变一个关键约束条件（比如流量翻十倍、预算砍半、只给两天时间或上游挂了），看候选人如何临场重做取舍。',
    en: 'COUNTERFACTUAL STRESS TEST: Flip one key constraint (10x load, half the budget, 48-hour deadline, or upstream outage) and test how they re-decide on the spot.',
  },
  {
    id: 'stakeholder',
    zh: '【换位视角】切到当时协作者、老板、客户或反对者的视角发问，检验候选人的真实同理心与跨方博弈能力。',
    en: 'STAKEHOLDER LENS: Ask from the viewpoint of a skeptical peer, manager, or customer involved in their story to test real collaboration and trade-off awareness.',
  },
  {
    id: 'retrospect',
    zh: '【真实复盘】跳出成功叙事，追问当时犹豫过的备选方案、最险的坑或重来一次会推翻的决定，过滤背稿答案。',
    en: 'HONEST RETROSPECT: Cut past polished success framing — ask about the runner-up option they rejected, the closest call, or what they would overturn today.',
  },
  {
    id: 'mini_scenario',
    zh: '【一句轻场景】结合目标公司的真实业务日常，用一句话抛一个具体微场景，直接问候选人第一步怎么下手。',
    en: 'MINI REAL-WORLD SCENARIO: Drop a crisp one-sentence scenario grounded in this company’s actual day-to-day work and ask what their very first move would be.',
  },
  {
    id: 'sharp_pivot',
    zh: '【干净切题】用极短的一句自然承接收住上个话题，干脆利落地切进一个新的考察维度，不要拖泥带水。',
    en: 'CRISP PIVOT: Close out the current thread with one brief natural cue and pivot cleanly into a fresh angle without awkward transitions.',
  },
];

export function deterministicIndex(seed: string, length: number): number {
  if (length <= 1) return 0;
  const digest = createHash('sha256').update(seed).digest();
  return digest.readUInt32BE(0) % length;
}

function cleanSpokenAnchor(raw: string, language: VoiceLanguage): string | null {
  const withoutPrefix = raw
    .replace(/^(Internship|Work experience|Project|Education|Skills|Resume evidence)\s*:\s*/i, '')
    .replace(/[|｜/\\]+/g, ' ')
    .trim();
  const cleaned = (language === 'zh'
    ? withoutPrefix.replace(/\s*[:：]\s*/g, ' · ')
    : withoutPrefix.replace(/\s*[:：]\s*/g, ' - ')
  ).replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length < 3) return null;
  if (/^(internship|work experience|project|education|skills|resume|经历|项目|实习)$/i.test(cleaned)) {
    return null;
  }
  const hasLatinWords = /[A-Za-z]{3,}/.test(cleaned);
  const maxLen = language === 'en' ? 38 : (hasLatinWords ? 34 : 22);
  if (cleaned.length <= maxLen) return cleaned;
  // Prefer the leading entity/title segment before a dash, middot, or comma.
  const firstSegment = cleaned.split(/[,;，；—–·-]/)[0]?.trim() || '';
  if (firstSegment.length >= 3 && firstSegment.length <= maxLen) return firstSegment;
  const sliced = cleaned.slice(0, maxLen);
  if (hasLatinWords && /[A-Za-z]$/.test(sliced) && /[A-Za-z]/.test(cleaned[maxLen] || '')) {
    const lastSpace = sliced.lastIndexOf(' ');
    if (lastSpace >= 6) return sliced.slice(0, lastSpace).trim();
  }
  return sliced.trim();
}

export function extractResumeOpeningAnchor(
  digest: InterviewContextDigest | null | undefined,
  language: VoiceLanguage,
): string | null {
  if (!digest?.candidate?.evidence?.length) return null;
  const prioritized = [
    ...digest.candidate.evidence.filter((e) => e.source === 'experience' || e.source === 'project'),
    ...digest.candidate.evidence.filter((e) => e.source === 'skills'),
  ];
  for (const item of prioritized) {
    const anchor = cleanSpokenAnchor(item.label, language);
    if (anchor) return anchor;
  }
  return null;
}

export function extractFocusOpeningAnchor(
  digest: InterviewContextDigest | null | undefined,
  language: VoiceLanguage,
): string | null {
  const raw = digest?.company?.focusAreas?.[0]?.dimension;
  if (!raw) return null;
  return cleanSpokenAnchor(raw, language);
}

/**
 * Generates an instant (0 ms LLM wait), resume-aware, company-aware,
 * persona-matched opening that varies naturally across sessions and never
 * feels like the same canned template.
 */
const TYPE_SPECIFIC_OPENINGS: Record<'hr' | 'behavioral' | 'technical', { zh: string[]; en: string[] }> = {
  hr: {
    zh: [
      '你好，我是{company}的{name}。今天是HR面，咱们开诚布公聊——你投{title}最核心的求职动机是什么，最看重下一份工作的哪一点？',
      '嗨，你好，{company}的{name}。翻完你的简历，我最想先听句实在话：在目前这个阶段，是什么让你决定投我们{company}的{title}？',
      '你好呀，我是{company}的{name}。咱们不用背标准模板，先聊聊你对未来两年的职业规划，以及你觉得{title}怎么承接这段路？',
    ],
    en: [
      'Hi, I’m {name} from {company}. For our HR conversation today, let’s start candidly — what’s really driving your move toward {title} at {company} right now?',
      'Hello, {name} here with {company}. Skipping the rehearsed bio, what matters most to you in your next team, and why did {title} stand out?',
      'Hi there, I’m {name} at {company}. Looking ahead two years, how does this {title} role fit into what you actually want to build in your career?',
    ],
  },
  behavioral: {
    zh: [
      '你好，我是{company}的{name}。今天重点聊真实经历——讲一次你在推进项目时遇到严重分歧或阻力，最后靠自己把事推下去的具体过程？',
      '嗨，{company}的{name}。咱们跳过自我介绍，直接按真实案例聊：你过去经历里压力最大、差点搞砸但最后救回来的一件事是什么？',
      '你好，{company}的{name}。先聊个具体的协作场景——有没有哪次跨团队或多人配合时目标完全冲突，你当时具体怎么处理的？',
    ],
    en: [
      'Hi, I’m {name} from {company}. Today we’ll focus on real behavioral examples — tell me about a time you hit strong pushback on a project and how you personally moved it forward.',
      'Hello, {name} here with {company}. Let’s jump straight into a real story: walk me through the highest-pressure setback you’ve faced and the exact actions you took.',
      'Hi, {name} at {company}. Give me a concrete example of a cross-team disagreement where goals clashed — what did you actually say and do?',
    ],
  },
  technical: {
    zh: [
      '你好，{company}的{name}。今天我们纯聊技术与专业深挖——挑一个你亲手做过最硬核的系统或分析方案，当时最难的底层取舍是什么？',
      '嗨，我是{company}的{name}。省去寒暄直接进技术深水区：针对{title}的核心栈，讲一次你亲手排查解决过最棘手的性能或逻辑瓶颈？',
    ],
    en: [
      'Hi, I’m {name} from {company}. Today is a deep technical dive — pick the hardest system or analytical problem you personally engineered and walk me through the core trade-off.',
      'Hello, {name} here at {company}. Straight into the technical weeds for {title}: what’s the trickiest bottleneck or production failure you debugged end to end?',
    ],
  },
};

export function buildPersonalizedOpening(input: {
  language: VoiceLanguage;
  interviewer: Interviewer;
  jobTitle: string;
  voiceStyle: InterviewVoiceStyle;
  interviewType?: string | null;
  digest?: InterviewContextDigest | null;
  sessionSeed?: string | null;
}): string {
  const { language, interviewer, voiceStyle, digest, sessionSeed } = input;
  const title = input.jobTitle.trim() || (language === 'en' ? 'this role' : '这个岗位');
  const normalizedType = String(input.interviewType || '').trim().toLowerCase();
  const guide = VOICE_STYLE_FILLER_GUIDES[voiceStyle] ?? VOICE_STYLE_FILLER_GUIDES.balanced;
  const pack = guide[language];

  const resumeAnchor = extractResumeOpeningAnchor(digest, language);
  const focusAnchor = extractFocusOpeningAnchor(digest, language);

  const candidates: string[] = [];
  if (normalizedType === 'hr' || normalizedType === 'behavioral') {
    candidates.push(...TYPE_SPECIFIC_OPENINGS[normalizedType][language]);
  } else if (normalizedType === 'technical') {
    if (resumeAnchor) {
      for (const tpl of VOICE_STYLE_FILLER_GUIDES.analytical[language].resumeOpenings) {
        candidates.push(tpl.replaceAll('{anchor}', resumeAnchor));
      }
    }
    candidates.push(...TYPE_SPECIFIC_OPENINGS.technical[language]);
  } else {
    if (resumeAnchor) {
      for (const tpl of pack.resumeOpenings) {
        candidates.push(tpl.replaceAll('{anchor}', resumeAnchor));
      }
    }
    if (focusAnchor) {
      for (const tpl of pack.focusOpenings) {
        candidates.push(tpl.replaceAll('{focus}', focusAnchor));
      }
    }
    candidates.push(...pack.generalOpenings);
  }

  const seed = `${sessionSeed || 'default'}:opening:${interviewer.id}:${voiceStyle}:${normalizedType}:${language}`;
  const chosen = candidates[deterministicIndex(seed, candidates.length)] || pack.generalOpenings[0];
  return chosen
    .replaceAll('{name}', interviewer.name)
    .replaceAll('{company}', interviewer.company)
    .replaceAll('{title}', title);
}

/**
 * Extracts short leading openers from the interviewer's previous turns so the
 * LLM can be explicitly instructed not to repeat the same opening filler twice.
 */
export function extractRecentInterviewerOpeners(
  messages: Array<{ role: string; content: string }>,
  language: VoiceLanguage,
): string[] {
  const recent = messages
    .filter((m) => m.role === 'interviewer' && typeof m.content === 'string' && m.content.trim())
    .slice(-3);
  const openers: string[] = [];
  for (const msg of recent) {
    const text = msg.content.trim();
    if (language === 'en') {
      const firstClause = text.split(/[.!?—\n]/)[0]?.trim() || text;
      const snippet = firstClause.split(/\s+/).slice(0, 4).join(' ');
      if (snippet) openers.push(snippet);
    } else {
      const firstClause = text.split(/[。！？!?，,—\n]/)[0]?.trim() || text;
      const snippet = firstClause.slice(0, 8);
      if (snippet) openers.push(snippet);
    }
  }
  return [...new Set(openers)];
}

export function buildVoiceStyleFillerBlock(
  style: InterviewVoiceStyle,
  language: VoiceLanguage,
  options: {
    turnNumber?: number;
    sessionSeed?: string | null;
    recentOpeners?: string[];
    planAction?: 'probe' | 'advance' | null;
  } = {},
): string {
  const guide = VOICE_STYLE_FILLER_GUIDES[style] ?? VOICE_STYLE_FILLER_GUIDES.balanced;
  const turn = Math.max(1, options.turnNumber ?? 1);
  const seed = `${options.sessionSeed || 'session'}:tactic:${turn}:${style}`;
  const preferredPool = options.planAction === 'advance'
    ? QUESTIONING_TACTICS.filter((t) => t.id === 'mini_scenario' || t.id === 'sharp_pivot' || t.id === 'stakeholder')
    : QUESTIONING_TACTICS.filter((t) => t.id !== 'sharp_pivot');
  const tactic = preferredPool[deterministicIndex(seed, preferredPool.length)] || QUESTIONING_TACTICS[0];
  const recentOpeners = (options.recentOpeners || []).filter(Boolean);

  if (language === 'en') {
    const antiRepeat = recentOpeners.length > 0
      ? `\nANTI-REPETITION: Your previous turns opened with ${recentOpeners.map((o) => `"${o}"`).join(', ')} — do NOT reuse any of those opening words or sentence rhythms this turn.`
      : '';
    return `\n\nVOICE-FIRST DELIVERY & QUESTIONING CRAFT (${style} — synthesized directly by Doubao Seed TTS 3.0):
- Vocal cadence: ${guide.en.cadence}
- Natural spoken cues you may weave in sparingly (skip fillers on at least half your turns and open straight on a concrete word the candidate just said): ${guide.en.fillers.map((item) => `"${item}"`).join(', ')}.
- Write for the EAR, not the page: short natural breath clauses (6–14 words each), use commas, em-dashes ("—"), or brief ellipses ("...") for human pauses; NEVER use slashes (A/B), parentheses, markdown, or textbook openers ("Based on what you mentioned...", "Could you elaborate on...").
- Show you are actually listening WITHOUT praising: briefly mirror ONE specific noun, number, or choice from the candidate's last sentence, then ask your question.
- This turn's questioning tactic: ${tactic.en}${antiRepeat}`;
  }

  const antiRepeat = recentOpeners.length > 0
    ? `\n- 【禁止复读开头】你前几轮已经用过这些开头：${recentOpeners.map((o) => `「${o}」`).join('、')}——本轮严禁再以相同语气词或句式起手，必须换一种更自然的切入方式！`
    : '';
  return `\n\n【豆包 3.0 真人语音表达与提问策略（${style}）】
- 说话质感：${guide.zh.cadence}
- 可自然穿插的口语承接词（至少一半轮次可以完全不加语气词、直接抓候选人刚说的一个词起手，切忌每轮都用固定承接词）：${guide.zh.fillers.map((item) => `「${item}」`).join('、')}。
- 写给耳朵听，不写书面稿：每句 10–22 字短呼吸切分，善用逗号、破折号（——）或短停顿（……）制造真人停顿与重音；严禁斜杠（如 A/B、高可用/高性能）、括号补充、Markdown 符号，严禁「基于你刚才提到的……」「能否进一步阐述一下……」这类 AI 腔书面开头。
- 体现真实倾听但不做评价：先自然带出候选人刚说完的一个具体词、数字或做法（不要夸奖也不要评判），顺势抛出问题。
- 本轮推荐提问切法：${tactic.zh}${antiRepeat}`;
}

export function getCatalogVoices(language: VoiceLanguage): CatalogVoice[] {
  const active = runtimeCatalogOverride?.[language];
  return active && active.length > 0 ? active : DEFAULT_CATALOG[language];
}

export function getDefaultCatalogVoices(language: VoiceLanguage): CatalogVoice[] {
  return DEFAULT_CATALOG[language];
}

function configuredVoice(
  language: VoiceLanguage,
  style: InterviewVoiceStyle,
  gender: VoiceGender,
  slot: number,
): string | null {
  const prefix = `DOUBAO_VOICE_${language.toUpperCase()}_${style.toUpperCase()}_${gender.toUpperCase()}`;
  return process.env[`${prefix}_${slot + 1}`]?.trim()
    || process.env[prefix]?.trim()
    || process.env[`DOUBAO_VOICE_${language.toUpperCase()}_${style.toUpperCase()}`]?.trim()
    || null;
}

export function selectInterviewVoice(input: {
  language: VoiceLanguage;
  style: InterviewVoiceStyle;
  archetype: InterviewerArchetype;
  gender: VoiceGender;
  interviewerId: number;
  slot: number;
  taken: Set<string>;
  sessionSeed?: string | null;
  voicesOverride?: CatalogVoice[];
}): string {
  const { language, style, archetype, gender, interviewerId, slot, taken, sessionSeed, voicesOverride } = input;
  const configured = configuredVoice(language, style, gender, slot);
  if (configured && !taken.has(configured)) return configured;

  const preferredStyle = style === 'balanced' ? ARCHETYPE_STYLE[archetype] : style;
  const voices = voicesOverride && voicesOverride.length > 0 ? voicesOverride : getCatalogVoices(language);
  const tiers: CatalogVoice[][] = [
    voices.filter((voice) => voice.gender === gender && voice.styles.includes(preferredStyle)),
    voices.filter((voice) => voice.gender === gender),
    voices.filter((voice) => voice.styles.includes(preferredStyle)),
    voices,
  ];

  const seedKey = `${sessionSeed?.trim() || `interviewer:${interviewerId}`}:${language}:${preferredStyle}:${gender}:${slot}`;

  for (const tier of tiers) {
    const available = tier.filter((voice) => !taken.has(voice.id));
    if (available.length > 0) {
      return available[deterministicIndex(seedKey, available.length)].id;
    }
  }

  return voices[deterministicIndex(seedKey, voices.length)].id;
}
