import { MAX_HISTORY_ITEMS } from './config.js';

const HISTORY_STORAGE_KEY = 'live_en_zh_history_v1';

export class HistoryStore {
  constructor(storage = globalThis.localStorage, maxItems = MAX_HISTORY_ITEMS) {
    this.storage = storage;
    this.maxItems = maxItems;
    this.items = this._load();
  }

  _load() {
    try {
      const raw = this.storage?.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item) => item && typeof item.id === 'string' && typeof item.output === 'string')
        .slice(0, this.maxItems);
    } catch {
      return [];
    }
  }

  _save() {
    try {
      this.storage?.setItem(HISTORY_STORAGE_KEY, JSON.stringify(this.items));
    } catch {
      // Ignore quota errors in private mode.
    }
  }

  list({ query = '', favoritesOnly = false } = {}) {
    const q = String(query || '').trim().toLowerCase();
    return this.items.filter((item) => {
      if (favoritesOnly && !item.favorite) return false;
      if (!q) return true;
      return (
        (item.input || '').toLowerCase().includes(q) ||
        (item.output || '').toLowerCase().includes(q)
      );
    });
  }

  getAll() {
    return this.items.slice();
  }

  get count() {
    return this.items.length;
  }

  getById(id) {
    return this.items.find((item) => item.id === id) || null;
  }

  add({ input = '', output = '', mode = 'voice', isFollowup = false }) {
    const cleanOut = String(output || '').trim();
    const cleanIn = String(input || '').trim();
    if (!cleanOut) return null;

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      input: cleanIn,
      output: cleanOut,
      mode,
      isFollowup: Boolean(isFollowup),
      favorite: false,
    };

    this.items.unshift(entry);
    if (this.items.length > this.maxItems) {
      // Preserve favorites when trimming oldest entries if possible.
      const overflow = this.items.length - this.maxItems;
      for (let removed = 0; removed < overflow; removed += 1) {
        let removeIdx = -1;
        for (let i = this.items.length - 1; i >= 0; i -= 1) {
          if (!this.items[i].favorite) {
            removeIdx = i;
            break;
          }
        }
        if (removeIdx === -1) {
          this.items.pop();
        } else {
          this.items.splice(removeIdx, 1);
        }
      }
    }

    this._save();
    return entry;
  }

  toggleFavorite(id) {
    const target = this.items.find((item) => item.id === id);
    if (!target) return null;
    target.favorite = !target.favorite;
    this._save();
    return target;
  }

  deleteById(id) {
    const idx = this.items.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    this.items.splice(idx, 1);
    this._save();
    return true;
  }

  clear() {
    this.items = [];
    this._save();
  }

  toCsv() {
    const header = ['時間', '來源模式', '英文輸入', '繁中翻譯', '收藏'];
    const rows = [header];
    for (const item of this.items) {
      const iso = new Date(item.timestamp).toLocaleString('zh-TW', { hour12: false });
      const modeLabel = item.isFollowup ? '追問' : item.mode === 'text' ? '打字' : '語音';
      rows.push([
        iso,
        modeLabel,
        item.input || '',
        item.output || '',
        item.favorite ? '是' : '否',
      ]);
    }
    const csvBody = rows.map((cols) => cols.map(escapeCsvCell).join(',')).join('\r\n');
    // UTF-8 BOM so iOS Numbers / Excel renders Traditional Chinese cleanly.
    return `\uFEFF${csvBody}`;
  }
}

export function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
