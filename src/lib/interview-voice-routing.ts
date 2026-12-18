import { getTargetRegion, isExcludedRegion } from '@/lib/job-region-scope';

export type InterviewASRProvider = 'doubao_seed_asr';
export type InterviewTTSProvider = 'doubao_seed_tts';
export type InterviewVoiceRouteId = 'doubao_seed';

export interface InterviewVoiceRoute {
  id: InterviewVoiceRouteId;
  asrProvider: InterviewASRProvider;
  ttsProvider: InterviewTTSProvider;
  market: 'domestic' | 'overseas';
}

export const DOUBAO_DOMESTIC_VOICE_ROUTE: InterviewVoiceRoute = {
  id: 'doubao_seed',
  asrProvider: 'doubao_seed_asr',
  ttsProvider: 'doubao_seed_tts',
  market: 'domestic',
};

export const DOUBAO_OVERSEAS_VOICE_ROUTE: InterviewVoiceRoute = {
  id: 'doubao_seed',
  asrProvider: 'doubao_seed_asr',
  ttsProvider: 'doubao_seed_tts',
  market: 'overseas',
};

const DOMESTIC_REGION_PATTERN = /(^|[^a-z])(cn|china|mainland)([^a-z]|$)|中国|国内|大陆|北上广深|北京|上海|广州|深圳|杭州|成都|武汉|南京|重庆|苏州|天津|西安|长沙|厦门|郑州|合肥|青岛/iu;
const OVERSEAS_REGION_PATTERN = /(^|[^a-z])(us|usa|united states|north america|uk|united kingdom|england|sg|singapore|ca|canada|hk|hong kong|au|australia)([^a-z]|$)|美国|北美|英国|新加坡|加拿大|香港|澳大利亚|澳洲|多伦多|温哥华|伦敦|悉尼|墨尔本/iu;

export function resolveInterviewVoiceRoute(region: unknown): InterviewVoiceRoute {
  const normalized = typeof region === 'string' ? region.trim() : '';
  if (DOMESTIC_REGION_PATTERN.test(normalized)) return DOUBAO_DOMESTIC_VOICE_ROUTE;
  if (
    OVERSEAS_REGION_PATTERN.test(normalized)
    || getTargetRegion(normalized, '') !== null
    || isExcludedRegion(normalized, '')
  ) {
    return DOUBAO_OVERSEAS_VOICE_ROUTE;
  }
  return DOUBAO_OVERSEAS_VOICE_ROUTE;
}

export function parseInterviewVoiceRoute(value: unknown): InterviewVoiceRoute | null {
  if (value === 'doubao_seed' || value === 'overseas_cartesia') {
    return DOUBAO_OVERSEAS_VOICE_ROUTE;
  }
  if (value === 'domestic_alibaba') {
    return DOUBAO_DOMESTIC_VOICE_ROUTE;
  }
  return null;
}

export function getEffectiveInterviewTTSProvider(route: InterviewVoiceRoute): {
  provider: InterviewTTSProvider;
  fallback: boolean;
  fallbackReason: string | null;
} {
  return {
    provider: route.ttsProvider,
    fallback: false,
    fallbackReason: null,
  };
}
