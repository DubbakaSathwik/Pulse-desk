import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { getApps, getApp, initializeApp as initAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MODEL = 'gemini-3.5-flash-lite';
const MODEL_RESEARCH = 'gemini-helium';
const NVIDIA_RERANK_MODEL = 'nvidia/nemotron-3.5-rerank-1b';
const NVIDIA_RERANK_URL =
  'https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-rerank-1b/reranking';
const NVIDIA_RERANK_FALLBACK_URL = 'https://integrate.api.nvidia.com/v1/ranking';
const NVIDIA_CHAT_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const NVIDIA_MODELS_URL = 'https://integrate.api.nvidia.com/v1/models';
const NVIDIA_FB1_MODEL = 'nvidia/nemotron-3.5-bolt-e4b';
const NVIDIA_FB2_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
const getPreferredNvidiaModelForSlot = (slot: NvidiaSlot): string =>
  slot === 'primary' ? NVIDIA_FB1_MODEL : NVIDIA_FB2_MODEL;
const rawNvidiaChatModel = process.env.NVIDIA_CHAT_MODEL?.trim() || '';
const PREFERRED_NVIDIA_CHAT_MODEL =
  rawNvidiaChatModel && !/rerank|embed/i.test(rawNvidiaChatModel) ? rawNvidiaChatModel : '';
const NVIDIA_CHAT_MODEL = NVIDIA_FB1_MODEL;
const ALLOWED_OWNER_EMAIL = 'dubbakasathwik@gmail.com';

interface PublicFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  firestoreDatabaseId: string;
  vapidKey: string;
  source: 'secrets' | 'managed';
}

const pickEnv = (...keys: string[]): string => {
  for (const key of keys) {
    const val = process.env[key]?.trim();
    if (val) return val;
  }
  return '';
};

// Resolve active public Firebase config from AI Studio Secrets first, falling back to firebase-applet-config.json
const resolveActiveFirebaseConfig = (): PublicFirebaseConfig => {
  let managed: Partial<PublicFirebaseConfig> = {};
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      managed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<PublicFirebaseConfig>;
    }
  } catch {
    managed = {};
  }

  const secretApiKey = pickEnv('apiKey', 'VITE_FIREBASE_API_KEY', 'FIREBASE_API_KEY');
  const secretAuthDomain = pickEnv('authDomain', 'VITE_FIREBASE_AUTH_DOMAIN', 'FIREBASE_AUTH_DOMAIN');
  const secretProjectId = pickEnv('projectId', 'VITE_FIREBASE_PROJECT_ID', 'FIREBASE_PROJECT_ID');
  const secretStorageBucket = pickEnv('storageBucket', 'VITE_FIREBASE_STORAGE_BUCKET', 'FIREBASE_STORAGE_BUCKET');
  const secretMessagingSenderId = pickEnv('messagingSenderId', 'VITE_FIREBASE_MESSAGING_SENDER_ID', 'FIREBASE_MESSAGING_SENDER_ID');
  const secretAppId = pickEnv('appId', 'VITE_FIREBASE_APP_ID', 'FIREBASE_APP_ID');
  const secretDbId = pickEnv('firestoreDatabaseId', 'VITE_FIREBASE_DATABASE_ID', 'FIREBASE_DATABASE_ID');
  const vapidKey = pickEnv('VITE_FIREBASE_VAPID_KEY', 'vapidKey', 'FIREBASE_VAPID_KEY');

  const hasAllSecrets = Boolean(
    secretApiKey &&
      secretAuthDomain &&
      secretProjectId &&
      secretStorageBucket &&
      secretMessagingSenderId &&
      secretAppId
  );

  if (hasAllSecrets) {
    return {
      apiKey: secretApiKey,
      authDomain: secretAuthDomain,
      projectId: secretProjectId,
      storageBucket: secretStorageBucket,
      messagingSenderId: secretMessagingSenderId,
      appId: secretAppId,
      // Custom Firebase projects default to '(default)' Firestore unless explicitly overridden
      firestoreDatabaseId: secretDbId || '(default)',
      vapidKey,
      source: 'secrets',
    };
  }

  return {
    apiKey: (managed.apiKey || '').trim(),
    authDomain: (managed.authDomain || '').trim(),
    projectId: (managed.projectId || '').trim(),
    storageBucket: (managed.storageBucket || '').trim(),
    messagingSenderId: (managed.messagingSenderId || '').trim(),
    appId: (managed.appId || '').trim(),
    firestoreDatabaseId: (managed.firestoreDatabaseId || '(default)').trim(),
    vapidKey,
    source: 'managed',
  };
};

const activeFirebaseConfig = resolveActiveFirebaseConfig();
const firebaseProjectId = activeFirebaseConfig.projectId;

const adminApp = firebaseProjectId
  ? getApps().length
    ? getApp()
    : initAdminApp({ projectId: firebaseProjectId })
  : null;

// Strictly verify Firebase ID token & single-owner verified email on protected API routes
const requireOwnerAuth = async (
  req: Request,
  res: Response,
  next: express.NextFunction
): Promise<void> => {
  if (!adminApp) {
    res.status(503).json({ error: 'Firebase project configuration is missing on the server.' });
    return;
  }

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in with the owner account.' });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Missing authentication token.' });
    return;
  }

  try {
    const decoded = await getAdminAuth(adminApp).verifyIdToken(idToken);
    const email = (decoded.email || '').toLowerCase();
    if (!decoded.email_verified || email !== ALLOWED_OWNER_EMAIL) {
      res.status(403).json({
        error: 'Access denied. Only the authorized owner account may use this server.',
      });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired sign-in token. Please sign in again.' });
  }
};

const getAiClient = (): GoogleGenAI | null => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
};

const isQuotaError = (err: unknown): boolean => {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('rate limit') || msg.includes('quota');
};

// Automatically fails over between supported Gemini models on any error or rate limit
const runWithModelFallback = async (
  ai: GoogleGenAI,
  models: string[],
  buildParams: (model: string) => Parameters<GoogleGenAI['interactions']['create']>[0]
): Promise<{ interaction: { output_text?: string; steps?: unknown }; modelUsed: string }> => {
  let lastErr: unknown = null;
  for (const model of models) {
    try {
      const interaction = (await ai.interactions.create({
        ...buildParams(model),
        stream: false,
      })) as { output_text?: string; steps?: unknown };
      return { interaction, modelUsed: model };
    } catch (err) {
      lastErr = err;
      if (model === models[models.length - 1]) {
        throw err;
      }
      console.warn(
        `Gemini model ${model} failed (${isQuotaError(err) ? 'rate limit' : 'API error'}) — trying next Gemini model.`
      );
    }
  }
  throw lastErr;
};

type NvidiaSlot = 'primary' | 'fallback';

interface NvidiaKeyEntry {
  slot: NvidiaSlot;
  label: string;
  apiKey: string;
}

const getNvidiaKeyBySlot = (slot: NvidiaSlot): string => {
  if (slot === 'primary') {
    return pickEnv('NVIDIA_API_KEY', 'nvidia_api_key', 'NVIDIA_KEY', 'NVAPI_KEY', 'NVIDIA_API_KEY_1');
  }
  return pickEnv(
    'NVIDIA_API_KEY_FALLBACK',
    'NVIDIA_FALLBACK_API_KEY',
    'NVIDIA_API_KEY_2',
    'nvidia_api_key_fallback',
    'NVIDIA_SECONDARY_API_KEY',
    'NVIDIA_BACKUP_KEY'
  );
};

// Ordered runtime fallback chain (deduplicates identical strings so we never waste time retrying the same rate-limited key)
const getNvidiaKeyEntries = (): NvidiaKeyEntry[] => {
  const entries: NvidiaKeyEntry[] = [];
  const primary = getNvidiaKeyBySlot('primary');
  const fallback = getNvidiaKeyBySlot('fallback');
  if (primary) {
    entries.push({ slot: 'primary', label: 'NVIDIA Fallback 1', apiKey: primary });
  }
  if (fallback && fallback !== primary) {
    entries.push({ slot: 'fallback', label: 'NVIDIA Fallback 2', apiKey: fallback });
  }
  return entries;
};

// Parse JSON returned by chat models even if wrapped in <think> blocks or markdown fences
const parseJsonFromModelText = (rawText: string): Record<string, unknown> => {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const withoutFences = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(withoutFences) as Record<string, unknown>;
  } catch {
    const start = withoutFences.indexOf('{');
    const end = withoutFences.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(withoutFences.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('NVIDIA response did not contain valid JSON.');
  }
};

// Remember models that returned 410 Gone so we never retry retired IDs, and briefly cool down models that timed out
const deadNvidiaModels = new Set<string>();
const slowNvidiaModels = new Map<string, number>(); // modelId -> cooldown expiry timestamp
const SLOW_MODEL_COOLDOWN_MS = 10 * 60 * 1000;
const nvidiaCatalogCache = new Map<string, { fetchedAt: number; models: string[]; totalCount: number }>();

const isModelCoolingDown = (modelId: string): boolean => {
  const until = slowNvidiaModels.get(modelId);
  if (!until) return false;
  if (Date.now() > until) {
    slowNvidiaModels.delete(modelId);
    return false;
  }
  return true;
};

const NON_CHAT_MODEL_PATTERN =
  /rerank|embed|guard|reward|parse|ocr|whisper|asr|tts|audio|speech|diffusion|sdxl|clip|vila|flux|cosmos|detector|bge|neva|deplot|chart|paligemma|fuyu|kosmos|streampetr|evo2|esmfold|diffdock|molmim|protein/i;

const scoreNvidiaChatModel = (id: string): number => {
  const lower = id.toLowerCase();
  if (PREFERRED_NVIDIA_CHAT_MODEL && id === PREFERRED_NVIDIA_CHAT_MODEL) return 1000;
  if (id === NVIDIA_FB2_MODEL) return 960;
  if (id === NVIDIA_FB1_MODEL) return 950;
  if (lower.includes('nemotron-3.5')) return 935;
  if (lower.includes('nemotron-3-nano') || lower.includes('nemotron-nano')) return 920;
  if (lower.includes('nemotron-3-super')) return 900;
  if (lower.includes('nemotron') && lower.includes('super')) return 880;
  if (lower.includes('nemotron') && lower.includes('instruct')) return 860;
  if (lower.includes('llama-4') && lower.includes('instruct')) return 840;
  if (lower.includes('llama-3.3') && lower.includes('instruct')) return 820;
  if (lower.includes('llama-3.1-8b-instruct')) return 800;
  if (lower.includes('llama-3.1') && lower.includes('instruct')) return 780;
  if (lower.startsWith('qwen/') && lower.includes('instruct')) return 760;
  if (lower.startsWith('mistralai/') && lower.includes('instruct')) return 740;
  if (lower.startsWith('google/gemma') && lower.includes('it')) return 720;
  if (lower.startsWith('nvidia/')) return 650;
  if (lower.includes('instruct') || lower.includes('chat')) return 600;
  return 200;
};

const discoverNvidiaChatModels = async (
  apiKey: string,
  forceRefresh = false
): Promise<{ candidates: string[]; totalCount: number; catalogError?: string }> => {
  const cacheKey = `${apiKey.slice(0, 10)}:${apiKey.slice(-6)}`;
  const cached = nvidiaCatalogCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000) {
    const alive = cached.models.filter((m) => !deadNvidiaModels.has(m));
    if (alive.length > 0) {
      return { candidates: alive.slice(0, 6), totalCount: cached.totalCount };
    }
  }

  try {
    const res = await fetch(NVIDIA_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        candidates: PREFERRED_NVIDIA_CHAT_MODEL ? [PREFERRED_NVIDIA_CHAT_MODEL] : [],
        totalCount: 0,
        catalogError: `Models HTTP ${res.status}: ${errText.slice(0, 100) || res.statusText}`,
      };
    }
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    const allIds = (json.data || [])
      .map((item) => (item.id || '').trim())
      .filter(Boolean);

    const chatIds = allIds
      .filter((id) => !NON_CHAT_MODEL_PATTERN.test(id))
      .sort((a, b) => scoreNvidiaChatModel(b) - scoreNvidiaChatModel(a));

    nvidiaCatalogCache.set(cacheKey, {
      fetchedAt: Date.now(),
      models: chatIds,
      totalCount: allIds.length,
    });

    const alive = chatIds.filter((m) => !deadNvidiaModels.has(m));
    return { candidates: alive.slice(0, 6), totalCount: allIds.length };
  } catch (err) {
    return {
      candidates: PREFERRED_NVIDIA_CHAT_MODEL ? [PREFERRED_NVIDIA_CHAT_MODEL] : [],
      totalCount: 0,
      catalogError: err instanceof Error ? err.message : String(err),
    };
  }
};

const extractChatReplyText = (
  payload: {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | null;
        reasoning_content?: string | null;
        reasoning?: string | null;
      };
    }>;
  }
): { text: string; finishReason: string; hadReasoning: boolean } => {
  const choice = payload.choices?.[0];
  const msg = choice?.message;
  const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
  const reasoningRaw =
    typeof msg?.reasoning_content === 'string'
      ? msg.reasoning_content.trim()
      : typeof msg?.reasoning === 'string'
        ? msg.reasoning.trim()
        : '';
  return {
    text: content,
    finishReason: String(choice?.finish_reason || ''),
    hadReasoning: Boolean(reasoningRaw),
  };
};

const readNvidiaChatBody = async (
  res: globalThis.Response
): Promise<{ text: string; finishReason: string; hadReasoning: boolean }> => {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const json = (await res.json()) as {
      choices?: Array<{
        finish_reason?: string;
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
        };
      }>;
    };
    return extractChatReplyText(json);
  }

  // Consume SSE stream incrementally so NVIDIA keeps the socket alive and returns tokens without gateway timeouts
  const reader = res.body?.getReader();
  if (!reader) {
    return { text: '', finishReason: '', hadReasoning: false };
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let finishReason = '';
  let hadReasoning = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const chunk = JSON.parse(data) as {
          choices?: Array<{
            finish_reason?: string | null;
            delta?: {
              content?: string | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
            };
          }>;
        };
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = String(choice.finish_reason);
        const delta = choice.delta;
        if (typeof delta?.content === 'string') text += delta.content;
        if (
          (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) ||
          (typeof delta?.reasoning === 'string' && delta.reasoning.length > 0)
        ) {
          hadReasoning = true;
        }
      } catch {
        // Ignore partial or heartbeat SSE chunks
      }
    }
  }
  return { text: text.trim(), finishReason, hadReasoning };
};

const callNvidiaChatWithKey = async (
  apiKey: string,
  systemInstruction: string,
  userContent: string,
  options?: {
    maxTokens?: number;
    jsonMode?: boolean;
    timeoutMs?: number;
    preferredModel?: string;
    skipDiscoveryIfPreferred?: boolean;
  }
): Promise<{ text: string; modelUsed: string; catalogCount: number }> => {
  const preferred = options?.preferredModel?.trim();
  let discovered: string[] = [];
  let totalCount = 0;
  let catalogError: string | undefined;

  if (preferred && options?.skipDiscoveryIfPreferred) {
    discovered = [];
  } else {
    const discovery = await discoverNvidiaChatModels(apiKey);
    discovered = discovery.candidates;
    totalCount = discovery.totalCount;
    catalogError = discovery.catalogError;
  }

  // Pair FB1 with FB2 immediately so a stalled/timed-out model fails over fast without waiting for /v1/models
  const immediateBackup =
    preferred === NVIDIA_FB1_MODEL ? [NVIDIA_FB2_MODEL] : preferred === NVIDIA_FB2_MODEL ? [NVIDIA_FB1_MODEL] : [];
  const rawCandidates = Array.from(
    new Set(
      [
        ...(preferred && !deadNvidiaModels.has(preferred) ? [preferred] : []),
        ...immediateBackup.filter((m) => !deadNvidiaModels.has(m)),
        ...discovered,
      ].filter(Boolean)
    )
  );
  // Skip models currently in timeout cooldown unless every candidate is cooling down
  const warmCandidates = rawCandidates.filter((m) => !isModelCoolingDown(m));
  const candidates = warmCandidates.length > 0 ? warmCandidates : rawCandidates;

  if (candidates.length === 0) {
    throw new Error(catalogError || 'No active NVIDIA chat models found for this API key.');
  }

  const timeoutMs = options?.timeoutMs ?? 25000;
  const maxTokens = options?.maxTokens ?? 2500;
  let firstError: string | null = null;
  let lastError: unknown = null;
  let functionNotFoundCount = 0;

  const attemptModels = async (modelList: string[]): Promise<{ text: string; modelUsed: string; catalogCount: number } | null> => {
    for (const model of modelList) {
      const modelTimeoutMs = model === NVIDIA_FB1_MODEL && modelList.length > 1 ? Math.min(timeoutMs, 15000) : timeoutMs;
      try {
        const lowerModel = model.toLowerCase();
        const isNemotronThinking = lowerModel.includes('nemotron');
        const systemMsg = lowerModel.includes('nemotron-super')
          ? `detailed thinking off\n\n${systemInstruction}`
          : systemInstruction;

        const baseBody: Record<string, unknown> = {
          model,
          messages: [
            { role: 'system', content: systemMsg },
            { role: 'user', content: userContent },
          ],
          temperature: 0.2,
          max_tokens: maxTokens,
          stream: isNemotronThinking,
        };
        if (options?.jsonMode) {
          baseBody.response_format = { type: 'json_object' };
        }
        if (isNemotronThinking) {
          // Disable internal reasoning trace so Nemotron 3.5 emits direct answers in message.content instead of emptying max_tokens
          baseBody.chat_template_kwargs = { enable_thinking: false };
        }

        const sendChat = async (payload: Record<string, unknown>) =>
          fetch(NVIDIA_CHAT_URL, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: payload.stream ? 'text/event-stream, application/json' : 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(modelTimeoutMs),
          });

        let res = await sendChat(baseBody);

        // Retry once cleanly if the endpoint rejects optional fields (chat_template_kwargs or response_format)
        if (!res.ok && res.status === 400) {
          const errBody = await res.text().catch(() => '');
          const errLower = errBody.toLowerCase();
          const cleanedPayload: Record<string, unknown> = { ...baseBody };
          let stripped = false;
          if (
            cleanedPayload.chat_template_kwargs &&
            (errLower.includes('chat_template_kwargs') ||
              errLower.includes('enable_thinking') ||
              errLower.includes('extra_forbidden') ||
              errLower.includes('unknown field') ||
              errLower.includes('unexpected keyword'))
          ) {
            delete cleanedPayload.chat_template_kwargs;
            stripped = true;
          }
          if (
            cleanedPayload.response_format &&
            errLower.includes('response_format')
          ) {
            delete cleanedPayload.response_format;
            stripped = true;
          }
          if (stripped) {
            res = await sendChat(cleanedPayload);
          } else {
            const errMsg = `NVIDIA Chat HTTP 400 (${model}): ${errBody.slice(0, 120) || res.statusText}`;
            if (!firstError) firstError = errMsg;
            throw new Error(errMsg);
          }
        }

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          // Only blacklist globally retired 410 Gone models (never 404, which is often per-account access)
          if (res.status === 410) {
            deadNvidiaModels.add(model);
          }
          const isFunctionNotFound =
            res.status === 404 && /function/i.test(errBody) && /not found/i.test(errBody);
          if (isFunctionNotFound) {
            functionNotFoundCount++;
            const msg = `Model "${model}" returned 404 Function Not Found`;
            if (!firstError) firstError = msg;
            lastError = new Error(msg);
            if (functionNotFoundCount >= 2) {
              throw new Error(
                `NVIDIA blocked "${preferred || model}" (404 Function Not Found). Enable "Public API Endpoints" on your NVIDIA account at build.nvidia.com (or verify this key is a fresh serverless NIM key).`
              );
            }
            continue;
          }
          const errMsg = `NVIDIA Chat HTTP ${res.status} (${model}): ${errBody.slice(0, 120) || res.statusText}`;
          if (!firstError) firstError = errMsg;
          throw new Error(errMsg);
        }

        const { text, finishReason, hadReasoning } = await readNvidiaChatBody(res);
        if (text) {
          slowNvidiaModels.delete(model);
          return { text, modelUsed: model, catalogCount: totalCount };
        }

        // If reasoning still ate the token budget, retry once with a larger token budget
        if (hadReasoning || finishReason === 'length') {
          const retryRes = await sendChat({
            ...baseBody,
            max_tokens: Math.max(maxTokens * 4, 2048),
          });
          if (retryRes.ok) {
            const retryExtracted = await readNvidiaChatBody(retryRes);
            if (retryExtracted.text) {
              slowNvidiaModels.delete(model);
              return { text: retryExtracted.text, modelUsed: model, catalogCount: totalCount };
            }
          }
        }

        throw new Error(
          `NVIDIA Chat (${model}) returned empty content${finishReason ? ` (finish_reason: ${finishReason})` : ''}.`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/timeout|aborted/i.test(msg)) {
          slowNvidiaModels.set(model, Date.now() + SLOW_MODEL_COOLDOWN_MS);
        }
        if (!firstError) firstError = msg;
        lastError = err;
        if (msg.includes('Public API Endpoints')) {
          throw err;
        }
        console.info(`NVIDIA model ${model} skipped — trying next active model: ${msg}`);
      }
    }
    return null;
  };

  const firstAttempt = await attemptModels(candidates.slice(0, 4));
  if (firstAttempt) return firstAttempt;

  // When we skipped catalog discovery to test the preferred model fast, discover fallback models only after it fails
  if (preferred && options?.skipDiscoveryIfPreferred) {
    const discovery = await discoverNvidiaChatModels(apiKey);
    totalCount = discovery.totalCount;
    const backupModels = discovery.candidates
      .filter((m) => !candidates.includes(m) && !isModelCoolingDown(m))
      .slice(0, 2);
    if (backupModels.length > 0) {
      const backupAttempt = await attemptModels(backupModels);
      if (backupAttempt) return backupAttempt;
    }
  }

  throw new Error(firstError || (lastError instanceof Error ? lastError.message : 'NVIDIA Chat request failed.'));
};

const postNvidiaRerank = async (
  apiKey: string,
  payload: Record<string, unknown>,
  timeoutMs = 20000
): Promise<{ rankings?: Array<{ index?: number; logit?: number; score?: number }> }> => {
  const urls = [NVIDIA_RERANK_URL, NVIDIA_RERANK_FALLBACK_URL];
  let firstErr: unknown = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${bodyText.slice(0, 120) || res.statusText}`);
      }
      return (await res.json()) as {
        rankings?: Array<{ index?: number; logit?: number; score?: number }>;
      };
    } catch (err) {
      if (!firstErr) firstErr = err;
    }
  }
  throw firstErr instanceof Error ? firstErr : new Error('NVIDIA Rerank request failed.');
};

// Runs a generative JSON task with automatic cascade: NVIDIA Fallback 1 -> NVIDIA Fallback 2
const runNvidiaChatJsonCascade = async (
  systemInstruction: string,
  userContent: string,
  options?: { maxTokens?: number; timeoutMs?: number }
): Promise<{
  parsed: Record<string, unknown>;
  engine: 'nvidia_primary' | 'nvidia_fallback';
  modelUsed: string;
}> => {
  const entries = getNvidiaKeyEntries();
  if (entries.length === 0) {
    throw new Error('No NVIDIA fallback API keys are configured.');
  }

  const errors: string[] = [];
  for (const entry of entries) {
    try {
      const { text, modelUsed } = await callNvidiaChatWithKey(
        entry.apiKey,
        systemInstruction,
        userContent,
        {
          maxTokens: options?.maxTokens ?? 2800,
          jsonMode: true,
          timeoutMs: options?.timeoutMs ?? 25000,
          preferredModel: getPreferredNvidiaModelForSlot(entry.slot),
          skipDiscoveryIfPreferred: true,
        }
      );
      const parsed = parseJsonFromModelText(text);
      return {
        parsed,
        engine: entry.slot === 'primary' ? 'nvidia_primary' : 'nvidia_fallback',
        modelUsed,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${entry.label}: ${msg.slice(0, 120)}`);
      console.warn(`${entry.label} failed — cascading to next fallback:`, msg);
    }
  }

  throw new Error(errors.join(' | '));
};

const NVIDIA_CATEGORY_QUERIES = [
  {
    category: 'important',
    query:
      'Urgent personal email, exam or submission deadline, bank alert, invoice, receipt, OTP verification code, or action required',
  },
  {
    category: 'event',
    query:
      'Event invitation, hackathon, challenge, workshop, webinar, conference, meetup, registration form, RSVP, schedule, or ticket',
  },
  {
    category: 'offer',
    query:
      'Coupon code, discount offer, limited time sale, cashback deal, voucher, or special promotional price',
  },
  {
    category: 'promotion',
    query:
      'Marketing newsletter, promotional campaign, product update, job recommendation digest, or bulk unsubscribe email',
  },
  {
    category: 'spam',
    query:
      'Suspicious phishing scam, fake lottery prize, unsolicited spam, misleading link, or junk mail',
  },
] as const;

const detectSafetyRiskFlag = (subject: string, snippet: string): string => {
  const text = `${subject} ${snippet}`.toLowerCase();
  if (/\b(otp|verification code|one-time password|2fa|security code)\b/.test(text)) {
    return 'Verification / OTP code';
  }
  if (/\b(invoice|receipt|payment due|transaction|auto-pay|bank alert|order confirmed)\b/.test(text)) {
    return 'Receipt / Payment record';
  }
  if (/\b(deadline|due today|expires today|action required|urgent|final reminder)\b/.test(text)) {
    return 'Urgent / Deadline';
  }
  return '';
};

const buildCompactSummary = (subject: string, snippet: string): string => {
  const source = (snippet || subject || '').replace(/\s+/g, ' ').trim();
  const words = source.split(' ');
  if (words.length <= 18) return source;
  return `${words.slice(0, 18).join(' ')}...`;
};

const analyzeBatchWithNvidia = async (
  apiKey: string,
  emails: Array<{ id: string; sender: string; subject: string; snippet: string; receivedAt: string }>
) => {
  const passages = emails.map((e) => ({
    text: `From: ${e.sender}\nSubject: ${e.subject}\n${e.snippet}`.slice(0, 800),
  }));

  const scoreByCategory = new Map<string, Map<number, number>>();

  const responses = await Promise.all(
    NVIDIA_CATEGORY_QUERIES.map(async ({ category, query }) => {
      const data = await postNvidiaRerank(
        apiKey,
        {
          model: NVIDIA_RERANK_MODEL,
          query: { text: query },
          passages,
          truncate: 'END',
        },
        18000
      );
      const map = new Map<number, number>();
      for (const r of data.rankings || []) {
        if (typeof r.index === 'number') {
          map.set(r.index, typeof r.logit === 'number' ? r.logit : Number(r.score || 0));
        }
      }
      return { category, map };
    })
  );

  for (const r of responses) {
    scoreByCategory.set(r.category, r.map);
  }

  const counts: Record<string, number> = {};
  const items = emails.map((email, idx) => {
    let bestCategory = 'general';
    let bestScore = -Infinity;

    for (const { category } of NVIDIA_CATEGORY_QUERIES) {
      const score = scoreByCategory.get(category)?.get(idx);
      if (typeof score === 'number' && score > bestScore) {
        bestScore = score;
        bestCategory = category;
      }
    }

    const riskFlag = detectSafetyRiskFlag(email.subject, email.snippet);
    if (riskFlag && (bestCategory === 'promotion' || bestCategory === 'offer')) {
      bestCategory = 'important';
    }

    counts[bestCategory] = (counts[bestCategory] || 0) + 1;
    const clearedToDelete =
      !riskFlag && (bestCategory === 'promotion' || bestCategory === 'offer');

    return {
      id: email.id,
      category: bestCategory,
      summary: buildCompactSummary(email.subject, email.snippet),
      riskFlag,
      clearedToDelete,
    };
  });

  const parts = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${v} ${k}`);

  return {
    overallBrief: `NVIDIA Rerank sorted ${emails.length} email(s): ${parts.join(', ')}.`,
    items,
    engine: 'nvidia',
    modelUsed: NVIDIA_RERANK_MODEL,
  };
};

const extractUrls = (text: string): string[] => {
  const regex = /https?:\/\/[^\s)>"',]+/gi;
  const matches = text.match(regex) ?? [];
  const cleaned = matches.map((u) => u.replace(/[.,;:!?]+$/, ''));
  return Array.from(new Set(cleaned)).slice(0, 10);
};

const extractCitationLinks = (steps: unknown): Array<{ url: string; title?: string }> => {
  if (!Array.isArray(steps)) return [];
  const found = new Map<string, { url: string; title?: string }>();
  for (const step of steps) {
    if (step && typeof step === 'object' && (step as { type?: string }).type === 'model_output') {
      const content = (step as { content?: unknown[] }).content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
          const annotations = (block as { annotations?: unknown[] }).annotations;
          if (!Array.isArray(annotations)) continue;
          for (const ann of annotations) {
            if (
              ann &&
              typeof ann === 'object' &&
              (ann as { type?: string }).type === 'url_citation' &&
              typeof (ann as { url?: string }).url === 'string'
            ) {
              const url = (ann as { url: string }).url;
              const title = (ann as { title?: string }).title;
              if (!found.has(url)) {
                found.set(url, { url, title });
              }
            }
          }
        }
      }
    }
  }
  return Array.from(found.values());
};

const formatApiError = (err: unknown): { status: number; message: string } => {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('permission_denied') || lower.includes('api_key_invalid') || lower.includes('401') || lower.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key is invalid or unauthorized. Please check Settings > Secrets.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      message: 'Gemini API rate limit or quota reached. Please wait a moment and try again.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      message: `Model "${MODEL}" was not found for this API key.`,
    };
  }
  return { status: 500, message: raw || 'Unexpected server error.' };
};

const app = express();
app.use(express.json({ limit: '10mb' }));

const safeJsonForJs = (obj: unknown): string => JSON.stringify(obj).replace(/</g, '\\u003c');

// Public Firebase Web config endpoints (only public client identifiers, never private keys)
app.get('/api/firebase-config', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(activeFirebaseConfig);
});

app.get('/api/firebase-config.js', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(`window.__PULSE_DESK_FIREBASE_CONFIG__ = ${safeJsonForJs(activeFirebaseConfig)};`);
});

// Dynamic Firebase Cloud Messaging Service Worker synchronized with active project
app.get('/firebase-messaging-sw.js', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-store');
  const swConfig = {
    apiKey: activeFirebaseConfig.apiKey,
    authDomain: activeFirebaseConfig.authDomain,
    projectId: activeFirebaseConfig.projectId,
    storageBucket: activeFirebaseConfig.storageBucket,
    messagingSenderId: activeFirebaseConfig.messagingSenderId,
    appId: activeFirebaseConfig.appId,
  };
  res.send(`/* eslint-disable no-undef */
importScripts('https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js');

firebase.initializeApp(${safeJsonForJs(swConfig)});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = (payload.notification && payload.notification.title) || 'Pulse Desk Reminder';
  const body =
    (payload.notification && payload.notification.body) ||
    'You have an upcoming event or inbox brief waiting.';
  const targetUrl = (payload.data && payload.data.url) || '/';

  self.registration.showNotification(title, {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: 'pulse-desk-alert',
    renotify: true,
    data: { url: targetUrl },
  });
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
`);
});

// Health check (never returns secret values)
app.get('/api/health', (_req: Request, res: Response) => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const hasGeminiKey = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
  const hasNvidiaPrimary = Boolean(getNvidiaKeyBySlot('primary'));
  const hasNvidiaFallback = Boolean(getNvidiaKeyBySlot('fallback'));
  const aiPriorityChain: string[] = [];
  if (hasGeminiKey) aiPriorityChain.push(MODEL);
  if (hasNvidiaPrimary) aiPriorityChain.push('nvidia-primary');
  if (hasNvidiaFallback) aiPriorityChain.push('nvidia-fallback');

  res.json({
    ok: true,
    service: 'Pulse Desk API',
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    env: process.env.NODE_ENV || 'development',
    geminiConfigured: hasGeminiKey,
    nvidiaConfigured: hasNvidiaPrimary,
    nvidiaFallbackConfigured: hasNvidiaFallback,
    model: MODEL,
    nvidiaChatModel: NVIDIA_CHAT_MODEL,
    nvidiaRerankModel: NVIDIA_RERANK_MODEL,
    bulkModel: hasGeminiKey ? MODEL : hasNvidiaPrimary || hasNvidiaFallback ? NVIDIA_RERANK_MODEL : MODEL,
    aiPriorityChain,
    ownerLockActive: Boolean(adminApp),
    firebaseProjectId: firebaseProjectId || null,
    firebaseSource: activeFirebaseConfig.source,
    vapidConfigured: Boolean(activeFirebaseConfig.vapidKey),
    appUrlConfigured: Boolean(process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'),
  });
});

// Live AI diagnostic probe (owner-protected)
app.post('/api/diagnose/ai', requireOwnerAuth, async (_req: Request, res: Response) => {
  const startedAt = Date.now();
  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({
      ok: false,
      model: MODEL,
      latencyMs: Date.now() - startedAt,
      error: 'GEMINI_API_KEY is not configured in environment secrets.',
    });
    return;
  }

  try {
    const { interaction, modelUsed } = await runWithModelFallback(
      ai,
      [MODEL, MODEL_RESEARCH],
      (model) => ({
        model,
        input: 'Reply with exactly: Pulse Desk AI OK',
        generation_config: { thinking_level: 'minimal' },
        store: false,
      })
    );
    res.json({
      ok: true,
      model: modelUsed,
      latencyMs: Date.now() - startedAt,
      reply: (interaction.output_text || '').trim() || 'Empty reply',
    });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({
      ok: false,
      model: MODEL,
      latencyMs: Date.now() - startedAt,
      error: formatted.message,
    });
  }
});

// Live NVIDIA AI diagnostic probe for primary or secondary fallback key (owner-protected)
app.post('/api/diagnose/nvidia', requireOwnerAuth, async (req: Request, res: Response) => {
  const startedAt = Date.now();
  const slot: NvidiaSlot = req.body?.slot === 'fallback' ? 'fallback' : 'primary';
  const envName = slot === 'primary' ? 'NVIDIA_API_KEY' : 'NVIDIA_API_KEY_FALLBACK';
  const label = slot === 'primary' ? 'NVIDIA Fallback 1' : 'NVIDIA Fallback 2';
  const apiKey = getNvidiaKeyBySlot(slot);

  if (!apiKey) {
    res.status(503).json({
      ok: false,
      slot,
      keyConfigured: false,
      latencyMs: Date.now() - startedAt,
      summary: 'Key not configured',
      detail: `Add ${envName} in AI Studio Secrets to activate ${label}.`,
    });
    return;
  }

  // Probe generative Chat Completions (using slot's preferred model first) & Rerank in parallel
  const preferredModel = getPreferredNvidiaModelForSlot(slot);
  const [chatProbe, rerankProbe] = await Promise.all([
    callNvidiaChatWithKey(
      apiKey,
      'Reply concisely.',
      'Reply with exactly: Pulse Desk NVIDIA OK',
      {
        maxTokens: 256,
        jsonMode: false,
        timeoutMs: 25000,
        preferredModel,
        skipDiscoveryIfPreferred: true,
      }
    )
      .then((r) => ({
        ok: true as const,
        model: r.modelUsed,
        catalogCount: r.catalogCount,
        reply: r.text,
        error: '',
      }))
      .catch((err) => ({
        ok: false as const,
        model: '',
        catalogCount: 0,
        reply: '',
        error: err instanceof Error ? err.message : String(err),
      })),
    postNvidiaRerank(
      apiKey,
      {
        model: NVIDIA_RERANK_MODEL,
        query: { text: 'important meeting' },
        passages: [{ text: 'Team sync tomorrow at 10am.' }],
        truncate: 'END',
      },
      18000
    )
      .then(() => ({ ok: true as const, error: '' }))
      .catch((err) => ({
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      })),
  ]);

  const latencyMs = Date.now() - startedAt;
  const bothOk = chatProbe.ok && rerankProbe.ok;
  const anyOk = chatProbe.ok || rerankProbe.ok;

  const detailParts: string[] = [];
  if (chatProbe.ok) {
    detailParts.push(
      `Chat ready (${chatProbe.model}${chatProbe.catalogCount ? ` · ${chatProbe.catalogCount} models live` : ''})`
    );
  } else {
    detailParts.push(`Chat failed: ${chatProbe.error.slice(0, 240)}`);
  }
  if (rerankProbe.ok) {
    detailParts.push(`Rerank ready (${NVIDIA_RERANK_MODEL})`);
  } else {
    detailParts.push(
      chatProbe.ok
        ? `Rerank slow/unavailable (auto-uses Chat fallback)`
        : `Rerank failed: ${rerankProbe.error.slice(0, 110)}`
    );
  }

  res.status(anyOk ? 200 : 502).json({
    ok: anyOk,
    partial: anyOk && !bothOk,
    slot,
    keyConfigured: true,
    latencyMs,
    chatOk: chatProbe.ok,
    chatModel: chatProbe.model,
    rerankOk: rerankProbe.ok,
    rerankModel: NVIDIA_RERANK_MODEL,
    summary: bothOk
      ? 'Connected & verified'
      : chatProbe.ok
        ? 'Chat verified'
        : rerankProbe.ok
          ? 'Rerank verified'
          : 'API call failed',
    detail: `${detailParts.join(' · ')}.`,
  });
});

// Batch classify emails & extract quick notes
// Priority: 1. Gemini API -> 2. NVIDIA Primary Key -> 3. NVIDIA Fallback Key
app.post('/api/analyze', requireOwnerAuth, async (req: Request, res: Response) => {
  const emails = Array.isArray(req.body?.emails) ? req.body.emails.slice(0, 25) : [];
  const accountLabel = typeof req.body?.accountLabel === 'string' ? req.body.accountLabel : 'personal';

  if (emails.length === 0) {
    res.status(400).json({ error: 'No emails provided to analyze.' });
    return;
  }

  const condensed = emails.map((e: Record<string, unknown>) => ({
    id: String(e.id || ''),
    sender: String(e.sender || ''),
    subject: String(e.subject || ''),
    snippet: String(e.snippet || '').slice(0, 400),
    receivedAt: String(e.receivedAt || ''),
  }));

  const analyzeSystemPrompt =
    `You triage emails for a user's "${accountLabel}" Gmail account. ` +
    'Classify each email into exactly one category: important, event, offer, promotion, general, or spam. ' +
    'Write a crisp one-line plain-English summary (max 18 words). ' +
    'Flag any receipt, invoice, OTP, or urgent deadline in riskFlag; return an empty string "" if there is none (never write "low" or "none"). ' +
    'Only suggest clearedToDelete=true for safe promotions/newsletters with empty riskFlag. ' +
    'If category is event, include eventTitle, eventDateText, eventTimeText, eventLocation, and eventSteps.';

  const failureReasons: string[] = [];

  // 1st preference: Gemini API (flash-lite -> helium)
  const ai = getAiClient();
  if (ai) {
    try {
      const { interaction, modelUsed } = await runWithModelFallback(
        ai,
        [MODEL, MODEL_RESEARCH],
        (model) => ({
          model,
          system_instruction: analyzeSystemPrompt,
          input: JSON.stringify(condensed),
          generation_config: { thinking_level: 'low' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                overallBrief: { type: 'string' },
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      category: {
                        type: 'string',
                        enum: ['important', 'event', 'offer', 'promotion', 'general', 'spam'],
                      },
                      summary: { type: 'string' },
                      riskFlag: { type: 'string' },
                      clearedToDelete: { type: 'boolean' },
                      eventTitle: { type: 'string' },
                      eventDateText: { type: 'string' },
                      eventTimeText: { type: 'string' },
                      eventLocation: { type: 'string' },
                      eventSteps: { type: 'array', items: { type: 'string' } },
                    },
                    required: ['id', 'category', 'summary', 'riskFlag', 'clearedToDelete'],
                  },
                },
              },
              required: ['overallBrief', 'items'],
            },
          },
        })
      );

      const parsed = JSON.parse((interaction.output_text || '{}').trim());
      res.json({ ...parsed, engine: 'gemini', modelUsed, fallbackUsed: false });
      return;
    } catch (err) {
      const formatted = formatApiError(err);
      failureReasons.push(`Gemini: ${formatted.message}`);
      console.warn('Gemini /api/analyze failed — shifting to NVIDIA fallbacks:', formatted.message);
    }
  } else {
    failureReasons.push('Gemini key not configured');
  }

  // 2nd & 3rd preference: NVIDIA Primary Key -> NVIDIA Fallback Key (Rerank first, Chat JSON backup)
  const nvidiaEntries = getNvidiaKeyEntries();
  for (const entry of nvidiaEntries) {
    try {
      const rerankResult = await analyzeBatchWithNvidia(entry.apiKey, condensed);
      res.json({
        ...rerankResult,
        engine: entry.slot === 'primary' ? 'nvidia_primary' : 'nvidia_fallback',
        fallbackUsed: true,
      });
      return;
    } catch (rerankErr) {
      console.warn(
        `${entry.label} rerank failed — trying ${entry.label} chat JSON:`,
        rerankErr instanceof Error ? rerankErr.message : rerankErr
      );
      try {
        const { text, modelUsed } = await callNvidiaChatWithKey(
          entry.apiKey,
          `${analyzeSystemPrompt} Respond strictly with valid JSON matching: { "overallBrief": string, "items": [{ "id": string, "category": "important"|"event"|"offer"|"promotion"|"general"|"spam", "summary": string, "riskFlag": string, "clearedToDelete": boolean }] }.`,
          JSON.stringify(condensed),
          {
            maxTokens: 3200,
            jsonMode: true,
            timeoutMs: 28000,
            preferredModel: getPreferredNvidiaModelForSlot(entry.slot),
            skipDiscoveryIfPreferred: true,
          }
        );
        const parsed = parseJsonFromModelText(text);
        res.json({
          ...parsed,
          engine: entry.slot === 'primary' ? 'nvidia_primary' : 'nvidia_fallback',
          modelUsed,
          fallbackUsed: true,
        });
        return;
      } catch (chatErr) {
        const msg = chatErr instanceof Error ? chatErr.message : String(chatErr);
        failureReasons.push(`${entry.label}: ${msg.slice(0, 120)}`);
        console.warn(`${entry.label} chat JSON failed — shifting to next fallback:`, msg);
      }
    }
  }

  if (nvidiaEntries.length === 0) {
    failureReasons.push('No NVIDIA fallback keys configured (NVIDIA_API_KEY / NVIDIA_API_KEY_FALLBACK)');
  }

  res.status(503).json({
    error: `All AI providers failed (${failureReasons.join(' · ')}).`,
  });
});

// Summarize a batch of emails staged for deletion before confirmation
// Priority: 1. Gemini API -> 2. NVIDIA Primary Key -> 3. NVIDIA Fallback Key
app.post('/api/summarize-delete', requireOwnerAuth, async (req: Request, res: Response) => {
  const emails = Array.isArray(req.body?.emails) ? req.body.emails.slice(0, 80) : [];
  if (emails.length === 0) {
    res.status(400).json({ error: 'No queued emails provided.' });
    return;
  }

  const condensed = emails.map((e: Record<string, unknown>) => ({
    sender: String(e.sender || ''),
    subject: String(e.subject || ''),
    category: String(e.category || ''),
    riskFlag: String(e.riskFlag || ''),
  }));

  const systemInstruction =
    'Provide a brief, clear deletion safety recap for emails about to be moved to Trash. ' +
    'Group senders, summarize what kind of mail will be removed, and explicitly warn if any email looks like a receipt, deadline, or personal message.';

  const failureReasons: string[] = [];

  const ai = getAiClient();
  if (ai) {
    try {
      const { interaction, modelUsed } = await runWithModelFallback(
        ai,
        [MODEL, MODEL_RESEARCH],
        (model) => ({
          model,
          system_instruction: systemInstruction,
          input: JSON.stringify(condensed),
          generation_config: { thinking_level: 'low' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                headline: { type: 'string' },
                groupedSummary: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      group: { type: 'string' },
                      count: { type: 'integer' },
                      note: { type: 'string' },
                    },
                    required: ['group', 'count', 'note'],
                  },
                },
                warnings: { type: 'array', items: { type: 'string' } },
                safeToDelete: { type: 'boolean' },
              },
              required: ['headline', 'groupedSummary', 'warnings', 'safeToDelete'],
            },
          },
        })
      );

      const parsed = JSON.parse((interaction.output_text || '{}').trim());
      res.json({ ...parsed, engine: 'gemini', modelUsed, fallbackUsed: false });
      return;
    } catch (err) {
      const formatted = formatApiError(err);
      failureReasons.push(`Gemini: ${formatted.message}`);
      console.warn('Gemini /api/summarize-delete failed — shifting to NVIDIA fallbacks:', formatted.message);
    }
  } else {
    failureReasons.push('Gemini key not configured');
  }

  try {
    const { parsed, engine, modelUsed } = await runNvidiaChatJsonCascade(
      `${systemInstruction} Respond strictly with valid JSON matching: { "headline": string, "groupedSummary": [{ "group": string, "count": number, "note": string }], "warnings": string[], "safeToDelete": boolean }.`,
      JSON.stringify(condensed),
      { maxTokens: 1200, timeoutMs: 22000 }
    );
    res.json({ ...parsed, engine, modelUsed, fallbackUsed: true });
  } catch (nvidiaErr) {
    failureReasons.push(nvidiaErr instanceof Error ? nvidiaErr.message : String(nvidiaErr));
    res.status(503).json({
      error: `All AI providers failed (${failureReasons.join(' · ')}).`,
    });
  }
});

// AI Event Capture: WhatsApp text + optional poster image + live link lookup
// Priority: 1. Gemini API -> 2. NVIDIA Primary Key -> 3. NVIDIA Fallback Key
app.post('/api/capture-event', requireOwnerAuth, async (req: Request, res: Response) => {
  const messageText = typeof req.body?.messageText === 'string' ? req.body.messageText.trim() : '';
  const extraLinks = typeof req.body?.extraLinks === 'string' ? req.body.extraLinks.trim() : '';
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
  const imageMimeType = typeof req.body?.imageMimeType === 'string' ? req.body.imageMimeType.trim() : 'image/jpeg';
  const existingEvents = Array.isArray(req.body?.existingEvents) ? req.body.existingEvents.slice(0, 20) : [];

  if (!messageText && !extraLinks && !imageBase64) {
    res.status(400).json({ error: 'Please paste a WhatsApp message, add a link, or upload an event image.' });
    return;
  }

  const combinedText = [messageText, extraLinks].filter(Boolean).join('\n');
  const detectedUrls = extractUrls(combinedText);
  const todayIso = new Date().toISOString().slice(0, 10);
  const failureReasons: string[] = [];

  const mergeEventLinks = (
    rawLinks: unknown,
    citationLinks: Array<{ url: string; title?: string }>
  ) => {
    const existingLinkUrls = new Set(
      Array.isArray(rawLinks)
        ? rawLinks.map((l: { url?: string }) => String(l.url || '').toLowerCase())
        : []
    );
    const mergedLinks = Array.isArray(rawLinks) ? [...rawLinks] : [];
    for (const c of citationLinks) {
      if (c.url && !existingLinkUrls.has(c.url.toLowerCase())) {
        mergedLinks.push({ label: c.title || 'Source Link', url: c.url, verified: true });
        existingLinkUrls.add(c.url.toLowerCase());
      }
    }
    for (const u of detectedUrls) {
      if (!existingLinkUrls.has(u.toLowerCase())) {
        mergedLinks.push({ label: 'Event Link', url: u, verified: true });
        existingLinkUrls.add(u.toLowerCase());
      }
    }
    return mergedLinks;
  };

  // 1st preference: Gemini API (with url_context, google_search, and poster vision)
  const ai = getAiClient();
  if (ai) {
    try {
      const researchContent: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
      > = [];

      if (imageBase64) {
        researchContent.push({
          type: 'image',
          mime_type: imageMimeType,
          data: imageBase64,
        });
      }

      researchContent.push({
        type: 'text',
        text:
          `Today's date is ${todayIso}. Extract EVERY detail about the event from this forwarded WhatsApp message` +
          `${imageBase64 ? ' and attached poster/screenshot image' : ''}. ` +
          (detectedUrls.length > 0
            ? `Visit and inspect these URLs to retrieve full details (agenda, venue, fees, eligibility, registration deadline, official links): ${detectedUrls.join(', ')}. `
            : 'If the event looks public and lacks a date, venue, or registration URL, use search to find verified details. ') +
          `\n\nMessage / Links:\n${combinedText || '(See attached image)'}`,
      });

      const { interaction: researchInteraction } = await runWithModelFallback(
        ai,
        [MODEL, MODEL_RESEARCH],
        (model) => ({
          model,
          system_instruction:
            'You are an expert event researcher. Revise messy WhatsApp forwards and event flyers into accurate, thorough event facts. ' +
            'Report exact dates, times, venue/online link, registration deadlines, fees, eligibility, agenda, and all verified clickable links.',
          input: researchContent,
          tools: [{ type: 'url_context' }, { type: 'google_search' }],
          store: false,
        })
      );

      const researchNotes = (researchInteraction.output_text || '').trim();
      const citationLinks = extractCitationLinks(researchInteraction.steps);

      const { interaction: structureInteraction, modelUsed } = await runWithModelFallback(
        ai,
        [MODEL, MODEL_RESEARCH],
        (model) => ({
          model,
          system_instruction:
            `Today is ${todayIso}. Convert the researched event notes into clean structured JSON. ` +
            'Keep startDate formatted YYYY-MM-DD (if unknown, leave empty string). ' +
            'Use 24-hour HH:MM for startTime and endTime. ' +
            'Include all real clickable URLs found in the message or citations (never invent fake URLs). ' +
            'Compare against existingEvents to note any scheduling conflicts on that date. ' +
            'Generate 4-6 practical preparation steps tailored to that event.',
          input: JSON.stringify({
            researchNotes,
            detectedUrls,
            citationLinks,
            existingEvents,
          }),
          generation_config: { thinking_level: 'low' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                organizer: { type: 'string' },
                startDate: { type: 'string' },
                startTime: { type: 'string' },
                endTime: { type: 'string' },
                location: { type: 'string' },
                fee: { type: 'string' },
                deadline: { type: 'string' },
                eligibility: { type: 'string' },
                summary: { type: 'string' },
                revisedDetails: { type: 'string' },
                conflictNote: { type: 'string' },
                dayPlan: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      time: { type: 'string' },
                      activity: { type: 'string' },
                    },
                    required: ['time', 'activity'],
                  },
                },
                actionSteps: { type: 'array', items: { type: 'string' } },
                links: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      label: { type: 'string' },
                      url: { type: 'string' },
                      verified: { type: 'boolean' },
                    },
                    required: ['label', 'url', 'verified'],
                  },
                },
              },
              required: [
                'title',
                'startDate',
                'startTime',
                'endTime',
                'location',
                'summary',
                'revisedDetails',
                'conflictNote',
                'dayPlan',
                'actionSteps',
                'links',
              ],
            },
          },
        })
      );

      const structured = JSON.parse((structureInteraction.output_text || '{}').trim());
      res.json({
        ...structured,
        links: mergeEventLinks(structured.links, citationLinks),
        researchUsedWeb: detectedUrls.length > 0 || citationLinks.length > 0,
        engine: 'gemini',
        modelUsed,
        fallbackUsed: false,
      });
      return;
    } catch (err) {
      const formatted = formatApiError(err);
      failureReasons.push(`Gemini: ${formatted.message}`);
      console.warn('Gemini /api/capture-event failed — shifting to NVIDIA fallbacks:', formatted.message);
    }
  } else {
    failureReasons.push('Gemini key not configured');
  }

  // 2nd & 3rd preference: NVIDIA Primary Key -> NVIDIA Fallback Key
  try {
    const nvidiaSystem =
      `Today is ${todayIso}. Extract and structure every event detail from the provided WhatsApp message and links. ` +
      'Respond strictly with valid JSON matching: ' +
      '{ "title": string, "organizer": string, "startDate": "YYYY-MM-DD or empty", "startTime": "HH:MM", "endTime": "HH:MM", ' +
      '"location": string, "fee": string, "deadline": string, "eligibility": string, "summary": string, ' +
      '"revisedDetails": string, "conflictNote": string, "dayPlan": [{ "time": string, "activity": string }], ' +
      '"actionSteps": string[], "links": [{ "label": string, "url": string, "verified": boolean }] }. ' +
      'Never invent fake URLs. Include all real URLs from detectedUrls. Check existingEvents for date conflicts. Generate 4-6 practical actionSteps.';

    const { parsed, engine, modelUsed } = await runNvidiaChatJsonCascade(
      nvidiaSystem,
      JSON.stringify({
        messageText,
        extraLinks,
        detectedUrls,
        existingEvents,
        attachedImageNote: imageBase64
          ? 'An image was attached, but Gemini vision is currently rate-limited so extraction used message text and links.'
          : '',
      }),
      { maxTokens: 2800, timeoutMs: 28000 }
    );

    const revisedDetailsBase = typeof parsed.revisedDetails === 'string' ? parsed.revisedDetails : '';
    const imageNotice = imageBase64
      ? '\n\nNote: Poster image OCR was skipped while falling back to NVIDIA text AI; please verify any text-only details from the flyer.'
      : '';

    res.json({
      title: parsed.title || 'Captured Event',
      organizer: parsed.organizer || '',
      startDate: parsed.startDate || '',
      startTime: parsed.startTime || '10:00',
      endTime: parsed.endTime || '12:00',
      location: parsed.location || 'Location TBD',
      fee: parsed.fee || '',
      deadline: parsed.deadline || '',
      eligibility: parsed.eligibility || '',
      summary: parsed.summary || 'Extracted from WhatsApp message via NVIDIA fallback.',
      revisedDetails: `${revisedDetailsBase}${imageNotice}`.trim(),
      conflictNote: parsed.conflictNote || '',
      dayPlan: Array.isArray(parsed.dayPlan) ? parsed.dayPlan : [],
      actionSteps: Array.isArray(parsed.actionSteps) ? parsed.actionSteps : [],
      links: mergeEventLinks(parsed.links, []),
      researchUsedWeb: false,
      engine,
      modelUsed,
      fallbackUsed: true,
    });
  } catch (nvidiaErr) {
    failureReasons.push(nvidiaErr instanceof Error ? nvidiaErr.message : String(nvidiaErr));
    res.status(503).json({
      error: `All AI providers failed (${failureReasons.join(' · ')}).`,
    });
  }
});

// Deep AI extraction for a single enlarged email
// Priority: 1. Gemini API -> 2. NVIDIA Primary Key -> 3. NVIDIA Fallback Key
app.post('/api/extract-email', requireOwnerAuth, async (req: Request, res: Response) => {
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const sender = typeof req.body?.sender === 'string' ? req.body.sender.trim() : '';
  const bodyText = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 6000) : '';
  const category = typeof req.body?.category === 'string' ? req.body.category.trim() : 'general';

  if (!subject && !bodyText) {
    res.status(400).json({ error: 'Email content is required for extraction.' });
    return;
  }

  const systemInstruction =
    'Extract structured insights from the given email. Be concise, accurate, and practical. ' +
    'Only include real URLs found in the email text. Indicate clearly whether it is safe to keep, archive, or move to Trash.';

  const failureReasons: string[] = [];

  const ai = getAiClient();
  if (ai) {
    try {
      const { interaction, modelUsed } = await runWithModelFallback(
        ai,
        [MODEL, MODEL_RESEARCH],
        (model) => ({
          model,
          system_instruction: systemInstruction,
          input: JSON.stringify({ sender, subject, category, body: bodyText }),
          generation_config: { thinking_level: 'low' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                summary: { type: 'string' },
                keyPoints: { type: 'array', items: { type: 'string' } },
                actionItems: { type: 'array', items: { type: 'string' } },
                datesMentioned: { type: 'array', items: { type: 'string' } },
                links: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      label: { type: 'string' },
                      url: { type: 'string' },
                    },
                    required: ['label', 'url'],
                  },
                },
                sentiment: { type: 'string' },
                cleanupRecommendation: { type: 'string' },
              },
              required: [
                'summary',
                'keyPoints',
                'actionItems',
                'datesMentioned',
                'links',
                'sentiment',
                'cleanupRecommendation',
              ],
            },
          },
        })
      );

      const parsed = JSON.parse((interaction.output_text || '{}').trim());
      res.json({ ...parsed, poweredByAi: true, engine: 'gemini', modelUsed, fallbackUsed: false });
      return;
    } catch (err) {
      const formatted = formatApiError(err);
      failureReasons.push(`Gemini: ${formatted.message}`);
      console.warn('Gemini /api/extract-email failed — shifting to NVIDIA fallbacks:', formatted.message);
    }
  } else {
    failureReasons.push('Gemini key not configured');
  }

  try {
    const { parsed, engine, modelUsed } = await runNvidiaChatJsonCascade(
      `${systemInstruction} Respond strictly with valid JSON matching: { "summary": string, "keyPoints": string[], "actionItems": string[], "datesMentioned": string[], "links": [{ "label": string, "url": string }], "sentiment": string, "cleanupRecommendation": string }.`,
      JSON.stringify({ sender, subject, category, body: bodyText }),
      { maxTokens: 2200, timeoutMs: 25000 }
    );
    res.json({ ...parsed, poweredByAi: true, engine, modelUsed, fallbackUsed: true });
  } catch (nvidiaErr) {
    failureReasons.push(nvidiaErr instanceof Error ? nvidiaErr.message : String(nvidiaErr));
    res.status(503).json({
      error: `All AI providers failed (${failureReasons.join(' · ')}).`,
    });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Pulse Desk server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Pulse Desk server:', err);
  process.exit(1);
});
