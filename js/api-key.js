const STORAGE_KEY = 'live_en_zh_gemini_api_key_v1';

let memoryKey = '';
let rememberedInStorage = false;

/**
 * Validates and cleans a user-entered Gemini API key.
 * Automatically trims leading/trailing whitespace and rejects spaces, quotes,
 * or accidental `GEMINI_API_KEY=` prefixes.
 */
export function validateApiKey(rawInput) {
  if (typeof rawInput !== 'string') {
    return { valid: false, cleaned: '', error: '請輸入 Gemini API Key。' };
  }

  // Strip zero-width spaces / directional marks often introduced by iOS copy-paste, then trim.
  const trimmed = rawInput
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .trim();
  if (!trimmed) {
    return { valid: false, cleaned: '', error: '請輸入 Gemini API Key。' };
  }

  if (/^(?:export\s+)?(?:GEMINI_API_KEY|GOOGLE_API_KEY|API_KEY)\s*=/i.test(trimmed)) {
    return {
      valid: false,
      cleaned: '',
      error: '請勿貼入 GEMINI_API_KEY= 等前綴，請只貼金鑰本體。',
    };
  }

  if (/["'`“”‘’]/.test(trimmed)) {
    return {
      valid: false,
      cleaned: '',
      error: '金鑰不可包含引號，請移除前後引號後再試。',
    };
  }

  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      cleaned: '',
      error: '金鑰中間不可包含空白或換行字元。',
    };
  }

  if (trimmed.length < 16) {
    return {
      valid: false,
      cleaned: '',
      error: '金鑰長度似乎太短，請確認是否已完整複製 Gemini API Key。',
    };
  }

  if (!/^[\x21-\x7E]+$/.test(trimmed)) {
    return {
      valid: false,
      cleaned: '',
      error: '金鑰包含非英數符號（例如全形字元或中文），請確認是否多複製了其他文字。',
    };
  }

  return { valid: true, cleaned: trimmed, error: '' };
}

/**
 * Masks an API key keeping only head and tail characters, e.g. AIza••••1234.
 */
export function maskApiKey(key) {
  if (!key || typeof key !== 'string') return '';
  const clean = key.trim();
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

/**
 * Redacts any API key occurrences from error messages or URLs so secrets never leak.
 */
export function redactSecrets(message, activeKey = '') {
  if (message == null) return '';
  let text = String(message);
  if (activeKey && activeKey.length >= 8) {
    text = text.split(activeKey).join('[API_KEY_REDACTED]');
    const encoded = encodeURIComponent(activeKey);
    if (encoded !== activeKey) {
      text = text.split(encoded).join('[API_KEY_REDACTED]');
    }
  }
  text = text.replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]');
  text = text.replace(/\b(?:AIza|AQ\.)[0-9A-Za-z_.-]{16,}\b/g, '••••[REDACTED]');
  return text;
}

export function loadStoredApiKey(storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem(STORAGE_KEY);
    if (saved) {
      const check = validateApiKey(saved);
      if (check.valid) {
        memoryKey = check.cleaned;
        rememberedInStorage = true;
        return { key: memoryKey, remembered: true };
      }
      storage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in private browsing modes.
  }
  return { key: memoryKey, remembered: rememberedInStorage };
}

export function saveApiKey(rawKey, { remember = false } = {}, storage = globalThis.localStorage) {
  const check = validateApiKey(rawKey);
  if (!check.valid) {
    return { ok: false, error: check.error };
  }
  memoryKey = check.cleaned;
  rememberedInStorage = Boolean(remember);

  try {
    if (remember) {
      storage?.setItem(STORAGE_KEY, check.cleaned);
    } else {
      storage?.removeItem(STORAGE_KEY);
    }
  } catch {
    rememberedInStorage = false;
  }

  return {
    ok: true,
    key: memoryKey,
    remembered: rememberedInStorage,
    masked: maskApiKey(memoryKey),
  };
}

export function clearApiKey(storage = globalThis.localStorage) {
  memoryKey = '';
  rememberedInStorage = false;
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function getApiKeyState() {
  return {
    key: memoryKey,
    hasKey: Boolean(memoryKey),
    remembered: rememberedInStorage,
    masked: maskApiKey(memoryKey),
  };
}
