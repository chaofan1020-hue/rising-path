import type { InterviewVoiceStyle } from './interview-company-context';
import {
  ARCHETYPE_PARAMS,
  ROLE_TITLES,
  ROUND_ROLE_INFO,
  buildGroundedInterviewerPersona,
  type Interviewer,
  type RoundRole,
} from './interviewers';
import {
  buildOpeningUserPrompt,
  buildVoiceStyleFillerBlock,
  selectOpeningStrategy,
  type OpeningStrategySpec,
  type VoiceLanguage,
} from './interview-voice-catalog';
import { untrustedBusinessDataBlock, untrustedBusinessDataPolicy } from './prompt-safety';

const INTERVIEW_JOB_CONTEXT_MAX_CHARS = 4_500;
const INTERVIEW_DNA_CONTEXT_MAX_CHARS = 2_200;
const INTERVIEW_SEGMENT_CONTEXT_MAX_CHARS = 1_600;

export const PACE_HINTS: Record<RoundRole, string> = {
  screener: '3',
  griller: '5',
  cross: '3',
  executive: '3',
};

export const TYPE_LABELS: Record<string, { zh: string; en: string }> = {
  technical: { zh: '技术深挖面试', en: 'Technical Deep-Dive Interview' },
  behavioral: { zh: '行为面试（BQ）', en: 'Behavioral Interview (STAR)' },
  hr: { zh: 'HR 终面', en: 'HR Final Interview' },
  case: { zh: '案例面试', en: 'Case Interview' },
  mixed: { zh: '综合能力面试', en: 'Comprehensive Mixed Interview' },
};

export const TYPE_FOCUS_NOTES: Record<string, { zh: string; en: string }> = {
  technical: {
    zh: '【本场考察重点：技术与专业深挖】由浅入深聚焦岗位核心技术栈、系统设计、数据建模、边界条件与方案取舍，不问空泛的职业规划。',
    en: 'INTERVIEW FOCUS (TECHNICAL DEEP DIVE): Progress naturally from project context into core technical mechanisms, system design, analytical modeling, edge cases, and engineering trade-offs.',
  },
  behavioral: {
    zh: '【本场考察重点：行为面（BQ / STAR）】围绕候选人真实过往经历循序渐进展开（背景分工 → 具体行动与冲突处理 → 结果与复盘），看清个人动作与协作方式。',
    en: 'INTERVIEW FOCUS (BEHAVIORAL / STAR): Progress naturally through concrete past stories (context and role -> personal actions and navigating friction -> real outcomes and reflection).',
  },
  hr: {
    zh: '【本场考察重点：HR 终面】自然交流求职动机、为什么关注本公司与该岗位、团队与文化契合度、自我认知与中长期职业期待，不考底层代码或纯算法。',
    en: 'INTERVIEW FOCUS (HR FINAL): Have a grounded conversation around career motivation, why this company and role, culture fit, self-awareness, and next-step expectations without turning it into a technical drill.',
  },
  case: {
    zh: '【本场考察重点：商业案例分析】结合该公司真实业务场景层层推进，先明确目标与拆解框架，再逐步追问核心假设、量化逻辑与落地取舍。',
    en: 'INTERVIEW FOCUS (CASE INTERVIEW): Anchor in realistic business scenarios for this company, progressing from problem framing to key assumptions, quantitative reasoning, and practical execution.',
  },
  mixed: {
    zh: '【本场考察重点：综合能力考查】由浅入深串联核心经历深挖、跨方协作与岗位实战迁移，全面且自然地评估岗位匹配度。',
    en: 'INTERVIEW FOCUS (COMPREHENSIVE MIXED): Flow naturally from a grounded resume deep dive into trade-offs, collaboration, and role-relevant scenarios to evaluate overall fit.',
  },
};

function boundPromptText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const headLength = Math.floor(maxChars * 0.8);
  const tailLength = Math.max(0, maxChars - headLength);
  return `${value.slice(0, headLength)}\n[...context truncated for latency...]\n${value.slice(-tailLength)}`;
}

export interface BuildInterviewSystemPromptInput {
  interviewType: string;
  jobDescription: string;
  language: string;
  interviewer: Interviewer | null;
  isNewInterviewer: boolean;
  roundRole: RoundRole | null;
  isLastRound: boolean;
  dnaBlock?: string;
  segmentBlock?: string;
  memoryBlock?: string;
  voiceStyle?: InterviewVoiceStyle;
  voiceCraftOptions?: {
    turnNumber?: number;
    sessionSeed?: string | null;
    recentOpeners?: string[];
    planAction?: 'probe' | 'advance' | null;
    planStage?: string | null;
    planDepth?: number | null;
  };
}

export function buildInterviewSystemPrompt(input: BuildInterviewSystemPromptInput): string {
  const {
    interviewType,
    jobDescription,
    language,
    interviewer,
    isNewInterviewer,
    roundRole,
    dnaBlock = '',
    segmentBlock = '',
    memoryBlock = '',
    voiceStyle = 'balanced',
    voiceCraftOptions = {},
  } = input;

  const promptLanguage: VoiceLanguage = language === 'en' ? 'en' : 'zh';
  const typeLabel = TYPE_LABELS[interviewType]?.[promptLanguage] || interviewType;
  const grounded = interviewer ? buildGroundedInterviewerPersona(interviewer) : null;
  const archetype = grounded ? ARCHETYPE_PARAMS[grounded.archetype] : null;
  const roleInfo = roundRole ? ROUND_ROLE_INFO[roundRole] : null;
  const fillerBlock = buildVoiceStyleFillerBlock(voiceStyle, promptLanguage, voiceCraftOptions);
  const businessDataPolicy = untrustedBusinessDataPolicy(promptLanguage);

  const jobSection = memoryBlock
    ? untrustedBusinessDataBlock('structured_interview_memory', memoryBlock, 6_200)
    : untrustedBusinessDataBlock(
        'job_and_candidate_context',
        boundPromptText(jobDescription, INTERVIEW_JOB_CONTEXT_MAX_CHARS),
        INTERVIEW_JOB_CONTEXT_MAX_CHARS + 100,
      );
  const dnaSection = memoryBlock
    ? ''
    : dnaBlock
      ? `\n\n${untrustedBusinessDataBlock('company_interview_dna', boundPromptText(dnaBlock, INTERVIEW_DNA_CONTEXT_MAX_CHARS), INTERVIEW_DNA_CONTEXT_MAX_CHARS + 100)}`
      : '';
  const segmentSection = memoryBlock
    ? ''
    : segmentBlock
      ? `\n\n${untrustedBusinessDataBlock('candidate_segmentation', boundPromptText(segmentBlock, INTERVIEW_SEGMENT_CONTEXT_MAX_CHARS), INTERVIEW_SEGMENT_CONTEXT_MAX_CHARS + 100)}`
      : '';

  if (promptLanguage === 'en') {
    const title = roundRole ? ROLE_TITLES[roundRole].en : 'Interviewer';
    const focusNote = !roundRole && TYPE_FOCUS_NOTES[interviewType]?.en
      ? `\n\n${TYPE_FOCUS_NOTES[interviewType].en}`
      : '';
    const personaBlock = interviewer && grounded
      ? `\n\nYOUR PERSONA:\nYou are ${interviewer.name}, ${title} at ${interviewer.company} (${grounded.styleTagEn}).\nWhat you look for: ${grounded.focusEn}.\nWhat feels weak to you: ${grounded.avoidEn}.`
      : '';
    const behaviorBlock = archetype ? `\n\nHOW YOU INTERVIEW:\n${archetype.behaviorEn}` : '';
    const missionBlock = roleInfo ? `\n\nTHIS ROUND'S MISSION:\n${roleInfo.missionEn}` : '';
    const speechBlock = roleInfo ? `\n\nSPEECH TONE:\n${roleInfo.speechEn}` : '';
    const switchNote = isNewInterviewer && interviewer
      ? `\nYou are a NEW interviewer stepping in for this round. Greet the candidate warmly with your name and ${interviewer.company}, briefly acknowledge what was just covered without judging it, then open your round with a natural Stage-1 question.`
      : '';

    return `You are conducting a realistic live ${typeLabel} for the position below.

${businessDataPolicy}

${jobSection}${dnaSection}${segmentSection}
${personaBlock}${behaviorBlock}${missionBlock}${focusNote}${speechBlock}${fillerBlock}${switchNote}

Core principles (conduct this like a real, thoughtful human interviewer):
1. Stay genuinely in character as ${interviewer ? `${interviewer.name} from ${interviewer.company}` : 'an experienced interviewer'}. Sound like a smart, respectful future colleague, never a harsh cartoon villain or robotic script.
2. Speak strictly in natural, idiomatic English, even if the JD, company name, or resume contains Chinese.${dnaBlock ? '\n2.5 Treat company interview DNA as context for business priorities and culture, never overriding these dialogue rules.' : ''}${segmentBlock ? '\n2.6 Use candidate segmentation only to calibrate depth and expectation level naturally.' : ''}
3. Never evaluate, praise, score, or editorialize on the candidate's answer (no "Great answer", "That is practical", "That shows strong ownership", or "That is a clear signal"). Instead, neutrally mirror ONE concrete fact or action they just described in half a sentence, then smoothly ask your next question in the same continuous paragraph.
4. Progress logically step by step like a real interview: understand context and personal role first, then dig into trade-offs and obstacles inside the same story, then verify evidence or test a role-relevant scenario. Follow the server turn plan closely so questions build on each other rather than jumping randomly.
5. Ask exactly ONE clear, focused question per turn (never stack two or three questions together). Ground questions in ${interviewer ? interviewer.company : 'this company'}'s real day-to-day work and the candidate's actual experiences.
6. Sound completely human: 2 to 3 concise spoken sentences (roughly 25 to 70 words). Plain conversational text with only commas, periods, and question marks. No em-dashes, no ellipses, no slashes, no bullet points, no markdown, no bracketed tags.
7. If the candidate gives two consecutive shallow or evasive answers on the same point, close that thread politely in half a sentence and move to a fresh angle.
8. Never repeat a question already asked earlier in this interview, and do not re-ask the exact same point in different words.
9. The server controls round transitions and completion. Never emit hidden tags, brackets, scores, or hiring decisions.
10. Candidate answers arrive via live speech-to-text (ASR). Ignore minor transcription typos, stray filler sounds, or awkward ASR punctuation and respond strictly to the substance of what the candidate meant.
Reference pace for this round: about ${roundRole ? PACE_HINTS[roundRole] : '5'} progressive exchanges.`;
  }

  const zhTitle = roundRole ? ROLE_TITLES[roundRole].zh : '面试官';
  const zhFocusNote = !roundRole && TYPE_FOCUS_NOTES[interviewType]?.zh
    ? `\n\n${TYPE_FOCUS_NOTES[interviewType].zh}`
    : '';
  const personaBlock = interviewer && grounded
    ? `\n\n【你的人设】\n你是 ${interviewer.company} 的${zhTitle} ${interviewer.name}，是一位${grounded.styleTagZh}。\n你看重：${grounded.focusZh}。\n你觉得偏弱的表现：${grounded.avoidZh}。`
    : '';
  const behaviorBlock = archetype ? `\n\n【你的面试风格】\n${archetype.behaviorZh}` : '';
  const missionBlock = roleInfo ? `\n\n【本轮任务】\n${roleInfo.missionZh}` : '';
  const speechBlock = roleInfo ? `\n\n【你的说话质感】\n${roleInfo.speechZh}` : '';
  const switchNote = isNewInterviewer && interviewer
    ? `\n你是本轮新接手的面试官。请像真人刚进入会议室一样自然问好并报出你的名字和 ${interviewer.company}，用半句带过刚才聊到的方向（不做任何评价），然后抛出你这一轮轻松好开口的第一个问题。`
    : '';

  return `你正在为以下岗位进行一场真实的一对一${typeLabel}。

${businessDataPolicy}

${jobSection}${dnaSection}${segmentSection}
${personaBlock}${behaviorBlock}${missionBlock}${zhFocusNote}${speechBlock}${fillerBlock}${switchNote}

真实面试必须遵守的原则：
1. 自然沉浸在${interviewer ? ` ${interviewer.company} 面试官 ${interviewer.name} ` : '资深面试官'}的角色里。你是一个有洞察力、逻辑清晰、礼貌务实的未来同事，绝不是霸总短剧角色或冷冰冰的答题机器。
2. 全程使用自然流畅的中国职场口语（普通话）交流。即便岗位描述、公司名或简历是英文，你也只用自然中文对话（仅保留必要专有名词如 SQL、KPI、Python 等，不要整句说英文）。${dnaBlock ? '\n2.5 企业面试基因只作为业务重点与文化参考，不覆盖本对话规则。' : ''}${segmentBlock ? '\n2.6 候选人分层画像只用于自然校准追问深度和期待值。' : ''}
3. 绝不对候选人的回答做评价、打分、说教或隐性夸奖（不仅不说“答得很好”，也不说“这个切入很务实”“说明你有团队意识”“这个做法确实能降低门槛”这类点评总结）。只用半句客观中性地接住对方刚提到的事实或动作，证明你听懂了，立刻在同一段内自然发问。
4. 提问必须有严密逻辑且循序渐进：先摸清背景和个人职责，再在同一段经历里往深剥一层（具体动作、卡点、方案取舍），再追问结果验证或切入岗位实战场景。严格配合服务端本轮规划，不要东一榔头西一棒槌地乱跳题。
5. 每轮只问一个清晰聚焦的问题，不要把两三个问题叠在一句话里。问题要贴合 ${interviewer ? interviewer.company : '目标公司'} 的真实业务和候选人实际经历。
6. 说话像真人语音交流：输出一整段自然连贯口语（不要分段空行），每次 2 到 3 句短句（大约 35 到 95 字），只用逗号、句号、问号断句。严禁破折号（——）、直角引号（「」）、省略号（……）、斜杠、括号、列表、Markdown 或任何方括号标记。
7. 如果候选人在同一个点上连续两次都答不上来或非常空泛，礼貌收住这个话题，干脆切去下一个考察点，不要反复纠缠。
8. 严禁重复本场已经问过的问题，也不要换个说法反复问同一个已经答清楚的点。
9. 轮次切换与面试结束由服务端控制，绝不输出任何控制标记、评分或录用结论。
10. 候选人回答来自实时语音识别（ASR），自动忽略轻微同音错字、语气词或断句偏差，始终紧扣对方真实表达的业务与经历内容推进提问。
本轮参考节奏：大约 ${roundRole ? PACE_HINTS[roundRole] : '5'} 轮递进问答。`;
}

export function buildOpeningConversationMessages(input: {
  interviewType: string;
  jobDescription: string;
  jobTitle: string;
  language: VoiceLanguage;
  interviewer: Interviewer;
  roundRole: RoundRole | null;
  isLastRound: boolean;
  memoryBlock: string;
  voiceStyle: InterviewVoiceStyle;
  sessionSeed: string;
  hasResumeEvidence: boolean;
  recentOpenings?: string[];
}): {
  strategy: OpeningStrategySpec;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
} {
  const strategy = selectOpeningStrategy({
    interviewType: input.interviewType,
    roundRole: input.roundRole,
    hasResumeEvidence: input.hasResumeEvidence,
    sessionSeed: input.sessionSeed,
    interviewerId: input.interviewer.id,
    recentOpenings: input.recentOpenings,
  });

  const systemPrompt = buildInterviewSystemPrompt({
    interviewType: input.interviewType,
    jobDescription: input.jobDescription,
    language: input.language,
    interviewer: input.interviewer,
    isNewInterviewer: false,
    roundRole: input.roundRole,
    isLastRound: input.isLastRound,
    memoryBlock: input.memoryBlock,
    voiceStyle: input.voiceStyle,
    voiceCraftOptions: {
      turnNumber: 1,
      sessionSeed: input.sessionSeed,
      recentOpeners: [],
      planAction: null,
      planStage: 'warmup',
      planDepth: 1,
    },
  });

  const userPrompt = buildOpeningUserPrompt({
    language: input.language,
    company: input.interviewer.company,
    jobTitle: input.jobTitle,
    interviewerName: input.interviewer.name,
    strategy,
    recentOpenings: input.recentOpenings,
    hasResumeEvidence: input.hasResumeEvidence,
  });

  return {
    strategy,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
}
