import { getSupabaseClient } from '@/storage/database/supabase-client';
import type { InterviewVoiceStyle } from './interview-company-context';
import {
  ALL_VOICE_STYLES,
  getDefaultManagedVoices,
  isValidDoubaoVoiceIdFormat,
  normalizeDoubaoVoiceIdInput,
  setRuntimeVoiceCatalogOverride,
  type ManagedDoubaoVoice,
  type VoiceGender,
  type VoiceLanguage,
} from './interview-voice-catalog';

export const DOUBAO_VOICES_CONFIG_TYPE = 'doubao_interview_voices';

const CACHE_TTL_MS = 30_000;
const VALID_STYLE_SET = new Set<string>(ALL_VOICE_STYLES);

export interface StoredVoiceCatalogPayload {
  version: 1;
  updatedAt: string;
  voices: ManagedDoubaoVoice[];
}

export interface ManagedVoiceCatalogSnapshot {
  voices: ManagedDoubaoVoice[];
  source: 'database' | 'default';
  updatedAt: string | null;
}

export class VoiceStoreValidationError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'VoiceStoreValidationError';
    this.status = status;
  }
}

let cachedSnapshot: ManagedVoiceCatalogSnapshot | null = null;
let cachedAt = 0;
let inflightLoad: Promise<ManagedVoiceCatalogSnapshot> | null = null;

function sanitizeStyles(raw: unknown): InterviewVoiceStyle[] {
  if (!Array.isArray(raw)) return ['balanced'];
  const cleaned = raw
    .map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
    .filter((item): item is InterviewVoiceStyle => VALID_STYLE_SET.has(item));
  const unique = [...new Set(cleaned)];
  return unique.length > 0 ? unique : ['balanced'];
}

function normalizeLanguage(raw: unknown): VoiceLanguage {
  return raw === 'en' ? 'en' : 'zh';
}

function normalizeGender(raw: unknown): VoiceGender {
  return raw === 'female' ? 'female' : 'male';
}

export function normalizeManagedVoiceList(rawVoices: unknown): ManagedDoubaoVoice[] {
  if (!Array.isArray(rawVoices)) return [];
  const seen = new Set<string>();
  const result: ManagedDoubaoVoice[] = [];

  for (const item of rawVoices) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const rawId = typeof record.id === 'string' ? record.id : '';
    const id = normalizeDoubaoVoiceIdInput(rawId);
    if (!id || !isValidDoubaoVoiceIdFormat(id)) continue;

    const language = normalizeLanguage(record.language);
    const key = `${language}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const label = typeof record.label === 'string' && record.label.trim()
      ? record.label.trim().slice(0, 60)
      : id;
    const note = typeof record.note === 'string' && record.note.trim()
      ? record.note.trim().slice(0, 160)
      : undefined;

    result.push({
      id,
      language,
      gender: normalizeGender(record.gender),
      styles: sanitizeStyles(record.styles),
      label,
      note,
      enabled: record.enabled !== false,
      isDefault: Boolean(record.isDefault),
    });
  }

  return ensureDefaultFlagsPerLanguage(result);
}

function ensureDefaultFlagsPerLanguage(voices: ManagedDoubaoVoice[]): ManagedDoubaoVoice[] {
  const next = voices.map((v) => ({ ...v, styles: [...v.styles] }));
  for (const lang of ['zh', 'en'] as const) {
    const enabledOfLang = next.filter((v) => v.language === lang && v.enabled);
    let foundDefault = false;
    for (const v of next) {
      if (v.language !== lang) continue;
      if (v.isDefault && v.enabled && !foundDefault) {
        foundDefault = true;
      } else {
        v.isDefault = false;
      }
    }
    if (!foundDefault && enabledOfLang.length > 0) {
      enabledOfLang[0].isDefault = true;
    }
  }
  return next;
}

export function validateManagedVoicePool(voices: ManagedDoubaoVoice[]): void {
  for (const lang of ['zh', 'en'] as const) {
    const enabledCount = voices.filter((v) => v.language === lang && v.enabled).length;
    if (enabledCount < 1) {
      throw new VoiceStoreValidationError(
        lang === 'zh'
          ? '中文面试池至少需要保留 1 个启用状态的音色，避免面试无声'
          : '英文面试池至少需要保留 1 个启用状态的音色，避免面试无声',
        400,
      );
    }
  }
}

function applySnapshotToMemory(snapshot: ManagedVoiceCatalogSnapshot): ManagedVoiceCatalogSnapshot {
  cachedSnapshot = {
    source: snapshot.source,
    updatedAt: snapshot.updatedAt,
    voices: snapshot.voices.map((v) => ({ ...v, styles: [...v.styles] })),
  };
  cachedAt = Date.now();
  setRuntimeVoiceCatalogOverride(snapshot.source === 'database' ? snapshot.voices : null);
  return cachedSnapshot;
}

export function invalidateRuntimeVoiceCatalogCache(): void {
  cachedSnapshot = null;
  cachedAt = 0;
  inflightLoad = null;
}

export async function loadManagedDoubaoVoices(
  options: { forceRefresh?: boolean } = {},
): Promise<ManagedVoiceCatalogSnapshot> {
  const now = Date.now();
  if (!options.forceRefresh && cachedSnapshot && now - cachedAt < CACHE_TTL_MS) {
    return cachedSnapshot;
  }
  if (!options.forceRefresh && inflightLoad) {
    return inflightLoad;
  }

  const run = (async (): Promise<ManagedVoiceCatalogSnapshot> => {
    const client = getSupabaseClient();
    const { data, error } = await client
      .from('job_configs')
      .select('id, config_value, updated_at, created_at')
      .eq('config_type', DOUBAO_VOICES_CONFIG_TYPE)
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: false })
      .limit(1);

    if (error) {
      throw new Error(`读取豆包音色配置失败: ${error.message}`);
    }

    const row = data?.[0];
    if (!row || typeof row.config_value !== 'string' || !row.config_value.trim()) {
      return applySnapshotToMemory({
        voices: getDefaultManagedVoices(),
        source: 'default',
        updatedAt: null,
      });
    }

    try {
      const parsed = JSON.parse(row.config_value) as Partial<StoredVoiceCatalogPayload> | ManagedDoubaoVoice[];
      const rawList = Array.isArray(parsed) ? parsed : parsed?.voices;
      const normalized = normalizeManagedVoiceList(rawList);
      if (normalized.length === 0) {
        return applySnapshotToMemory({
          voices: getDefaultManagedVoices(),
          source: 'default',
          updatedAt: null,
        });
      }
      const updatedAt = (!Array.isArray(parsed) && typeof parsed?.updatedAt === 'string')
        ? parsed.updatedAt
        : (row.updated_at || row.created_at || null);
      return applySnapshotToMemory({
        voices: normalized,
        source: 'database',
        updatedAt,
      });
    } catch (parseErr) {
      console.warn('[Doubao Voices] Stored config JSON invalid, falling back to default catalog:', parseErr);
      return applySnapshotToMemory({
        voices: getDefaultManagedVoices(),
        source: 'default',
        updatedAt: null,
      });
    }
  })();

  inflightLoad = run;
  try {
    return await run;
  } finally {
    if (inflightLoad === run) {
      inflightLoad = null;
    }
  }
}

/**
 * Lightweight runtime loader for interview chat/TTS paths.
 * Never throws so an intermittent DB blip cannot break live interviews.
 */
export async function ensureRuntimeVoiceCatalogLoaded(): Promise<void> {
  try {
    await loadManagedDoubaoVoices();
  } catch (error) {
    console.warn('[Doubao Voices] Failed to refresh runtime voice catalog, keeping fallback:', error);
  }
}

export async function saveManagedDoubaoVoices(
  voices: ManagedDoubaoVoice[],
): Promise<ManagedVoiceCatalogSnapshot> {
  const normalized = normalizeManagedVoiceList(voices);
  validateManagedVoicePool(normalized);

  const nowIso = new Date().toISOString();
  const payload: StoredVoiceCatalogPayload = {
    version: 1,
    updatedAt: nowIso,
    voices: normalized,
  };
  const serialized = JSON.stringify(payload);
  const client = getSupabaseClient();

  const { data: existingRows, error: queryError } = await client
    .from('job_configs')
    .select('id')
    .eq('config_type', DOUBAO_VOICES_CONFIG_TYPE)
    .order('id', { ascending: true });

  if (queryError) {
    throw new Error(`查询现有音色配置失败: ${queryError.message}`);
  }

  if (existingRows && existingRows.length > 0) {
    const primaryId = existingRows[0].id;
    const { error: updateError } = await client
      .from('job_configs')
      .update({
        config_value: serialized,
        sort_order: 1,
        is_active: true,
        updated_at: nowIso,
      })
      .eq('id', primaryId);
    if (updateError) {
      throw new Error(`保存豆包音色配置失败: ${updateError.message}`);
    }
    if (existingRows.length > 1) {
      const staleIds = existingRows.slice(1).map((r) => r.id);
      await client.from('job_configs').delete().in('id', staleIds);
    }
  } else {
    const { error: insertError } = await client
      .from('job_configs')
      .insert({
        config_type: DOUBAO_VOICES_CONFIG_TYPE,
        config_value: serialized,
        sort_order: 1,
        is_active: true,
        updated_at: nowIso,
      });
    if (insertError) {
      throw new Error(`写入豆包音色配置失败: ${insertError.message}`);
    }
  }

  return applySnapshotToMemory({
    voices: normalized,
    source: 'database',
    updatedAt: nowIso,
  });
}

export async function resetManagedDoubaoVoices(): Promise<ManagedVoiceCatalogSnapshot> {
  const client = getSupabaseClient();
  const { error } = await client
    .from('job_configs')
    .delete()
    .eq('config_type', DOUBAO_VOICES_CONFIG_TYPE);

  if (error) {
    throw new Error(`重置豆包音色配置失败: ${error.message}`);
  }

  return applySnapshotToMemory({
    voices: getDefaultManagedVoices(),
    source: 'default',
    updatedAt: null,
  });
}

export interface AddVoiceInput {
  id: string;
  language: VoiceLanguage;
  gender: VoiceGender;
  label: string;
  styles: InterviewVoiceStyle[];
  note?: string;
  enabled?: boolean;
  isDefault?: boolean;
}

export function applyAddVoice(
  current: ManagedDoubaoVoice[],
  input: AddVoiceInput,
): ManagedDoubaoVoice[] {
  const id = normalizeDoubaoVoiceIdInput(input.id || '');
  if (!id || !isValidDoubaoVoiceIdFormat(id)) {
    throw new VoiceStoreValidationError('音色 ID 格式无效，请填写豆包官方 Voice ID（仅限字母、数字、下划线、连字符或点号）', 400);
  }
  const language: VoiceLanguage = input.language === 'en' ? 'en' : 'zh';
  const duplicate = current.some((v) => v.language === language && v.id === id);
  if (duplicate) {
    throw new VoiceStoreValidationError(`该${language === 'zh' ? '中文' : '英文'}池中已存在音色 ${id}`, 409);
  }
  const label = (input.label || '').trim().slice(0, 60);
  if (!label) {
    throw new VoiceStoreValidationError('请填写音色显示名称', 400);
  }
  const styles = sanitizeStyles(input.styles);
  const enabled = input.isDefault ? true : input.enabled !== false;

  const next = current.map((v) => ({
    ...v,
    styles: [...v.styles],
    isDefault: input.isDefault && v.language === language ? false : v.isDefault,
  }));

  next.push({
    id,
    language,
    gender: input.gender === 'female' ? 'female' : 'male',
    label,
    styles,
    note: input.note?.trim().slice(0, 160) || undefined,
    enabled,
    isDefault: Boolean(input.isDefault),
  });

  const normalized = ensureDefaultFlagsPerLanguage(next);
  validateManagedVoicePool(normalized);
  return normalized;
}

export interface UpdateVoiceInput {
  id: string;
  language: VoiceLanguage;
  label?: string;
  gender?: VoiceGender;
  styles?: InterviewVoiceStyle[];
  note?: string;
  enabled?: boolean;
  isDefault?: boolean;
}

export function applyUpdateVoice(
  current: ManagedDoubaoVoice[],
  input: UpdateVoiceInput,
): ManagedDoubaoVoice[] {
  const id = normalizeDoubaoVoiceIdInput(input.id || '');
  const language: VoiceLanguage = input.language === 'en' ? 'en' : 'zh';
  const idx = current.findIndex((v) => v.language === language && v.id === id);
  if (idx === -1) {
    throw new VoiceStoreValidationError(`未找到音色 ${id}`, 404);
  }

  const next = current.map((v) => ({ ...v, styles: [...v.styles] }));
  const target = next[idx];

  if (input.label !== undefined) {
    const trimmed = input.label.trim().slice(0, 60);
    if (!trimmed) throw new VoiceStoreValidationError('音色显示名称不能为空', 400);
    target.label = trimmed;
  }
  if (input.gender !== undefined) {
    target.gender = input.gender === 'female' ? 'female' : 'male';
  }
  if (input.styles !== undefined) {
    target.styles = sanitizeStyles(input.styles);
  }
  if (input.note !== undefined) {
    target.note = input.note.trim().slice(0, 160) || undefined;
  }
  if (input.enabled !== undefined) {
    target.enabled = Boolean(input.enabled);
    if (!target.enabled) target.isDefault = false;
  }
  if (input.isDefault === true) {
    for (const v of next) {
      if (v.language === language) v.isDefault = false;
    }
    target.enabled = true;
    target.isDefault = true;
  }

  const normalized = ensureDefaultFlagsPerLanguage(next);
  validateManagedVoicePool(normalized);
  return normalized;
}

export function applyDeleteVoice(
  current: ManagedDoubaoVoice[],
  idRaw: string,
  language: VoiceLanguage,
): ManagedDoubaoVoice[] {
  const id = normalizeDoubaoVoiceIdInput(idRaw || '');
  const targetLang: VoiceLanguage = language === 'en' ? 'en' : 'zh';
  const exists = current.some((v) => v.language === targetLang && v.id === id);
  if (!exists) {
    throw new VoiceStoreValidationError(`未找到音色 ${id}`, 404);
  }
  const remaining = current
    .filter((v) => !(v.language === targetLang && v.id === id))
    .map((v) => ({ ...v, styles: [...v.styles] }));
  const normalized = ensureDefaultFlagsPerLanguage(remaining);
  validateManagedVoicePool(normalized);
  return normalized;
}
