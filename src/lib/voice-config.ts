import {
  getPersona,
  resolveEffectiveInterviewerVoiceStyle,
  type Interviewer,
  type InterviewerArchetype,
} from './interviewers';
import type { InterviewVoiceSource, InterviewVoiceStyle } from './interview-company-context';
import { selectInterviewVoice, type VoiceLanguage } from './interview-voice-catalog';

export interface InterviewerVoiceConfig {
  voice: string;
  speechRate: number;
  loudnessRate: number;
  pitch: number;
  pauseMs: number;
  voiceStyle: InterviewVoiceStyle;
  voiceSource: InterviewVoiceSource;
}

export type { VoiceLanguage } from './interview-voice-catalog';

const SPEECH_PROFILES: Record<InterviewerArchetype, Omit<InterviewerVoiceConfig, 'voice'>> = {
  ice_tech: { speechRate: -3, loudnessRate: 0, pitch: 0, pauseMs: 240, voiceStyle: 'analytical', voiceSource: 'job_fallback' },
  pressure_finance: { speechRate: 6, loudnessRate: 2, pitch: 0, pauseMs: 200, voiceStyle: 'direct', voiceSource: 'job_fallback' },
  warm_mentor: { speechRate: 2, loudnessRate: 0, pitch: 0, pauseMs: 280, voiceStyle: 'warm', voiceSource: 'job_fallback' },
  creative_eclectic: { speechRate: 4, loudnessRate: 0, pitch: 0, pauseMs: 230, voiceStyle: 'creative', voiceSource: 'job_fallback' },
  culture_guardian: { speechRate: 0, loudnessRate: 0, pitch: 0, pauseMs: 280, voiceStyle: 'balanced', voiceSource: 'job_fallback' },
  silent_executive: { speechRate: -6, loudnessRate: 0, pitch: 0, pauseMs: 340, voiceStyle: 'executive', voiceSource: 'job_fallback' },
};

export function assignSessionVoiceConfigs(
  interviewers: Interviewer[],
  language: VoiceLanguage,
  companyVoice?: { style: InterviewVoiceStyle; source: InterviewVoiceSource },
  sessionSeed?: string | null,
): Map<number, InterviewerVoiceConfig> {
  const taken = new Set<string>();
  const assigned = new Map<number, InterviewerVoiceConfig>();
  for (const [slot, interviewer] of interviewers.entries()) {
    const persona = getPersona(interviewer.id);
    const style = resolveEffectiveInterviewerVoiceStyle(interviewer, companyVoice ?? null);
    const gender = interviewer.gender === 'female' ? 'female' : 'male';
    const voice = selectInterviewVoice({
      language,
      style,
      archetype: persona.archetype,
      gender,
      interviewerId: interviewer.id,
      slot,
      taken,
      sessionSeed,
    });
    taken.add(voice);
    assigned.set(interviewer.id, {
      voice,
      ...SPEECH_PROFILES[persona.archetype],
      voiceStyle: style,
      voiceSource: companyVoice?.source ?? 'job_fallback',
    });
  }
  return assigned;
}

export function getInterviewerVoiceConfig(
  interviewer: Interviewer,
  language: VoiceLanguage,
  sessionInterviewers?: Interviewer[],
  companyVoice?: { style: InterviewVoiceStyle; source: InterviewVoiceSource },
  sessionSeed?: string | null,
): InterviewerVoiceConfig {
  const session = sessionInterviewers?.length ? sessionInterviewers : [interviewer];
  return assignSessionVoiceConfigs(session, language, companyVoice, sessionSeed).get(interviewer.id)
    || assignSessionVoiceConfigs([interviewer], language, companyVoice, sessionSeed).get(interviewer.id)!;
}
