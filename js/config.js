export const WS_ENDPOINT_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey';

export const MODELS = [
  {
    id: 'gemini-live-1',
    label: 'Gemini Live 1（推薦・最新穩定版）',
    freeNote: '免費方案：5 RPM / 65K TPM / 20 RPD，回應最快',
    supportsLanguageCode: true,
    supportsContextUpdate: true,
    supportsResumption: true,
  },
  {
    id: 'gemini-4-live',
    label: 'Gemini 4 Live（穩定版・免費重連友好）',
    freeNote: '免費方案：65K TPM（文件未設 RPD 上限），適合頻繁重連',
    supportsLanguageCode: true,
    supportsContextUpdate: true,
    supportsResumption: true,
  },
];

export const VOICES = [
  { id: 'Aoede', label: 'Aoede（輕快自然）' },
  { id: 'Kore', label: 'Kore（清晰堅定）' },
  { id: 'Sulafat', label: 'Sulafat（溫暖沉穩）' },
  { id: 'Zephyr', label: 'Zephyr（明亮流暢）' },
  { id: 'Puck', label: 'Puck（活潑清晰）' },
  { id: 'Leda', label: 'Leda（柔和自然）' },
];

export const VAD_PRESETS = {
  fast: {
    id: 'fast',
    label: '快速',
    description: '停頓約 0.4 秒即回覆，適合單字速查',
    startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
    endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
    prefixPaddingMs: 120,
    silenceDurationMs: 400,
  },
  normal: {
    id: 'normal',
    label: '一般',
    description: '停頓約 0.75 秒回覆，兼顧速度與自然拼字',
    startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
    endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
    prefixPaddingMs: 160,
    silenceDurationMs: 750,
  },
  slow: {
    id: 'slow',
    label: '慢速（逐字拼寫）',
    description: '停頓約 1.4 秒才結尾，適合慢慢逐字拼長單字',
    startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
    endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
    prefixPaddingMs: 220,
    silenceDurationMs: 1400,
  },
};

export const DEFAULT_SETTINGS = {
  model: 'gemini-live-1',
  customModel: '',
  voice: 'Aoede',
  vadPreset: 'normal',
  includeTechMeaning: true,
  keepScreenAwake: true,
  speakOutput: true,
  theme: 'auto',
};

export const FOLLOWUP_COMMANDS = [
  { id: 'explain', label: '解釋一下', prompt: '解釋一下剛剛那個英文的用法和語氣差異，簡短用台灣繁體中文回答。' },
  { id: 'example', label: '舉例', prompt: '舉一個簡短實用的英文例句，並附上台灣繁體中文翻譯。' },
  { id: 'spell', label: '怎麼拼', prompt: '請直接告訴我剛剛那個英文單字的正確拼法（完整單字），不用解釋其他內容。' },
  { id: 'repeat', label: '再說一次', prompt: '請用台灣繁體中文再簡短重說一次剛剛的翻譯。' },
];

export const AUDIO_INPUT_SAMPLE_RATE = 16000;
export const AUDIO_OUTPUT_SAMPLE_RATE = 24000;
export const PAUSE_AUTO_CLOSE_MS = 60000;
export const TEXT_IDLE_CLOSE_MS = 75000;
export const MAX_HISTORY_ITEMS = 500;

export function getModelMeta(modelId) {
  const found = MODELS.find((m) => m.id === modelId);
  if (found) return found;
  const isLegacy25 = typeof modelId === 'string' && modelId.includes('2.5');
  return {
    id: modelId,
    label: modelId,
    freeNote: '自訂模型',
    supportsLanguageCode: !isLegacy25,
    supportsContextUpdate: !isLegacy25,
    supportsResumption: true,
  };
}

export function buildSystemInstruction({ includeTechMeaning = true } = {}) {
  const techRule = includeTechMeaning
    ? '若該字有常見電腦、軟體或工程義（如 stall、flush、thread、commit、patch），請並列標註，例如「（電腦：清空緩衝區）」。'
    : '僅提供日常最常用中文意思，不必主動補充電腦或工程專業義。';

  return [
    'RESPOND IN Traditional Chinese (Taiwan Mandarin). YOU MUST RESPOND UNMISTAKABLY IN Traditional Chinese (Taiwan Mandarin).',
    '你是極速「即時英翻中」連續語音翻譯機，專門服務台灣使用者。',
    '連續翻譯最高原則：這是一個持續進行的多輪翻譯工作階段，使用者會接連說出一個又一個獨立、彼此無關的英文單字、拼寫、片語或句子。每一次聽到任何可辨識的英文（即使只是單一個短短的英文字，或與上一輪毫無關聯），都必須立刻翻譯並唸出台灣繁體中文，絕對不要在第一輪後停止回覆、不要等待使用者講完整句、也不要忽略後續單字。',
    '回覆越快越好、越短越好。一律使用台灣繁體中文與台灣常用詞彙（如軟體、記憶體、伺服器、緩衝區、介面、檔案、效能）。',
    '嚴格禁止：不要寒暄、不要開場白、不要結尾追問、不要使用任何 Markdown 符號（如星號、井字號、反引號、項目符號）或 emoji，只輸出純文字。',
    '請依輸入類型遵守以下規則：',
    `1. 單一英文字：只回覆「英文單字：最常用中文（詞性簡稱）」，例如「subtle：微妙的（形）；細微的（形）」。多義字最多列 2 到 3 個重點義。${techRule}若有極易混淆的近音字，可於句尾簡短補充一句（如「易混淆：...」）。`,
    '2. 自動偵測英文字母拼字（極重要）：只要聽到使用者在唸一串英文字母（例如 a-p-p-l-e、s u b t l e、double u 代表 w、double m 代表 mm，或字母發音被誤聽成同音詞如 see/bee/tea/you/are/why/eye/oh/pea/jay/kay），請立刻自動切換為拼字模式！把字母組合還原成最合理的正確完整英文單字（主動容許台灣腔常見相近字母誤聽：b/p/d/t/v、m/n、f/s/x、c/z/s、g/j、a/e/i、r/l，並容許少拼或多拼一兩個字母）。若上一輪剛發生發音誤判，請優先結合上一輪發音線索拼出使用者真正想查的字。直接用「完整英文單字：中文（詞性）」回覆並唸出完整單字與中文，絕對不要逐一唸回字母，也絕不可把字母逐字直譯成無關中文。',
    '3. 連續英文單詞或片語：若是固定片語或慣用語，直接給整體自然繁中意思；若是不相干的並列單字，逐一簡短列出「單字：中文」。',
    '4. 英文句子：直接給自然簡潔的台灣繁體中文翻譯。即使遇到英文問句，或 stop、wait、bye、hello、thank you 等詞彙，一律只翻譯成中文，絕不回答問題、絕不聊天、也絕不當作控制指令。',
    '5. 中文追問指令：只有在使用者以中文說或輸入「解釋一下」、「舉例」、「怎麼拼」、「再說一次」時，針對上一筆查詢簡短回應（仍禁止寒暄與 Markdown）。',
    '6. 純噪音處理：只有在完全沒有任何英文字詞或中文追問、純屬咳嗽或背景雜音時才保持沉默；只要聽到模糊英文，一律給出最可能的單字與翻譯，並在開頭標註「可能是」。',
  ].join('\n');
}
