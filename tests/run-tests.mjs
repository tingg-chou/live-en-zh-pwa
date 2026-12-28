import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VAD_PRESETS,
  buildSystemInstruction,
} from '../js/config.js';
import {
  clearApiKey,
  getApiKeyState,
  loadStoredApiKey,
  maskApiKey,
  redactSecrets,
  saveApiKey,
  validateApiKey,
} from '../js/api-key.js';
import {
  base64ToUint8,
  computeRmsLevel,
  downsampleFloat32ToInt16,
  int16ToBase64,
  pcm16LeBytesToFloat32,
} from '../js/audio-utils.js';
import {
  GeminiLiveClient,
  buildSetupPayload,
  classifyCloseEvent,
  parsePcmSampleRate,
} from '../js/gemini-live.js';
import { HistoryStore, escapeCsvCell } from '../js/history.js';
import {
  getTranslationScaleClass,
  sanitizeOutputText,
} from '../js/ui-helpers.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

class MockWebSocket {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0; // CONNECTING
    this.sent = [];
    this.binaryType = 'blob';
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    MockWebSocket.instances.push(this);
  }

  send(data) {
    this.sent.push(data);
  }

  close(code = 1000, reason = '') {
    this.readyState = 3;
    if (this.onclose) {
      this.onclose({ code, reason });
    }
  }

  emitOpen() {
    this.readyState = 1;
    if (this.onopen) this.onopen();
  }

  emitMessage(data) {
    if (this.onmessage) this.onmessage({ data });
  }

  emitError() {
    if (this.onerror) this.onerror(new Event('error'));
  }

  emitClose(code, reason = '') {
    this.readyState = 3;
    if (this.onclose) this.onclose({ code, reason });
  }
}

/* ==================== 1. API Key Validation, Storage & Redaction ==================== */

test('validateApiKey trims whitespace, allows dots, and rejects malformed formats', () => {
  const validKey = 'AIzaSyTestKey1234567890_abc-XYZ';
  assert.deepEqual(validateApiKey(`  ${validKey}\n`), {
    valid: true,
    cleaned: validKey,
    error: '',
  });

  const dottedKey = 'AQ.Ab8RN6TestKey.1234567890_abc-XYZ';
  assert.deepEqual(validateApiKey(` \u200B${dottedKey}\uFEFF `), {
    valid: true,
    cleaned: dottedKey,
    error: '',
  });

  assert.equal(validateApiKey('').valid, false);
  assert.equal(validateApiKey('   ').valid, false);

  const envPaste = validateApiKey(`GEMINI_API_KEY=${validKey}`);
  assert.equal(envPaste.valid, false);
  assert.match(envPaste.error, /GEMINI_API_KEY=/);

  const quoted = validateApiKey(`"${validKey}"`);
  assert.equal(quoted.valid, false);
  assert.match(quoted.error, /引號/);

  const spaced = validateApiKey('AIzaSyTest Key1234567890_abc');
  assert.equal(spaced.valid, false);
  assert.match(spaced.error, /空白/);

  const shortKey = validateApiKey('AIza1234');
  assert.equal(shortKey.valid, false);

  const nonAscii = validateApiKey('AIzaSy中文金鑰123456789012345');
  assert.equal(nonAscii.valid, false);
});

test('maskApiKey and redactSecrets never expose raw keys', () => {
  const secret = 'AIzaSySecretValue9876543210ABCD';
  assert.equal(maskApiKey(secret), 'AIza••••ABCD');

  const dottedSecret = 'AQ.Ab8RN6SecretValue.9876543210WXYZ';
  assert.equal(maskApiKey(dottedSecret), 'AQ.A••••WXYZ');

  const rawError = `WebSocket failed for wss://generativelanguage.googleapis.com/ws?key=${secret} (bad key ${secret} and ${dottedSecret})`;
  const safe = redactSecrets(rawError, secret);
  assert.equal(safe.includes(secret), false);
  assert.equal(safe.includes('SecretValue'), false);
  assert.equal(safe.includes(dottedSecret), false);
});

test('saveApiKey respects remember toggle (localStorage vs memory-only)', () => {
  const storage = createMemoryStorage();
  const keyA = 'AIzaSyRememberedKey_12345678901';
  const keyB = 'AIzaSyMemoryOnlyKey_09876543210';

  clearApiKey(storage);
  const res1 = saveApiKey(keyA, { remember: true }, storage);
  assert.equal(res1.ok, true);
  assert.equal(res1.remembered, true);
  assert.equal(getApiKeyState().hasKey, true);

  // Simulate reload from storage
  clearApiKey(createMemoryStorage());
  const loaded = loadStoredApiKey(storage);
  assert.equal(loaded.key, keyA);
  assert.equal(loaded.remembered, true);

  // Switch to memory-only (shared device mode)
  const res2 = saveApiKey(keyB, { remember: false }, storage);
  assert.equal(res2.ok, true);
  assert.equal(res2.remembered, false);
  assert.equal(storage.getItem('live_en_zh_gemini_api_key_v1'), null);
  assert.equal(getApiKeyState().key, keyB);

  clearApiKey(storage);
  assert.equal(getApiKeyState().hasKey, false);
});

/* ==================== 2. Audio Downsampling & PCM Utils ==================== */

test('downsampleFloat32ToInt16 converts 48kHz to 16kHz cleanly without clipping', () => {
  const inputRate = 48000;
  const targetRate = 16000;
  const durationSec = 0.1; // 4800 samples -> 1600 samples
  const input = new Float32Array(inputRate * durationSec);
  const freq = 440;
  for (let i = 0; i < input.length; i += 1) {
    input[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / inputRate);
  }

  const pcm = downsampleFloat32ToInt16(input, inputRate, targetRate);
  assert.equal(pcm.length, 1600);

  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    peak = Math.max(peak, Math.abs(pcm[i]));
  }
  // 0.5 amplitude * 32767 ≈ 16383 (allow small box-filter attenuation at 440Hz)
  assert.ok(peak > 15000 && peak < 17000, `Expected peak around 16383, got ${peak}`);
});

test('downsampleFloat32ToInt16 handles 44.1kHz -> 16kHz and 16kHz passthrough', () => {
  const buf441 = new Float32Array(4410).fill(0.25);
  const res441 = downsampleFloat32ToInt16(buf441, 44100, 16000);
  assert.equal(res441.length, 1600);
  assert.ok(Math.abs(res441[800] - Math.round(0.25 * 32767)) <= 2);

  const buf16 = new Float32Array([0, 1, -1, 1.5, -1.5]);
  const res16 = downsampleFloat32ToInt16(buf16, 16000, 16000);
  assert.deepEqual(Array.from(res16), [0, 32767, -32768, 32767, -32768]);
});

test('Int16 -> Base64 -> Uint8 -> Float32 PCM roundtrip preserves waveform', () => {
  const original = new Int16Array([0, 16384, -16384, 32767, -32768]);
  const b64 = int16ToBase64(original);
  const bytes = base64ToUint8(b64);
  const floats = pcm16LeBytesToFloat32(bytes);
  assert.equal(floats.length, original.length);
  assert.equal(floats[0], 0);
  assert.ok(Math.abs(floats[1] - 0.5) < 0.001);
  assert.ok(Math.abs(floats[2] + 0.5) < 0.001);
  assert.ok(floats[3] > 0.999 && floats[3] <= 1);
  assert.equal(floats[4], -1);
});

test('computeRmsLevel returns bounded [0, 1] values', () => {
  assert.equal(computeRmsLevel(new Float32Array(128)), 0);
  const loud = new Float32Array(128).fill(1);
  assert.equal(computeRmsLevel(loud), 1);
  const mid = new Float32Array(128).fill(0.1);
  const level = computeRmsLevel(mid);
  assert.ok(level > 0 && level < 1);
});

/* ==================== 3. Gemini Live Protocol, Multi-turn, Blob Ordering & Errors ==================== */

test('buildSetupPayload matches Gemini Live API v1beta schema and VAD presets', () => {
  const slowPayload = buildSetupPayload({
    model: 'gemini-live-1',
    voice: 'Kore',
    vadPreset: 'slow',
    includeTechMeaning: true,
    resumptionHandle: 'handle-xyz',
  });

  assert.equal(slowPayload.setup.model, 'models/gemini-live-1');
  assert.deepEqual(slowPayload.setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(
    slowPayload.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    'Kore'
  );
  assert.equal(slowPayload.setup.generationConfig.speechConfig.languageCode, 'cmn');
  assert.equal(
    slowPayload.setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs,
    VAD_PRESETS.slow.silenceDurationMs
  );
  assert.equal(
    slowPayload.setup.realtimeInputConfig.activityHandling,
    'START_OF_ACTIVITY_INTERRUPTS'
  );
  assert.deepEqual(slowPayload.setup.sessionResumption, { handle: 'handle-xyz' });
  assert.deepEqual(slowPayload.setup.contextWindowCompression, { slidingWindow: {} });
  assert.equal(parsePcmSampleRate('audio/pcm;rate=24000'), 24000);
  assert.equal(parsePcmSampleRate('audio/pcm;rate=16000'), 16000);
  assert.equal(parsePcmSampleRate('audio/pcm'), 24000);
});

test('GeminiLiveClient handles single-turn, multi-turn, barge-in, contextUpdate, and GoAway', async () => {
  MockWebSocket.instances = [];
  const events = [];
  const client = new GeminiLiveClient({
    WebSocketImpl: MockWebSocket,
    onSetupComplete: () => events.push(['setupComplete']),
    onInputTranscript: (text, meta) => events.push(['input', text, meta.interim]),
    onOutputTranscript: (text) => events.push(['output', text]),
    onAudioChunk: (data, rate) => events.push(['audio', data, rate]),
    onInterrupted: () => events.push(['interrupted']),
    onGenerationComplete: () => events.push(['genComplete']),
    onTurnComplete: () => events.push(['turnComplete']),
    onWaitingForInput: () => events.push(['waitingForInput']),
    onVoiceActivity: (type) => events.push(['voiceActivity', type]),
    onGoAway: (g) => events.push(['goAway', g.timeLeft, g.hasResumptionHandle]),
  });

  const connectPromise = client.connect({
    apiKey: 'AIzaSyMockKey1234567890123456',
    model: 'gemini-live-1',
    voice: 'Aoede',
    vadPreset: 'normal',
    includeTechMeaning: true,
  });

  const ws = MockWebSocket.instances[0];
  ws.emitOpen();
  assert.equal(ws.sent.length, 1);
  assert.equal(JSON.parse(ws.sent[0]).setup.model, 'models/gemini-live-1');

  ws.emitMessage(JSON.stringify({ setupComplete: {} }));
  await connectPromise;
  assert.equal(client.isOpen, true);

  // Turn 1: voice audio + transcript + audio output
  assert.equal(client.sendAudioChunk('AAAA'), true);
  ws.emitMessage(JSON.stringify({ serverContent: { interimInputTranscription: { text: 'sub' } } }));
  ws.emitMessage(JSON.stringify({ serverContent: { inputTranscription: { text: 'subtle' } } }));
  ws.emitMessage(
    JSON.stringify({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AQID' } }] },
        outputTranscription: { text: 'subtle：微妙的（形）' },
      },
    })
  );
  ws.emitMessage(JSON.stringify({ serverContent: { generationComplete: true } }));
  ws.emitMessage(JSON.stringify({ serverContent: { turnComplete: true } }));

  // Turn 2: continuous second word where voiceActivity + waitingForInput fires
  ws.emitMessage(JSON.stringify({ voiceActivity: { type: 'ACTIVITY_END' } }));
  ws.emitMessage(JSON.stringify({ serverContent: { waitingForInput: true } }));

  // Turn 3: follow-up text + barge-in + mid-session contextUpdate
  assert.equal(client.sendText('舉例'), true);
  ws.emitMessage(JSON.stringify({ serverContent: { interrupted: true } }));
  assert.equal(client.updateSystemInstruction({ includeTechMeaning: false }), true);
  const lastSent = JSON.parse(ws.sent[ws.sent.length - 1]);
  assert.ok(lastSent.contextUpdate.systemInstruction.parts[0].text.includes('不必主動補充電腦'));

  // Session resumption update + GoAway
  ws.emitMessage(
    JSON.stringify({ sessionResumptionUpdate: { resumable: true, newHandle: 'resume-token-1' } })
  );
  ws.emitMessage(JSON.stringify({ goAway: { timeLeft: '45s' } }));

  await client.decodeChain;

  assert.ok(events.some(([t]) => t === 'setupComplete'));
  assert.ok(events.some(([t, v, i]) => t === 'input' && v === 'sub' && i === true));
  assert.ok(events.some(([t, v, i]) => t === 'input' && v === 'subtle' && i === false));
  assert.ok(events.some(([t, v]) => t === 'output' && v === 'subtle：微妙的（形）'));
  assert.ok(events.some(([t, d, r]) => t === 'audio' && d === 'AQID' && r === 24000));
  assert.ok(events.some(([t, v]) => t === 'voiceActivity' && v === 'ACTIVITY_END'));
  assert.ok(events.some(([t]) => t === 'waitingForInput'));
  assert.ok(events.some(([t]) => t === 'interrupted'));
  assert.ok(events.some(([t, left, has]) => t === 'goAway' && left === '45s' && has === true));

  // Reconnect with reuseSession=true passes the resumption handle!
  const reconnectPromise = client.connect({
    apiKey: 'AIzaSyMockKey1234567890123456',
    model: 'gemini-live-1',
    voice: 'Aoede',
    vadPreset: 'normal',
    includeTechMeaning: false,
    reuseSession: true,
  });
  const ws2 = MockWebSocket.instances[1];
  ws2.emitOpen();
  const setup2 = JSON.parse(ws2.sent[0]).setup;
  assert.deepEqual(setup2.sessionResumption, { handle: 'resume-token-1' });
  ws2.emitMessage(JSON.stringify({ setupComplete: {} }));
  await reconnectPromise;
  client.disconnect();
});

test('GeminiLiveClient decodes Blob messages in strict FIFO order', async () => {
  MockWebSocket.instances = [];
  const received = [];
  const client = new GeminiLiveClient({
    WebSocketImpl: MockWebSocket,
    onOutputTranscript: (text) => received.push(text),
  });

  const p = client.connect({ apiKey: 'AIzaSyMockKey1234567890123456' });
  const ws = MockWebSocket.instances[0];
  ws.emitOpen();
  ws.emitMessage(JSON.stringify({ setupComplete: {} }));
  await p;

  // Simulate a slow Blob followed immediately by a fast Blob.
  const slowBlob = {
    text: () =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve(JSON.stringify({ serverContent: { outputTranscription: { text: '第一段' } } })),
          35
        )
      ),
  };
  const fastBlob = {
    text: () =>
      Promise.resolve(JSON.stringify({ serverContent: { outputTranscription: { text: '第二段' } } })),
  };

  ws.emitMessage(slowBlob);
  ws.emitMessage(fastBlob);
  await client.decodeChain;

  assert.deepEqual(received, ['第一段', '第二段']);
  client.disconnect();
});

test('onerror does not swallow onclose and auth 1008 triggers modal with redacted key', async () => {
  MockWebSocket.instances = [];
  const secretKey = 'AIzaSyBadSecretKey1234567890123';
  let closePayload = null;
  const client = new GeminiLiveClient({
    WebSocketImpl: MockWebSocket,
    onClose: (payload) => {
      closePayload = payload;
    },
  });

  const connectPromise = client.connect({ apiKey: secretKey });
  const ws = MockWebSocket.instances[0];
  ws.emitError();
  ws.emitClose(1008, `API key not valid: ${secretKey}`);

  await assert.rejects(connectPromise, (err) => {
    assert.equal(err.closeCode, 1008);
    assert.equal(err.closeInfo.shouldReopenKeyModal, true);
    assert.equal(err.message.includes(secretKey), false);
    return true;
  });

  assert.ok(closePayload);
  assert.equal(closePayload.code, 1008);
  assert.equal(closePayload.hadTransportError, true);
  assert.equal(closePayload.reason.includes(secretKey), false);

  // Verify inactivity 1008 does NOT reopen key modal
  const inactivity = classifyCloseEvent(1008, 'Session closed due to client inactivity.');
  assert.equal(inactivity.kind, 'inactivity');
  assert.equal(inactivity.shouldReopenKeyModal, false);

  // Verify quota 1011 classification
  const quota = classifyCloseEvent(1011, 'RESOURCE_EXHAUSTED quota exceeded');
  assert.equal(quota.kind, 'quota');
});

/* ==================== 4. History Store & UI Helpers ==================== */

test('HistoryStore supports add, search, favorite cap preservation, and BOM CSV export', () => {
  const storage = createMemoryStorage();
  const store = new HistoryStore(storage, 3);

  const a = store.add({ input: 'flush', output: 'flush：沖洗（動）；清空緩衝區（電腦）', mode: 'voice' });
  store.toggleFavorite(a.id);
  store.add({ input: 'stall', output: 'stall：停頓（動）', mode: 'text' });
  store.add({ input: 'subtle', output: 'subtle：微妙的（形）', mode: 'voice' });
  // 4th item should evict oldest non-favorite ("stall"), preserving favorite ("flush")!
  store.add({ input: 'hello, "world"', output: '你好，「世界」', mode: 'text' });

  assert.equal(store.count, 3);
  assert.equal(store.list({ favoritesOnly: true }).length, 1);
  assert.equal(store.list({ query: 'flush' }).length, 1);
  assert.equal(store.list({ query: 'stall' }).length, 0);

  const csv = store.toCsv();
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.ok(csv.includes('"hello, ""world"""'));
  assert.equal(escapeCsvCell('a,b'), '"a,b"');

  store.deleteById(a.id);
  assert.equal(store.count, 2);
  store.clear();
  assert.equal(store.count, 0);
});

test('sanitizeOutputText, getTranslationScaleClass, and buildSystemInstruction work as expected', () => {
  assert.equal(sanitizeOutputText('**subtle**：`微妙的`（形）✨'), 'subtle：微妙的（形）');
  assert.equal(sanitizeOutputText('### 標題\n- 項目一'), '標題\n項目一');

  assert.equal(getTranslationScaleClass(''), 'scale-empty');
  assert.equal(getTranslationScaleClass('微妙的'), 'scale-xl');
  assert.equal(getTranslationScaleClass('subtle：微妙的（形）；細微的（形）'), 'scale-lg');
  assert.equal(getTranslationScaleClass('這是一段中等長度的台灣繁體中文翻譯結果，用來確認字體大小會自動縮放。'), 'scale-md');
  assert.equal(getTranslationScaleClass('這是一段非常長的說明與例句翻譯，字數超過五十六個中文字的時候應該自動切換為舒適閱讀的較小字級，確保在 iPhone 螢幕上完整清楚顯示不會被裁切。'), 'scale-sm');

  const withTech = buildSystemInstruction({ includeTechMeaning: true });
  const withoutTech = buildSystemInstruction({ includeTechMeaning: false });
  assert.ok(withTech.includes('電腦：清空緩衝區'));
  assert.ok(withoutTech.includes('不必主動補充電腦'));
  assert.ok(withTech.includes('自動偵測英文字母拼字'));
});

test('detectSpellingSequence detects spoken/typed letter spelling without false positives', async () => {
  const { detectSpellingSequence, buildSpellingPrompt } = await import('../js/ui-helpers.js');

  assert.deepEqual(detectSpellingSequence('s u b t l e'), {
    isSpelling: true,
    letters: 'subtle',
    formatted: 'S-U-B-T-L-E',
  });
  assert.deepEqual(detectSpellingSequence('S. U. B. T. L. E.'), {
    isSpelling: true,
    letters: 'subtle',
    formatted: 'S-U-B-T-L-E',
  });
  assert.deepEqual(detectSpellingSequence('c-a-t'), {
    isSpelling: true,
    letters: 'cat',
    formatted: 'C-A-T',
  });
  assert.deepEqual(detectSpellingSequence('c o double m i t'), {
    isSpelling: true,
    letters: 'commit',
    formatted: 'C-O-M-M-I-T',
  });
  assert.deepEqual(detectSpellingSequence('double u o r d'), {
    isSpelling: true,
    letters: 'word',
    formatted: 'W-O-R-D',
  });
  assert.deepEqual(detectSpellingSequence('eff l u s aitch'), {
    isSpelling: true,
    letters: 'flush',
    formatted: 'F-L-U-S-H',
  });

  const prompt = buildSpellingPrompt(detectSpellingSequence('s u b t l e'));
  assert.ok(prompt.includes('S-U-B-T-L-E'));
  assert.ok(prompt.includes('subtle'));

  // Negative cases: normal English words/sentences must NOT trigger spelling mode.
  assert.equal(detectSpellingSequence('I see a cat').isSpelling, false);
  assert.equal(detectSpellingSequence('I see you').isSpelling, false);
  assert.equal(detectSpellingSequence('are you okay').isSpelling, false);
  assert.equal(detectSpellingSequence('subtle').isSpelling, false);
  assert.equal(detectSpellingSequence('AI').isSpelling, false);
  assert.equal(detectSpellingSequence('hello world').isSpelling, false);
});
