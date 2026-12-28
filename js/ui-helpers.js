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
