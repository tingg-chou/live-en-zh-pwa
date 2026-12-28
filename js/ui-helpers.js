/**
 * Strips stray Markdown syntax or emoji if the model occasionally slips,
 * keeping crisp plain Traditional Chinese text.
 */
export function sanitizeOutputText(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-zA-Z]*\n?|```/g, ''))
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Computes a responsive CSS typography scale class based on translation length.
 */
export function getTranslationScaleClass(text) {
  const len = String(text || '').trim().length;
  if (len === 0) return 'scale-empty';
  if (len <= 10) return 'scale-xl';
  if (len <= 24) return 'scale-lg';
  if (len <= 56) return 'scale-md';
  return 'scale-sm';
}

export function formatShortTime(timestamp) {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return '剛剛';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分鐘前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小時前`;
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes()
  ).padStart(2, '0')}`;
}

export function isIosSafariNotStandalone(nav = globalThis.navigator, win = globalThis.window) {
  if (!nav || !win) return false;
  const ua = nav.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1);
  if (!isIos) return false;

  const isStandalone =
    nav.standalone === true ||
    Boolean(win.matchMedia && win.matchMedia('(display-mode: standalone)').matches);
  if (isStandalone) return false;

  // Exclude Chrome/Firefox/Edge on iOS since only Safari supports Add to Home Screen properly.
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
  return !isOtherIosBrowser;
}

// Explicit spoken English letter names and common ASR homophones when spelling aloud.
const EXPLICIT_LETTER_NAMES = {
  ay: 'a',
  bee: 'b',
  cee: 'c',
  dee: 'd',
  eff: 'f',
  gee: 'g',
  aitch: 'h',
  jay: 'j',
  kay: 'k',
  el: 'l',
  ell: 'l',
  em: 'm',
  en: 'n',
  oh: 'o',
  pee: 'p',
  cue: 'q',
  queue: 'q',
  ar: 'r',
  ess: 's',
  tee: 't',
  vee: 'v',
  ex: 'x',
  wy: 'y',
  wye: 'y',
  zee: 'z',
  zed: 'z',
};

const AMBIGUOUS_HOMOPHONE_LETTERS = {
  see: 'c',
  sea: 'c',
  eye: 'i',
  pea: 'p',
  are: 'r',
  tea: 't',
  you: 'u',
  why: 'y',
};

/**
 * Automatically detects when a transcript or typed input is letter-by-letter English spelling
 * (e.g. "s u b t l e", "S. U. B. T. L. E.", "c-a-t", "c o double m i t", "double u o r d").
 * Avoids false positives on normal English sentences like "I see a cat" or "are you okay".
 */
export function detectSpellingSequence(rawText) {
  if (typeof rawText !== 'string') {
    return { isSpelling: false, letters: '', formatted: '' };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return { isSpelling: false, letters: '', formatted: '' };
  }

  // Fast path: explicit hyphen-separated single letters (e.g. "s-u-b-t-l-e" or "a-b").
  if (/^[A-Za-z](?:\s*-\s*[A-Za-z]){1,}$/.test(trimmed)) {
    const chars = trimmed
      .split('-')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return {
      isSpelling: true,
      letters: chars.join(''),
      formatted: chars.map((c) => c.toUpperCase()).join('-'),
    };
  }

  // Split on whitespace, commas, periods, hyphens, slashes.
  const rawTokens = trimmed
    .replace(/([A-Za-z])\.(?=[A-Za-z])/g, '$1 ')
    .split(/[\s,./;:-]+/)
    .map((t) => t.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '').toLowerCase())
    .filter(Boolean);

  if (rawTokens.length < 2) {
    return { isSpelling: false, letters: '', formatted: '' };
  }

  const letters = [];
  let pureSingleCount = 0;
  let explicitNameCount = 0;
  let ambiguousHomophoneCount = 0;
  let nonLetterCount = 0;

  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i];

    // Handle "double u" -> "w" and "double <letter>" -> "<letter><letter>".
    if (tok === 'double' && i + 1 < rawTokens.length) {
      const next = rawTokens[i + 1];
      if (next === 'u' || next === 'you') {
        letters.push('w');
        explicitNameCount += 1;
        i += 1;
        continue;
      }
      if (/^[a-z]$/.test(next)) {
        letters.push(next, next);
        pureSingleCount += 2;
        i += 1;
        continue;
      }
      const mappedNext = EXPLICIT_LETTER_NAMES[next] || AMBIGUOUS_HOMOPHONE_LETTERS[next];
      if (mappedNext) {
        letters.push(mappedNext, mappedNext);
        explicitNameCount += 2;
        i += 1;
        continue;
      }
    }

    if (/^[a-z]$/.test(tok)) {
      letters.push(tok);
      pureSingleCount += 1;
    } else if (EXPLICIT_LETTER_NAMES[tok]) {
      letters.push(EXPLICIT_LETTER_NAMES[tok]);
      explicitNameCount += 1;
    } else if (AMBIGUOUS_HOMOPHONE_LETTERS[tok]) {
      letters.push(AMBIGUOUS_HOMOPHONE_LETTERS[tok]);
      ambiguousHomophoneCount += 1;
    } else {
      nonLetterCount += 1;
    }
  }

  const totalLetters = letters.length;
  const strongLetterTokens = pureSingleCount + explicitNameCount;

  // Require all tokens to be letter-like (no regular multi-letter words like "cat"/"okay"/"boy")
  // AND enough strong letter evidence so normal short phrases ("I see you") never false-positive.
  const isSpelling =
    nonLetterCount === 0 &&
    totalLetters >= 3 &&
    (strongLetterTokens >= 3 ||
      (totalLetters >= 4 && strongLetterTokens >= 2) ||
      (totalLetters >= 5 && strongLetterTokens >= 1 && ambiguousHomophoneCount >= 1));

  if (!isSpelling) {
    return { isSpelling: false, letters: '', formatted: '' };
  }

  return {
    isSpelling: true,
    letters: letters.join(''),
    formatted: letters.map((c) => c.toUpperCase()).join('-'),
  };
}

export function buildSpellingPrompt(spelling) {
  return `使用者正在用逐字拼寫英文字母查單字，拼出的字母是 ${spelling.formatted}（合併參考：${spelling.letters}）。請自動容許相近發音字母誤聽（如 b/p/d/t/v、m/n、f/s、c/z、g/j、a/e/i、r/l）或少拼多拼一兩個字母，直接拼回最合理的完整英文單字並給簡短台灣繁體中文意思，不要把字母逐一唸回去。`;
}
