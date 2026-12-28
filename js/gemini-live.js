import {
  AUDIO_INPUT_SAMPLE_RATE,
  AUDIO_OUTPUT_SAMPLE_RATE,
  VAD_PRESETS,
  WS_ENDPOINT_BASE,
  buildSystemInstruction,
  getModelMeta,
} from './config.js';
import { redactSecrets } from './api-key.js';

const RESUMPTION_MAX_AGE_MS = 50 * 60 * 1000; // Stay safely under gemini-live-1's 1-hour detached retention.

/**
 * Builds the initial BidiGenerateContentSetup payload per Gemini Live API v1beta schema.
 */
export function buildSetupPayload({
  model = 'gemini-live-1',
  voice = 'Aoede',
  vadPreset = 'normal',
  includeTechMeaning = true,
  resumptionHandle = '',
} = {}) {
  const modelId = model.replace(/^models\//, '').trim() || 'gemini-live-1';
  const meta = getModelMeta(modelId);
  const vad = VAD_PRESETS[vadPreset] || VAD_PRESETS.normal;

  const speechConfig = {
    voiceConfig: {
      prebuiltVoiceConfig: {
        voiceName: voice || 'Aoede',
      },
    },
  };

  if (meta.supportsLanguageCode) {
    speechConfig.languageCode = 'cmn';
  }

  const setup = {
    model: `models/${modelId}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig,
    },
    systemInstruction: {
      parts: [{ text: buildSystemInstruction({ includeTechMeaning }) }],
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: {
        disabled: false,
        startOfSpeechSensitivity: vad.startOfSpeechSensitivity,
        endOfSpeechSensitivity: vad.endOfSpeechSensitivity,
        prefixPaddingMs: vad.prefixPaddingMs,
        silenceDurationMs: vad.silenceDurationMs,
      },
      activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
    },
    contextWindowCompression: {
      slidingWindow: {},
    },
  };

  if (meta.supportsResumption) {
    setup.sessionResumption = resumptionHandle ? { handle: resumptionHandle } : {};
  }

  return { setup };
}

/**
 * Parses output audio sample rate from inlineData mimeType, defaulting to 24000 Hz.
 */
export function parsePcmSampleRate(mimeType, fallback = AUDIO_OUTPUT_SAMPLE_RATE) {
  if (typeof mimeType !== 'string') return fallback;
  const match = mimeType.match(/rate=(\d+)/i);
  if (!match) return fallback;
  const rate = Number(match[1]);
  return Number.isFinite(rate) && rate >= 8000 && rate <= 96000 ? rate : fallback;
}

/**
 * Classifies Gemini Live API WebSocket close code & reason into actionable UI guidance.
 */
export function classifyCloseEvent(code, rawReason = '', activeKey = '') {
  const reason = redactSecrets(rawReason || '', activeKey).trim();
  const lower = reason.toLowerCase();

  if (code === 1000) {
    return {
      kind: 'normal',
      shouldReopenKeyModal: false,
      canResume: true,
      message: '',
    };
  }

  if (code === 1008) {
    if (lower.includes('inactivity')) {
      return {
        kind: 'inactivity',
        shouldReopenKeyModal: false,
        canResume: true,
        message: '因長時間沒有語音或文字輸入，連線已自動結束。',
      };
    }
    if (
      lower.includes('api key') ||
      lower.includes('unauthenticated') ||
      lower.includes('invalid') ||
      lower.includes('permission') ||
      lower.includes('forbidden') ||
      lower.includes('unauthorized') ||
      lower.includes('not found') ||
      lower.includes('quota') ||
      lower.includes('billing') ||
      !reason
    ) {
      return {
        kind: 'auth',
        shouldReopenKeyModal: true,
        canResume: false,
        message: reason
          ? `API 金鑰驗證或權限失敗（1008）：${reason}`
          : 'API 金鑰無效、缺少權限或目前地區／模型不支援（代碼 1008），請檢查您的 Gemini API Key。',
      };
    }
    return {
      kind: 'policy',
      shouldReopenKeyModal: true,
      canResume: false,
      message: `連線被伺服器拒絕（1008）：${reason}`,
    };
  }

  if (code === 1007) {
    return {
      kind: 'invalid_payload',
      shouldReopenKeyModal: false,
      canResume: false,
      message: reason
        ? `連線參數不被目前模型支援（1007）：${reason}`
        : '連線設定參數格式無效（代碼 1007），請檢查設定頁的模型名稱。',
    };
  }

  if (code === 1011) {
    if (lower.includes('quota') || lower.includes('resource_exhausted') || lower.includes('rate')) {
      return {
        kind: 'quota',
        shouldReopenKeyModal: false,
        canResume: false,
        message: '已達目前方案的頻率或每日額度上限（1011），請稍後再試或改用 Gemini 4 Live。',
      };
    }
    return {
      kind: 'server_error',
      shouldReopenKeyModal: false,
      canResume: true,
      message: reason
        ? `伺服器暫時中斷連線（1011）：${reason}`
        : '伺服器暫時發生內部錯誤（代碼 1011），請稍後重新連線。',
    };
  }

  if (code === 1006) {
    return {
      kind: 'network',
      shouldReopenKeyModal: false,
      canResume: true,
      message: '網路連線意外中斷（代碼 1006），請檢查網路或API金鑰是否正確。',
    };
  }

  return {
    kind: 'unknown',
    shouldReopenKeyModal: false,
    canResume: true,
    message: reason ? `連線已中斷（${code}）：${reason}` : `連線已中斷（代碼 ${code}）。`,
  };
}

export class GeminiLiveClient {
  constructor({
    WebSocketImpl = globalThis.WebSocket,
    onSetupComplete,
    onInputTranscript,
    onOutputTranscript,
    onAudioChunk,
    onInterrupted,
    onGenerationComplete,
    onTurnComplete,
    onWaitingForInput,
    onVoiceActivity,
    onGoAway,
    onClose,
    onErrorNote,
  } = {}) {
    this.WebSocketImpl = WebSocketImpl;
    this.onSetupComplete = onSetupComplete || (() => {});
    this.onInputTranscript = onInputTranscript || (() => {});
    this.onOutputTranscript = onOutputTranscript || (() => {});
    this.onAudioChunk = onAudioChunk || (() => {});
    this.onInterrupted = onInterrupted || (() => {});
    this.onGenerationComplete = onGenerationComplete || (() => {});
    this.onTurnComplete = onTurnComplete || (() => {});
    this.onWaitingForInput = onWaitingForInput || (() => {});
    this.onVoiceActivity = onVoiceActivity || (() => {});
    this.onGoAway = onGoAway || (() => {});
    this.onClose = onClose || (() => {});
    this.onErrorNote = onErrorNote || (() => {});

    this.ws = null;
    this.apiKey = '';
    this.activeConfig = null;
    this.setupReady = false;
    this.intentionalClose = false;
    this.hadTransportError = false;

    this.resumptionHandle = '';
    this.resumptionUpdatedAt = 0;

    // Strict FIFO queue for async Blob decoding so out-of-order frames never occur.
    this.decodeChain = Promise.resolve();
    this.setupResolve = null;
    this.setupReject = null;
  }

  get isOpen() {
    return Boolean(this.ws && this.ws.readyState === 1 && this.setupReady);
  }

  get isConnectingOrOpen() {
    return Boolean(this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1));
  }

  clearResumptionHandle() {
    this.resumptionHandle = '';
    this.resumptionUpdatedAt = 0;
  }

  _getValidResumptionHandle(nextConfig) {
    if (!this.resumptionHandle) return '';
    if (Date.now() - this.resumptionUpdatedAt > RESUMPTION_MAX_AGE_MS) {
      this.clearResumptionHandle();
      return '';
    }
    if (
      this.activeConfig &&
      (this.activeConfig.model !== nextConfig.model ||
        this.activeConfig.voice !== nextConfig.voice ||
        this.activeConfig.vadPreset !== nextConfig.vadPreset ||
        this.activeConfig.includeTechMeaning !== nextConfig.includeTechMeaning)
    ) {
      this.clearResumptionHandle();
      return '';
    }
    return this.resumptionHandle;
  }

  connect({ apiKey, model, voice, vadPreset, includeTechMeaning, reuseSession = false }) {
    this.disconnect({ clearHandle: !reuseSession });

    this.apiKey = apiKey;
    const nextConfig = { model, voice, vadPreset, includeTechMeaning };
    const handleToUse = reuseSession ? this._getValidResumptionHandle(nextConfig) : '';
    this.activeConfig = nextConfig;
    this.setupReady = false;
    this.intentionalClose = false;
    this.hadTransportError = false;
    this.decodeChain = Promise.resolve();

    const url = `${WS_ENDPOINT_BASE}?key=${encodeURIComponent(apiKey)}`;

    return new Promise((resolve, reject) => {
      this.setupResolve = resolve;
      this.setupReject = reject;

      let ws;
      try {
        ws = new this.WebSocketImpl(url);
      } catch (err) {
        const safeErr = new Error(redactSecrets(err?.message || '建立 WebSocket 失敗', apiKey));
        this.setupResolve = null;
        this.setupReject = null;
        reject(safeErr);
        return;
      }

      this.ws = ws;
      try {
        ws.binaryType = 'arraybuffer';
      } catch {
        // Some custom WebSocket mocks may not define binaryType setter.
      }

      ws.onopen = () => {
        if (this.ws !== ws) return;
        const payload = buildSetupPayload({
          model,
          voice,
          vadPreset,
          includeTechMeaning,
          resumptionHandle: handleToUse,
        });
        try {
          ws.send(JSON.stringify(payload));
        } catch (err) {
          this.onErrorNote(redactSecrets(err?.message || '送出初始設定失敗', this.apiKey));
          ws.close(1000, 'setup_send_failed');
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        const rawData = event.data;
        // Enqueue every frame sequentially to preserve exact arrival order even for Blobs.
        this.decodeChain = this.decodeChain
          .then(() => this._decodeFrameToText(rawData))
          .then((text) => {
            if (this.ws !== ws || !text) return;
            this._handleServerText(text);
          })
          .catch((err) => {
            this.onErrorNote(redactSecrets(err?.message || '解析伺服器訊息失敗', this.apiKey));
          });
      };

      ws.onerror = () => {
        // Do NOT swallow the upcoming onclose code/reason; just record transport error flag.
        if (this.ws !== ws) return;
        this.hadTransportError = true;
      };

      ws.onclose = (event) => {
        if (this.ws !== ws) return;
        const wasSetupReady = this.setupReady;
        const wasIntentional = this.intentionalClose;
        const hadErr = this.hadTransportError;
        this.ws = null;
        this.setupReady = false;

        const code = typeof event?.code === 'number' ? event.code : 1006;
        const reason = typeof event?.reason === 'string' ? event.reason : '';
        const info = classifyCloseEvent(code, reason, this.apiKey);

        if (!info.canResume) {
          this.clearResumptionHandle();
        }

        if (!wasSetupReady && this.setupReject) {
          const rejectFn = this.setupReject;
          this.setupResolve = null;
          this.setupReject = null;
          if (!wasIntentional) {
            const err = new Error(
              info.message ||
                (hadErr
                  ? '無法連線至 Gemini Live API，請確認網路與 API 金鑰。'
                  : `連線尚未建立即關閉（代碼 ${code}）。`)
            );
            err.closeCode = code;
            err.closeInfo = info;
            rejectFn(err);
          } else {
            rejectFn(new Error('連線已取消。'));
          }
        }

        this.onClose({
          code,
          reason: redactSecrets(reason, this.apiKey),
          intentional: wasIntentional,
          wasSetupReady,
          hadTransportError: hadErr,
          info,
        });
      };
    });
  }

  async _decodeFrameToText(data) {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) {
      return new TextDecoder('utf-8').decode(new Uint8Array(data));
    }
    if (ArrayBuffer.isView(data)) {
      return new TextDecoder('utf-8').decode(
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      );
    }
    if (data && typeof data.text === 'function') {
      return data.text();
    }
    if (data && typeof data.arrayBuffer === 'function') {
      const ab = await data.arrayBuffer();
      return new TextDecoder('utf-8').decode(new Uint8Array(ab));
    }
    return '';
  }

  _handleServerText(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (msg.setupComplete !== undefined) {
      this.setupReady = true;
      if (this.setupResolve) {
        const resolveFn = this.setupResolve;
        this.setupResolve = null;
        this.setupReject = null;
        resolveFn();
      }
      this.onSetupComplete();
      return;
    }

    if (msg.sessionResumptionUpdate) {
      const upd = msg.sessionResumptionUpdate;
      if (upd.resumable && upd.newHandle) {
        this.resumptionHandle = upd.newHandle;
        this.resumptionUpdatedAt = Date.now();
      }
    }

    if (msg.goAway) {
      this.onGoAway({
        timeLeft: msg.goAway.timeLeft || '',
        hasResumptionHandle: Boolean(this.resumptionHandle),
      });
    }

    if (msg.voiceActivity && msg.voiceActivity.type) {
      this.onVoiceActivity(msg.voiceActivity.type);
    }

    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      this.onInterrupted();
    }

    if (sc.interimInputTranscription && typeof sc.interimInputTranscription.text === 'string') {
      this.onInputTranscript(sc.interimInputTranscription.text, { interim: true });
    }

    if (sc.inputTranscription && typeof sc.inputTranscription.text === 'string') {
      this.onInputTranscript(sc.inputTranscription.text, { interim: false });
    }

    if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData && part.inlineData.data) {
          const rate = parsePcmSampleRate(part.inlineData.mimeType, AUDIO_OUTPUT_SAMPLE_RATE);
          this.onAudioChunk(part.inlineData.data, rate);
        } else if (typeof part.text === 'string' && part.text && !part.thought) {
          this.onOutputTranscript(part.text, { fromPartText: true });
        }
      }
    }

    if (sc.outputTranscription && typeof sc.outputTranscription.text === 'string') {
      this.onOutputTranscript(sc.outputTranscription.text, { fromPartText: false });
    }

    if (sc.waitingForInput) {
      this.onWaitingForInput();
    }

    if (sc.generationComplete) {
      this.onGenerationComplete();
    }

    if (sc.turnComplete) {
      this.onTurnComplete({
        interactionStatus: sc.interactionStatus || 'IDLE',
      });
    }
  }

  sendAudioChunk(base64Pcm) {
    if (!this.isOpen || !base64Pcm) return false;
    try {
      this.ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              data: base64Pcm,
              mimeType: `audio/pcm;rate=${AUDIO_INPUT_SAMPLE_RATE}`,
            },
          },
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  sendAudioStreamEnd() {
    if (!this.isOpen) return false;
    try {
      this.ws.send(
        JSON.stringify({
          realtimeInput: {
            audioStreamEnd: true,
          },
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  sendText(text) {
    if (!this.isOpen) return false;
    const cleaned = String(text || '').trim();
    if (!cleaned) return false;
    try {
      this.ws.send(
        JSON.stringify({
          realtimeInput: {
            text: cleaned,
          },
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  updateSystemInstruction({ includeTechMeaning }) {
    if (!this.isOpen || !this.activeConfig) return false;
    const meta = getModelMeta(this.activeConfig.model);
    if (!meta.supportsContextUpdate) return false;
    this.activeConfig.includeTechMeaning = Boolean(includeTechMeaning);
    try {
      this.ws.send(
        JSON.stringify({
          contextUpdate: {
            systemInstruction: {
              parts: [{ text: buildSystemInstruction({ includeTechMeaning }) }],
            },
          },
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  disconnect({ clearHandle = false } = {}) {
    if (clearHandle) {
      this.clearResumptionHandle();
    }
    this.intentionalClose = true;
    this.setupReady = false;
    if (this.setupReject) {
      const rejectFn = this.setupReject;
      this.setupResolve = null;
      this.setupReject = null;
      rejectFn(new Error('連線已關閉。'));
    }
    if (this.ws) {
      const socket = this.ws;
      try {
        if (socket.readyState === 0 || socket.readyState === 1) {
          socket.close(1000, 'client_closed');
        }
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
  }
}
