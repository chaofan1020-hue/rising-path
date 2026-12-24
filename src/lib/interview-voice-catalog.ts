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
      cadence: '冷静理性、条理清晰、语速平稳。不端架子也不说空话，善于先听清背景，再顺着逻辑链条、技术机制或数据口径一层层往下问。',
      fillers: ['听下来是这样，', '明白，那顺着这个点，', '了解，这块逻辑清楚了，', '好的，那我多确认一句，'],
      resumeOpenings: [
        '你好，我是{company}的{name}。刚才看了你的简历，你做过{anchor}相关的经历，和我们{title}的工作有不少交集。我们先从这段聊起吧，当时你主要负责哪一块？',
        '嗨，你好，我是{company}的{name}，很高兴今天连线。我注意到你简历里有{anchor}这段经历，方便先简单讲讲当时项目的背景和你承担的具体工作吗？',
        '你好，{company}的{name}。今天主要围绕{title}聊聊你的实战思路。看到你之前有{anchor}的经验，能不能先挑里面你最熟悉的一块，说说当时的目标和做法？',
      ],
      focusOpenings: [
        '你好，我是{company}的{name}。我们{title}日常挺看重{focus}这一块。我们先热个身，你过往经历里，有没有哪次解决过比较复杂的问题，能先讲讲背景吗？',
        '嗨，{company}的{name}。今天我们重点聊聊{focus}相关的实战经验。你可以挑一段最有代表性的项目，先说说当时要解决的核心问题是什么？',
      ],
      generalOpenings: [
        '你好，我是{company}的{name}，很高兴今天聊一聊。针对{title}这个岗位，你可以先挑一个最近最投入的项目，简单说说背景和你的分工吗？',
        '嗨，你好，我是{company}的{name}。声音听得清吗？咱们今天轻松交流，先用一两分钟聊聊你最近和{title}最相关的经历吧。',
        '你好，{company}的{name}。我们先从熟悉的地方聊起，你过去做过的项目里，哪一段最能体现你分析问题和落地的方式？',
      ],
    },
    en: {
      cadence: 'Calm, structured, and grounded. Clear conversational pacing with zero fluff, listening closely first and then probing reasoning, mechanisms, and trade-offs step by step.',
      fillers: ['Got it, so', 'Okay, following up on that,', 'Makes sense. Quick question on that,', 'Right, let me zoom in a bit,'],
      resumeOpenings: [
        'Hi, I am {name} from {company}, nice to meet you. I saw your background in {anchor}, which connects nicely to our {title} role. To get us started, could you walk me through what you mainly owned there?',
        'Hello, {name} here with {company}. Thanks for joining today. Your experience around {anchor} caught my eye, so let us start there. What was the core problem your team was working on, and what was your part in it?',
        'Hi there, I am {name} at {company}. Looking over your resume, I would love to start with your work in {anchor}. Could you give me a quick overview of the project and what you focused on most?',
      ],
      focusOpenings: [
        'Hi, I am {name} from {company}. For our {title} team, {focus} comes up a lot in day-to-day work. To warm up, could you share a recent experience where you worked on something similar?',
        'Hello, {name} here from {company}. Today we will chat around {focus}. Feel free to pick one concrete project from your background and walk me through the setup first.',
      ],
      generalOpenings: [
        'Hi, I am {name} with {company}, good to meet you. To get us started for the {title} role, could you briefly walk me through the recent work you feel is most relevant?',
        'Hello, {name} from {company}, can you hear me okay? Let us start comfortably. Which project from the past year best shows how you break down a hard problem?',
        'Hi there, I am {name} at {company}. Why do we not start with one piece of hands-on work you really owned recently, starting from the context and what you set out to solve?',
      ],
    },
  },
  direct: {
    zh: {
      cadence: '干练利落、务实清晰、关注结果与个人动作。专业有礼貌，不说废话，先让对方讲清来龙去脉，再顺着分工、目标与结果一步步追实。',
      fillers: ['明白，这块听懂了。', '好，顺着你刚才说的，', '了解，那我具体问一句，', '嗯，听清楚了，'],
      resumeOpenings: [
        '你好，我是{company}的{name}。今天时间比较紧凑，咱们直接从你简历里和{title}最贴近的{anchor}聊起吧，当时你主要负责推进哪一块工作？',
        '嗨，你好，{company}的{name}。刚看了你的简历，{anchor}这段经历挺实在的，能不能先简单介绍一下那段时间你的核心目标和日常职责？',
        '你好，我是{company}的{name}，欢迎来聊{title}。我看你之前有{anchor}的经历，先挑里面你亲自跟下来的一件事，讲讲当时的情况吧。',
      ],
      focusOpenings: [
        '你好，我是{company}的{name}。我们{title}这边很看重{focus}，先聊聊你过去跟这块最贴近的一段经历，当时要达成什么目标？',
        '嗨，{company}的{name}。今天重点围绕{focus}交流，你可以挑一个你真正主导推进过的例子，先说说背景和你的角色。',
      ],
      generalOpenings: [
        '你好，我是{company}的{name}，很高兴认识你。咱们先简单切入，挑一段你最近产出最扎实、最能代表你做事方式的经历说说背景吧。',
        '嗨，你好，我是{company}的{name}。针对{title}这个方向，你先用一分钟说说自己过往最相关的一两段经历，我们再往细里聊。',
        '你好，{company}的{name}。今天我们主要聊实战，先从你过去一年最投入的一件事开始，当时你在里面承担什么角色？',
      ],
    },
    en: {
      cadence: 'Crisp, practical, and focused on real ownership and outcomes. Polite and professional, avoiding fluff while progressing naturally from context into personal actions and measurable results.',
      fillers: ['Got it, that makes sense.', 'Okay, building on that,', 'Right, let me ask specifically,', 'Understood, so'],
      resumeOpenings: [
        'Hi, I am {name} from {company}, thanks for making time. Looking at your resume, your experience in {anchor} looks closely related to {title}. To start, what were your main responsibilities there?',
        'Hello, {name} here at {company}. Let us start with something concrete from your background, specifically {anchor}. Could you briefly share the context and one piece of work you personally drove?',
        'Hi, {name} with {company}. Good to meet you. I noticed {anchor} on your resume, so could you walk me through what the team was trying to achieve and what you owned?',
      ],
      focusOpenings: [
        'Hi, {name} from {company}. In this {title} role, {focus} is a big part of the job. To start, could you share a relevant experience where you had a clear target to hit?',
        'Hello, {name} here at {company}. Today we will focus around {focus}. Pick one real example you worked on closely and start by giving me the quick context.',
      ],
      generalOpenings: [
        'Hi, {name} from {company}, nice to meet you. To kick things off for {title}, could you walk me through one recent piece of work you owned end to end, starting with the goal?',
        'Hello, {name} with {company}. Let us start with a quick anchor: which part of your recent background best shows how you deliver results?',
        'Hi, {name} at {company}. Thanks for joining today. Feel free to briefly highlight the most relevant experience you bring to {title}, and we will dig in from there.',
      ],
    },
  },
  warm: {
    zh: {
      cadence: '亲和自然、松弛有呼吸感、像未来共事的资深同事面对面聊天。先让候选人自然打开话匣子，再顺着细节温和而精准地聊进真实思考与复盘。',
      fillers: ['嗯，听懂了。', '原来是这样，', '听下来挺有意思的，', '明白，那后来呢？'],
      resumeOpenings: [
        '你好呀，我是{company}的{name}，听得清我说话吗？放轻松聊就行。刚看你简历里有{anchor}这段经历，当时是怎么开始接触这一块的，主要负责什么内容？',
        '嗨，你好，我是{company}的{name}，很高兴今天跟你聊{title}。看你之前有{anchor}的经历，咱们先从这段聊起吧，那段时间你最投入的一件事是什么？',
        '你好，我是{company}的{name}。今天咱们就像平时业务交流一样轻松聊。我看到你经历里有{anchor}，能先聊聊那段经历整体的情况和你主要做的事吗？',
      ],
      focusOpenings: [
        '你好呀，我是{company}的{name}，很高兴认识你。我们{title}平时接触挺多{focus}相关的内容，你可以先挑一段自己觉得挺有收获的相关经历聊聊吗？',
        '嗨，我是{company}的{name}，音频这边没问题吧？今天主要围绕{focus}聊聊你的真实体验，你过往经历里哪一段最贴近这一块？',
      ],
      generalOpenings: [
        '你好呀，我是{company}的{name}，别紧张，咱们就像同事聊天一样。你可以先用一两分钟聊聊自己最近的经历，挑你最想展开讲的一块就行。',
        '嗨，你好，我是{company}的{name}，欢迎来聊{title}。先从轻松的开始吧，是什么契机让你想往这个方向发展的？',
        '你好，我是{company}的{name}，很高兴今天连线。先挑一件你最近一年做下来最有感触的事聊聊吧，当时背景是什么样的？',
      ],
    },
    en: {
      cadence: 'Warm, relaxed, and genuinely curious like a future colleague. Natural conversational flow that helps the candidate open up, then gently probes real choices and reflections.',
      fillers: ['Gotcha, that makes sense.', 'Oh, I see,', 'That is really interesting, so', 'Right, and what happened next?'],
      resumeOpenings: [
        'Hi there, I am {name} from {company}, can you hear me alright? No need to be formal today. I noticed your experience in {anchor} on your resume, so how did you get into that and what were you mainly working on?',
        'Hello, {name} here with {company}, really glad we could connect today. Looking at your background in {anchor}, could we start there? What was one thing you spent a lot of energy on during that stretch?',
        'Hi, I am {name} at {company}. Let us keep this conversational. I saw {anchor} on your resume, and I would love to hear a bit about the context and what your day-to-day looked like there.',
      ],
      focusOpenings: [
        'Hi there, I am {name} from {company}. Today we will chat a bit around {focus} for our {title} role. To ease in, is there a past experience around that area you enjoyed working on?',
        'Hello, {name} here from {company}, good to meet you. Around {focus}, could you share a story from your background that you feel really shaped how you work?',
      ],
      generalOpenings: [
        'Hi, I am {name} from {company}, nice to meet you. To start comfortably, could you give me a quick sense of your recent background and which part you are most excited to talk about today?',
        'Hello, {name} here at {company}. Let us start somewhere easy: what drew you toward this {title} direction in the first place?',
        'Hi there, I am {name} with {company}, glad we could chat. Feel free to pick one project or experience from the past year that stood out to you and walk me through the setup.',
      ],
    },
  },
  executive: {
    zh: {
      cadence: '沉稳从容、言简意赅、留有思考空间。语气温和有分量，不纠缠琐碎执行，顺着候选人的核心经历自然引出判断力、取舍与动机。',
      fillers: ['听明白了。', '嗯，清楚你的思路了。', '换个角度看，', '先从结果往回看，'],
      resumeOpenings: [
        '你好，我是{company}的{name}，很高兴今天聊聊。刚才看了你的简历，{anchor}这段经历挺有代表性。我们先聊聊，当时你接手或参与这块时，最想解决什么问题？',
        '你好，我是{company}的{name}。今天我们从容一点聊{title}。看你之前有{anchor}的积累，方便先说说那段经历里你最看重的一次工作推进吗？',
        '你好，{company}的{name}，欢迎参加今天的交流。在细聊业务之前，我挺好奇的，看到你过往有{anchor}的背景，这段经历对你现在看{title}有什么启发？',
      ],
      focusOpenings: [
        '你好，我是{company}的{name}。我们{title}很关注{focus}方面的判断力。我们先从一个具体例子聊起，你过往经历里哪次决策最考验权衡？',
        '你好，我是{company}的{name}。今天围绕{focus}和你的整体判断聊一聊，你可以先挑一段最有含金量的经历说说来龙去脉。',
      ],
      generalOpenings: [
        '你好，我是{company}的{name}，很高兴认识你。在细聊简历之前，我挺好奇的，现阶段是什么让你特别关注{title}这个方向？',
        '你好，我是{company}的{name}。咱们今天主要聊聊你的思考和判断，你可以先挑过去一两年里对你影响最大的一段经历讲讲背景吗？',
        '你好，{company}的{name}。欢迎来聊{title}，先简单说说你最近这一段的工作主线，以及你接下来最想做哪一类事情？',
      ],
    },
    en: {
      cadence: 'Measured, composed, and concise. Steady and respectful, giving the candidate room to think while guiding the conversation naturally toward judgment, prioritization, and motivation.',
      fillers: ['I hear you.', 'That gives me good context.', 'Stepping back slightly,', 'Looking at the bigger picture,'],
      resumeOpenings: [
        'Hello, I am {name} from {company}, good to meet you. I looked over your background in {anchor} before we hopped on. To start, what were the main goals you were working toward in that role?',
        'Hi, {name} here from {company}. Thanks for joining today. Your time in {anchor} caught my interest. Could you share a bit about what you owned there and what mattered most?',
        'Good to meet you, I am {name} at {company}. Before we get into specifics for {title}, I am curious how your experience in {anchor} shaped the kind of work you want to do next.',
      ],
      focusOpenings: [
        'Hello, {name} from {company}. Around {focus} for this {title} role, could you start by walking me through a real situation where you had to weigh competing priorities?',
        'Hi, I am {name} with {company}. Today I would like to explore your judgment around {focus}. Pick one meaningful experience from your background and set the scene for me.',
      ],
      generalOpenings: [
        'Hello, I am {name} from {company}, nice to meet you. Before diving into details, what drew you to this {title} path at this point in your career?',
        'Hi, {name} here at {company}. Let us start with a quick overview of the chapter of your work you are most proud of, and why it mattered to you.',
        'Good to meet you, {name} with {company}. To kick off, could you share what kind of problems you enjoy owning most and how that connects to {title}?',
      ],
    },
  },
  creative: {
    zh: {
      cadence: '鲜活自然、口语感强、善于从真实体验与用户视角切入。不爱听背稿套话，但保持友好好奇，让候选人愿意说出真实的想法和过程。',
      fillers: ['有意思，', '明白，那我好奇一点，', '听起来挺实在的，', '顺着这个聊下去，'],
      resumeOpenings: [
        '嗨，你好，我是{company}的{name}。今天咱们不用太拘谨，我看到你简历里有{anchor}的经历，先聊聊那段里你觉得最有意思、或者自己折腾得最投入的一件事吧？',
        '你好呀，我是{company}的{name}，很高兴今天聊{title}。刚看你做过{anchor}，能不能用大白话聊聊当时你们在做件什么事，你在里面负责哪部分？',
        '嗨，{company}的{name}。我们先轻松热个身，你简历里{anchor}这块挺吸引我的，当时是怎么上手、最开始遇到的问题是什么？',
      ],
      focusOpenings: [
        '嗨，我是{company}的{name}。我们{title}平时很看重{focus}，先聊聊你之前有没有哪次真正站在用户或业务角度把一件事做通的经历？',
        '你好呀，我是{company}的{name}。今天围绕{focus}聊聊你的实战想法，你先挑一个自己参与感最强的案例说说背景吧。',
      ],
      generalOpenings: [
        '嗨，我是{company}的{name}，很高兴连线。咱们先随便聊起，你过去一年做过最有意思、或者最让你有成就感的一个项目是什么？',
        '你好呀，我是{company}的{name}。聊{title}之前，你可以先挑一段最能代表你思考方式的经历，简单讲讲前因后果吗？',
        '嗨，{company}的{name}。欢迎来聊，先用一分钟说说你最近在忙什么项目，或者你为什么对我们这个方向感兴趣吧。',
      ],
    },
    en: {
      cadence: 'Lively, candid, and grounded in real user and product intuition. Conversational and curious, encouraging authentic thinking over scripted answers.',
      fillers: ['Oh, interesting,', 'Got it, and I am curious,', 'That is a neat angle, so', 'Building on that,'],
      resumeOpenings: [
        'Hey, I am {name} from {company}, good to meet you. Let us keep this relaxed. I spotted {anchor} on your resume, so could you tell me in plain terms what you were building or driving there?',
        'Hi, {name} here with {company}. Looking over your experience in {anchor}, what was the most interesting problem you got to sink your teeth into during that time?',
        'Hey there, {name} at {company}. To get us rolling for {title}, let us start with {anchor}. What was the initial setup and how did you approach your part of it?',
      ],
      focusOpenings: [
        'Hey, I am {name} from {company}. For {title}, {focus} is huge for our team. To warm up, could you share a real example where you had to figure out what users or stakeholders truly needed?',
        'Hi, {name} with {company}. Let us chat around {focus}. Pick one project where you felt real creative or product ownership and walk me through how it started.',
      ],
      generalOpenings: [
        'Hey, I am {name} from {company}, glad we could chat. To start comfortably, what is one project from the past year that you genuinely enjoyed figuring out?',
        'Hi, {name} here at {company}. Before we go deep on {title}, could you share a quick story of a problem you tackled recently and what got you interested in it?',
        'Hey there, {name} with {company}. Why do we not start with whatever piece of recent work best reflects how you think and collaborate?',
      ],
    },
  },
  balanced: {
    zh: {
      cadence: '自然平实、张弛有度、像一线资深同事真实对话。不端架子也不流于客套，先听清背景再顺着回答里的关键点循序渐进追问。',
      fillers: ['嗯，大概清楚了。', '明白，那我顺着问一句，', '了解，这块听明白了。', '好的，换个角度看看，'],
      resumeOpenings: [
        '你好，我是{company}的{name}，很高兴今天跟你聊聊{title}。刚才看了你的简历，你之前在{anchor}这块有相关积累，我们先从这段聊起吧，当时你主要负责什么？',
        '嗨，你好，我是{company}的{name}。今天咱们围绕{title}做一次常规交流，看你简历里有{anchor}的经历，能先简单讲讲那段工作的背景和你的分工吗？',
        '你好，我是{company}的{name}，听得清我这边吗？我看你做过{anchor}，我们先挑里面你最有参与感的一件事，从头聊聊当时的情况吧。',
      ],
      focusOpenings: [
        '你好，我是{company}的{name}。我们{title}这边日常很看重{focus}，我们先从实战聊起，你过去有没有哪段经历跟这一块比较贴近？',
        '嗨，{company}的{name}，很高兴认识你。今天主要围绕{focus}聊聊你的做法，你可以先挑一个具体项目说说背景和目标吗？',
      ],
      generalOpenings: [
        '你好，我是{company}的{name}，很高兴今天交流。咱们先自然热个身，你挑最近一年最投入的一段经历，简单说说背景和你主要做了什么吧。',
        '嗨，我是{company}的{name}，欢迎来聊{title}。先用一两分钟介绍一下自己和这个岗位最相关的经历吧，然后我们顺着往深里聊。',
        '你好，我是{company}的{name}。今天主要想了解你平时怎么思考和推进工作，我们先从你最熟悉的一段实习或项目聊起吧。',
      ],
    },
    en: {
      cadence: 'Natural, steady, and grounded like an experienced hiring manager. Conversational, clear, and tightly anchored in what the candidate just said.',
      fillers: ['Makes sense.', 'Got it, let me follow up on that,', 'Okay, I follow.', 'Alright, shifting slightly,'],
      resumeOpenings: [
        'Hi, I am {name} from {company}, glad to meet you. Looking over your resume, your work in {anchor} connects well to our {title} role. Could we start there, with what you mainly owned?',
        'Hello, {name} here with {company}. Thanks for joining today. I noticed {anchor} in your background, so could you briefly walk me through the setup and your main responsibilities there?',
        'Hi there, {name} at {company}, can you hear me okay? To get us started for {title}, tell me a bit about your time in {anchor} and one thing you were most involved in.',
      ],
      focusOpenings: [
        'Hi, I am {name} from {company}. On our {title} team, {focus} is a big part of the role. To kick off, could you share a relevant experience where you had to work through something similar?',
        'Hello, {name} here with {company}. Today we will explore {focus} together. Feel free to pick a concrete example from your past work and start with the context.',
      ],
      generalOpenings: [
        'Hi, I am {name} from {company}, nice to meet you. To ease in, could you walk me through one piece of recent work that feels most relevant to {title}?',
        'Hello, {name} here with {company}. Good to meet you. Why do we not start with a quick one-minute overview of the experiences you think connect best to this role?',
        'Hi there, {name} at {company}. Let us start comfortably: pick a project you really owned over the past year and walk me through what the goal was.',
      ],
    },
  },
};

export interface OpeningStrategySpec {
  id: string;
  zh: string;
  en: string;
  greetingZh: string;
  greetingEn: string;
}

const OPENING_ANGLES: Array<{
  id: string;
  types: string[]; // empty means suitable for all types
  requiresResume?: boolean;
  zh: string;
  en: string;
}> = [
  {
    id: 'resume_story_entry',
    types: ['mixed', 'technical', 'behavioral', 'case'],
    requiresResume: true,
    zh: '自然点出候选人简历里与本岗位最有关联的一段经历（读懂里面的具体内容，绝不要把“公司·岗位名”机械说成“那件事”），邀请对方先聊聊当时负责的核心内容或最投入的一块，作为破冰锚点。',
    en: 'Naturally mention one specific internship, role, or project from their resume that connects to this position (read its actual content, never treat a bare job title as "that event"), and invite them to walk through the context and what they mainly worked on.',
  },
  {
    id: 'relaxed_checkin_focused_intro',
    types: [],
    zh: '像真人视频会议刚接通一样先温和寒暄一句，用一句话说明今天想聊什么，再请对方用一两分钟重点介绍一下自己和本岗位最相关的背景，不要生硬说“请背自我介绍”。',
    en: 'Open like a real video call with a brief warm check-in, frame what you want to explore today in one short clause, and invite a focused 1-minute overview of the parts of their background most relevant to this role.',
  },
  {
    id: 'role_work_bridge',
    types: ['mixed', 'technical', 'case', 'behavioral'],
    zh: '先用一句大白话点出目标公司这个岗位日常最常碰到的工作内容或挑战，再自然询问候选人过往哪段经历和这类工作最贴近、当时是怎么上手的。',
    en: 'Briefly mention in plain conversational English one real thing this role deals with day-to-day (from the JD), then ask which past experience of theirs feels closest to that work and how they got started.',
  },
  {
    id: 'cross_background_curiosity',
    types: ['mixed', 'hr', 'behavioral'],
    requiresResume: true,
    zh: '带着真诚的好奇心，观察候选人过往简历背景与当前目标公司/岗位之间的联系或跨度，自然询问他当初是怎么积累这段经历的、或者哪部分经验他觉得最能迁移到这个岗位。',
    en: 'With genuine curiosity, notice an interesting bridge or transition between their resume background and this company/role, and ask warmly about that experience or which part of it they feel carries over most.',
  },
  {
    id: 'candidate_choice_anchor',
    types: ['mixed', 'behavioral', 'technical'],
    zh: '把开场的选题权轻松交给候选人：欢迎对方后，请他自己挑一个最近一年最投入、最能代表自己做事方式的项目或实习经历，先讲讲当时的背景和分工。',
    en: 'Give the candidate an easy starting choice: welcome them warmly and ask them to pick one project or work stretch from the past year that best shows how they operate, starting with the context.',
  },
  {
    id: 'motivation_and_timing',
    types: ['hr', 'mixed'],
    zh: '以轻松坦诚的同行聊天口吻切入：聊一聊现阶段是什么契机让他关注到这家公司和这个岗位，以及他期待下一份工作能带来什么成长或挑战。',
    en: 'Open like a candid colleague conversation: ask what caught their attention about this company and role at this point in their journey, or what kind of team and problems they are hoping to step into next.',
  },
  {
    id: 'hands_on_context_start',
    types: ['technical', 'case', 'mixed'],
    requiresResume: true,
    zh: '简洁交代今天会偏重实际项目和思路拆解，然后结合简历里的技术/分析经历，请对方先挑一个自己亲手落地的项目，从问题背景和整体思路开始讲起（不要一上来就高压拷问）。',
    en: 'Briefly mention today will focus on real hands-on depth, then invite them to pick a concrete technical or analytical project from their resume and start by walking through the problem setup.',
  },
  {
    id: 'collaboration_role_start',
    types: ['behavioral', 'mixed'],
    zh: '自然说明今天很想了解他平时在团队里的工作方式，请对方先聊一个最近多人配合完成的项目或任务，说说团队怎么分工、他自己主要承担哪一块。',
    en: 'Mention warmly that you would love to understand how they work with others, and ask them to share a recent team effort, starting with how the work was split and what role they naturally took on.',
  },
];

const GREETING_MICROS: Array<{ zh: string; en: string }> = [
  { zh: '自然问好并简短报出公司和姓名（如“你好，我是XX的XX，很高兴今天聊聊。”）', en: 'Warm simple greeting with name and company (e.g., "Hi, I am X from Y, good to meet you.")' },
  { zh: '像刚连上视频会议一样顺带确认一句听得清不清（如“嗨，你好，声音听得清吗？我是XX的XX。”）', en: 'Natural live video-call check-in (e.g., "Hey there, can you hear me okay? I am X from Y.")' },
  { zh: '先表达欢迎和感谢对方抽空（如“你好呀，感谢今天抽空聊一聊，我是XX的XX。”）', en: 'Welcoming tone thanking them for joining (e.g., "Hello, thanks for making time today. I am X with Y.")' },
  { zh: '干脆利落但礼貌的职场开场（如“你好，我是XX这边负责这个岗位的XX。”）', en: 'Polite, crisp hiring-team intro (e.g., "Hi, I am X on the team here at Y.")' },
  { zh: '轻松拉近距离的同事口吻（如“哈喽，我是XX的XX，别紧张，咱们今天就正常聊。”）', en: 'Relaxed colleague vibe (e.g., "Hi there, X here from Y. Glad we could connect today.")' },
  { zh: '先顺带提一句刚看过对方简历（如“你好，我是XX的XX，刚提前看了下你的简历。”）', en: 'Natural note that you glanced over their resume (e.g., "Hello, I am X from Y, I was just looking over your background.")' },
];

export function selectOpeningStrategy(input: {
  interviewType?: string | null;
  roundRole?: string | null;
  hasResumeEvidence: boolean;
  sessionSeed?: string | null;
  interviewerId: number;
  recentOpenings?: string[];
}): OpeningStrategySpec {
  const normalizedType = String(input.interviewType || 'mixed').trim().toLowerCase();
  const effectiveType = input.roundRole === 'screener'
    ? 'hr'
    : input.roundRole === 'cross'
      ? 'behavioral'
      : input.roundRole === 'executive'
        ? 'mixed'
        : normalizedType;

  let pool = OPENING_ANGLES.filter((angle) => {
    if (angle.requiresResume && !input.hasResumeEvidence) return false;
    if (angle.types.length === 0) return true;
    return angle.types.includes(effectiveType);
  });
  if (pool.length === 0) pool = OPENING_ANGLES.filter((a) => !a.requiresResume);

  const recentCount = (input.recentOpenings || []).filter(Boolean).length;
  const seedBase = `${input.sessionSeed || 'default'}:${input.interviewerId}:${effectiveType}:${recentCount}`;
  // Rotate away from resume-first angles when recent openings already focused heavily on resume projects.
  const recentText = (input.recentOpenings || []).join(' ');
  const recentMentionedResumeHeavily = recentCount >= 1
    && /(看到你|我看你|你之前做过|你之前负责过|saw you|noticed your|on your resume)/i.test(recentText);
  if (recentMentionedResumeHeavily && recentCount % 2 === 1) {
    const nonDirectResume = pool.filter((a) => a.id !== 'resume_story_entry' && a.id !== 'hands_on_context_start');
    if (nonDirectResume.length > 0) pool = nonDirectResume;
  }

  const chosenAngle = pool[deterministicIndex(`${seedBase}:angle`, pool.length)] || OPENING_ANGLES[0];
  const chosenGreeting = GREETING_MICROS[deterministicIndex(`${seedBase}:greeting`, GREETING_MICROS.length)] || GREETING_MICROS[0];

  return {
    id: chosenAngle.id,
    zh: chosenAngle.zh,
    en: chosenAngle.en,
    greetingZh: chosenGreeting.zh,
    greetingEn: chosenGreeting.en,
  };
}

export function buildOpeningUserPrompt(input: {
  language: VoiceLanguage;
  company: string;
  jobTitle: string;
  interviewerName: string;
  strategy: OpeningStrategySpec;
  recentOpenings?: string[];
  hasResumeEvidence: boolean;
}): string {
  const recent = (input.recentOpenings || []).map((line) => line.trim().slice(0, 120)).filter(Boolean).slice(0, 5);
  if (input.language === 'en') {
    const avoidRecent = recent.length > 0
      ? `\nRecent openings this candidate already heard (MUST use a clearly different greeting wording, different angle, and if referencing resume, pick a DIFFERENT experience or let the candidate choose):\n${recent.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
      : '';
    return `You are starting this live interview now as ${input.interviewerName} from ${input.company} for the ${input.jobTitle || 'target'} role.
This is Stage 1 (Warm-up & Context Anchor). Sound like a real, thoughtful human interviewer welcoming the candidate and giving them an easy, natural way to start talking. Do NOT interrogate them aggressively on turn 1 or jump straight to hard ROI pressure.
- Greeting feel for this session: ${input.strategy.greetingEn}
- Opening angle for this session (${input.strategy.id}): ${input.strategy.en}
- Grounding rule: ${input.hasResumeEvidence ? 'Only mention a specific resume item if it fits the chosen angle above; when you do, refer accurately to what they actually worked on, never treat a bare job title as a single "event".' : 'Anchor naturally on the role and let them introduce relevant background.'}
- Output style: ONE single natural spoken paragraph of 2 to 3 short sentences (about 30 to 65 words total), ending with ONE clear, easy-to-answer opening question. Plain conversational punctuation only (periods, commas, question marks). NO blank lines, NO em-dashes, NO quotes for emphasis, NO ellipses, NO clichés like "skip the rehearsed bio".${avoidRecent}`;
  }

  const avoidRecent = recent.length > 0
    ? `\n【候选人最近几次刚听过的开场白（强制去重：严禁再用相同的问候句式、相同的开场问题，如果之前已经点过某个项目，本场要么换简历里另一段经历，要么改从岗位场景/动机/候选人自选切入）】\n${recent.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
    : '';
  return `现在正式开始这场真实面试。你是 ${input.company} 的面试官 ${input.interviewerName}，正在面试 ${input.jobTitle || '目标岗位'}。
当前处于第 1 阶段【破冰与锚定】：请像真人同事刚接通会议一样自然开场，帮候选人进入状态并给出清晰好开口的切入点。严禁第 1 句就高压审讯、逼问投入产出比或让人“拿数据说话”。
- 本场打招呼质感：${input.strategy.greetingZh}
- 本场开场切入角度（${input.strategy.id}）：${input.strategy.zh}
- 简历引用铁律：${input.hasResumeEvidence ? '严格按上面的开场切入角度来定，不需要每次都点简历里的同一个项目；如果提及经历，必须按真实语义自然表述，绝不允许把岗位头衔硬塞成“那件事”。' : '自然围绕目标岗位与候选人过往经历切入。'}
- 表达要求：输出一整段自然口语（不要分段换行），2 到 3 句顺口短句（总共约 45 到 95 字），以 1 个清晰、低门槛、容易展开的问题收尾。标点只用逗号、句号、问号，严禁使用破折号（——）、直角引号（「」）、省略号（……）和“刚扫了眼”“拿数据说话”“省去套话”这类 AI 模板腔。${avoidRecent}`;
}

export function deterministicIndex(seed: string, length: number): number {
  if (length <= 1) return 0;
  const digest = createHash('sha256').update(seed).digest();
  return digest.readUInt32BE(0) % length;
}

function cleanSpokenAnchor(raw: string, language: VoiceLanguage): string | null {
  const withoutPrefix = raw
    .replace(/^(Internship|Work experience|Project|Education|Skills|Resume evidence|ATS Experience|ATS Project|ATS Summary|ATS Skills)\s*:\s*/i, '')
    .replace(/[|｜/\\]+/g, ' ')
    .trim();
  const cleaned = (language === 'zh'
    ? withoutPrefix.replace(/\s*[:：]\s*/g, ' ')
    : withoutPrefix.replace(/\s*[:：]\s*/g, ' - ')
  ).replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length < 3) return null;
  if (/^(internship|work experience|project|education|skills|resume|经历|项目|实习)$/i.test(cleaned)) {
    return null;
  }
  const hasLatinWords = /[A-Za-z]{3,}/.test(cleaned);
  const maxLen = language === 'en' ? 38 : (hasLatinWords ? 34 : 22);
  if (cleaned.length <= maxLen) return cleaned;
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
 * Clean, human-sounding fallback opening used only if the opening LLM stream
 * fails or returns empty text.
 */
const TYPE_SPECIFIC_OPENINGS: Record<'hr' | 'behavioral' | 'technical', { zh: string[]; en: string[] }> = {
  hr: {
    zh: [
      '你好，我是{company}的{name}，很高兴今天和你聊聊。在聊具体经历之前，能先说说现阶段是什么让你对我们{title}这个岗位比较感兴趣吗？',
      '嗨，你好，我是{company}的{name}。今天主要想轻松了解一下你的求职想法，你先简单聊聊最近的经历，以及下一份工作你最看重什么吧？',
      '你好呀，我是{company}的{name}，欢迎参加今天的交流。咱们先从你自己的规划聊起，未来一两年你比较希望往哪个方向积累？',
    ],
    en: [
      'Hi, I am {name} from {company}, nice to meet you. To start our conversation today, what caught your interest about this {title} role at {company}?',
      'Hello, {name} here with {company}, thanks for joining. Could you start by sharing a quick overview of what you are looking for in your next team and why {title} stood out?',
      'Hi there, I am {name} at {company}. Let us start comfortably: how does this {title} opportunity connect with where you hope to grow over the next couple of years?',
    ],
  },
  behavioral: {
    zh: [
      '你好，我是{company}的{name}，很高兴今天连线。今天我们主要聊你在团队里的真实合作经历，先挑一个你印象比较深的多人项目，讲讲当时的背景和你的分工吧。',
      '嗨，你好，我是{company}的{name}。咱们先从一个具体的协作案例聊起吧，最近一年里，哪段需要和不同角色配合的工作让你最有感触？',
      '你好，我是{company}的{name}，欢迎来聊{title}。你可以先挑一次自己推动过的事情，简单说说当时的目标和遇到的最初情况吗？',
    ],
    en: [
      'Hi, I am {name} from {company}, good to meet you. Today we will focus on how you collaborate in practice. To start, could you pick a recent team project and walk me through the setup and your role?',
      'Hello, {name} here with {company}. Let us ease in with a real collaboration story: which multi-person project over the past year taught you the most about working across teams?',
      'Hi, {name} at {company}. Thanks for joining today. Feel free to pick one initiative you helped drive recently and start by setting the context for me.',
    ],
  },
  technical: {
    zh: [
      '你好，我是{company}的{name}，很高兴今天交流。今天我们主要聊项目深度和技术思路，你可以先挑一个最能代表自己实操能力的项目，讲讲当时的业务背景和整体方案吗？',
      '嗨，你好，我是{company}的{name}。针对{title}这边的工作，我们先从你最熟悉的一段项目切入吧，当时你要解决的核心问题是什么，你主要负责哪一块？',
    ],
    en: [
      'Hi, I am {name} from {company}, nice to meet you. Today we will focus on hands-on technical depth. Could you pick a project you worked closely on and walk me through the problem setup first?',
      'Hello, {name} here at {company}. To get us started for {title}, let us pick one technical or analytical piece you personally built and start with the overall architecture or approach.',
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
    planStage?: string | null;
    planDepth?: number | null;
  } = {},
): string {
  const guide = VOICE_STYLE_FILLER_GUIDES[style] ?? VOICE_STYLE_FILLER_GUIDES.balanced;
  const recentOpeners = (options.recentOpeners || []).filter(Boolean);

  if (language === 'en') {
    const antiRepeat = recentOpeners.length > 0
      ? `\n- Anti-repetition: Your recent turns started with ${recentOpeners.map((o) => `"${o}"`).join(', ')}. Do NOT reuse those opening words or the same sentence pattern this turn.`
      : '';
    return `\n\nNATURAL SPOKEN DELIVERY (synthesized directly to live voice — write for the ear, not a document):
- Speaking style: ${guide.en.cadence}
- Keep punctuation clean and human: use only commas, periods, and question marks. NEVER use em-dashes ("—"), ellipses ("..."), slashes (A/B), parentheses, markdown, or quotation marks for emphasis.
- Never use stiff AI or drama clichés ("Based on what you mentioned...", "Thank you for sharing...", "Could you elaborate further...", "Skip the setup", "Give me exact numbers now").
- Active listening without evaluating: in half a sentence, neutrally mirror ONE concrete fact or choice from what the candidate just said (strictly factual, ZERO praise or commentary like "that is smart", "that shows strong ownership", or "that is a clear signal"), then smoothly ask your next logical question in the SAME single paragraph (no blank line breaks).${antiRepeat}`;
  }

  const antiRepeat = recentOpeners.length > 0
    ? `\n- 禁止复读开头：你前几轮已经用过这些起手词：${recentOpeners.map((o) => `“${o}”`).join('、')}。本轮换一种自然的说话方式，不要重复相同开头或句式。`
    : '';
  return `\n\n【真人语音对话质感（直接实时合成语音，像真同事面对面聊天）】
- 说话节奏：${guide.zh.cadence}
- 标点与格式规范：输出一整段连贯口语（严禁分段换行），只用自然的逗号、句号、问号断句。严禁使用破折号（——）、直角引号（「」）、省略号（……）、斜杠（如 A/B、技术/业务）、括号或任何 Markdown 符号。
- 彻底禁用 AI 腔和霸总剧本台词：不要说“基于你刚才提到的”“非常感谢你的分享”“能否进一步阐述”“拿数据说话”“直接给数字”“刚扫了眼你的”“首先/其次”。
- 只复述事实、绝不做点评式夸奖：先用半句平实的话确认你听懂了对方刚做的具体动作或事实（例如“明白，你是先自己搭了初版表格再找研究员复核”），严禁夹带价值评判或总结式吹捧（严禁说“这个做法很务实”“确实能降低配合门槛”“说明你已经在考虑沉淀资产”这类 AI 辅导腔），紧接着在同一段内自然抛出下一个递进问题。${antiRepeat}`;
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
