import {
  DEFAULT_SETTINGS,
  FOLLOWUP_COMMANDS,
  MODELS,
  PAUSE_AUTO_CLOSE_MS,
  TEXT_IDLE_CLOSE_MS,
  VAD_PRESETS,
  VOICES,
  getModelMeta,
} from './config.js';
import {
  clearApiKey,
  getApiKeyState,
  loadStoredApiKey,
  redactSecrets,
  saveApiKey,
} from './api-key.js';
import { AudioEngine } from './audio-engine.js';
import { GeminiLiveClient } from './gemini-live.js';
import { HistoryStore } from './history.js';
import {
  buildSpellingPrompt,
  detectSpellingSequence,
  formatShortTime,
  getTranslationScaleClass,
  isIosSafariNotStandalone,
  sanitizeOutputText,
} from './ui-helpers.js';

const SETTINGS_STORAGE_KEY = 'live_en_zh_settings_v1';
const INSTALL_DISMISSED_KEY = 'live_en_zh_ios_install_dismissed_v1';

const STATUS_LABELS = {
  idle: '待機中',
  connecting: '連線中',
  listening: '聆聽中',
  speaking: '唸出中',
  paused: '已暫停',
  offline: '離線',
};

const els = {
  statusBadge: document.getElementById('status-badge'),
  statusText: document.getElementById('status-text'),
  historyBtn: document.getElementById('history-btn'),
  historyBadge: document.getElementById('history-badge'),
  settingsBtn: document.getElementById('settings-btn'),

  keyBanner: document.getElementById('key-banner'),
  bannerSetKeyBtn: document.getElementById('banner-set-key-btn'),
  iosInstallBanner: document.getElementById('ios-install-banner'),
  dismissInstallBtn: document.getElementById('dismiss-install-btn'),

  alertBar: document.getElementById('alert-bar'),
  alertText: document.getElementById('alert-text'),
  alertCloseBtn: document.getElementById('alert-close-btn'),

  modeSpeakBtn: document.getElementById('mode-speak-btn'),
  modeSilentBtn: document.getElementById('mode-silent-btn'),
  modelPill: document.getElementById('model-pill'),

  sourceText: document.getElementById('source-text'),
  translationText: document.getElementById('translation-text'),
  translationHint: document.getElementById('translation-hint'),
  replayBtn: document.getElementById('replay-btn'),
  copyBtn: document.getElementById('copy-btn'),
  copyBtnLabel: document.getElementById('copy-btn-label'),
  favBtn: document.getElementById('fav-btn'),
  favBtnLabel: document.getElementById('fav-btn-label'),
  followupBtns: Array.from(document.querySelectorAll('[data-followup]')),

  prevPreviewBtn: document.getElementById('prev-preview-btn'),
  prevPreviewText: document.getElementById('prev-preview-text'),

  textQueryForm: document.getElementById('text-query-form'),
  textQueryInput: document.getElementById('text-query-input'),
  textQuerySend: document.getElementById('text-query-send'),
  pauseBtn: document.getElementById('pause-btn'),
  pauseBtnLabel: document.getElementById('pause-btn-label'),
  micStage: document.getElementById('mic-stage'),
  micBtn: document.getElementById('mic-btn'),
  micIconIdle: document.getElementById('mic-icon-idle'),
  micIconStop: document.getElementById('mic-icon-stop'),
  typeToggleBtn: document.getElementById('type-toggle-btn'),

  keyModalBackdrop: document.getElementById('key-modal-backdrop'),
  keyModalClose: document.getElementById('key-modal-close'),
  keyModalReason: document.getElementById('key-modal-reason'),
  keyModalForm: document.getElementById('key-modal-form'),
  modalKeyInput: document.getElementById('modal-key-input'),
  modalKeyToggle: document.getElementById('modal-key-toggle'),
  modalKeyError: document.getElementById('modal-key-error'),
  modalKeyRemember: document.getElementById('modal-key-remember'),
  modalKeyCancel: document.getElementById('modal-key-cancel'),

  historySheetBackdrop: document.getElementById('history-sheet-backdrop'),
  historyCloseBtn: document.getElementById('history-close-btn'),
  historyExportBtn: document.getElementById('history-export-btn'),
  historyClearBtn: document.getElementById('history-clear-btn'),
  historySearchInput: document.getElementById('history-search-input'),
  filterAllBtn: document.getElementById('filter-all-btn'),
  filterFavBtn: document.getElementById('filter-fav-btn'),
  historyList: document.getElementById('history-list'),
  historyEmpty: document.getElementById('history-empty'),

  settingsSheetBackdrop: document.getElementById('settings-sheet-backdrop'),
  settingsCloseBtn: document.getElementById('settings-close-btn'),
  settingsKeyStatus: document.getElementById('settings-key-status'),
  settingsKeyForm: document.getElementById('settings-key-form'),
  settingsKeyInput: document.getElementById('settings-key-input'),
  settingsKeyToggle: document.getElementById('settings-key-toggle'),
  settingsKeyError: document.getElementById('settings-key-error'),
  settingsKeyRemember: document.getElementById('settings-key-remember'),
  settingsKeyClear: document.getElementById('settings-key-clear'),
  settingModel: document.getElementById('setting-model'),
  settingModelNote: document.getElementById('setting-model-note'),
  customModelWrap: document.getElementById('custom-model-wrap'),
  settingCustomModel: document.getElementById('setting-custom-model'),
  settingVoice: document.getElementById('setting-voice'),
  vadBtns: Array.from(document.querySelectorAll('[data-vad]')),
  settingVadNote: document.getElementById('setting-vad-note'),
  settingTechMeaning: document.getElementById('setting-tech-meaning'),
  settingWakeLock: document.getElementById('setting-wake-lock'),
  wakelockSub: document.getElementById('wakelock-sub'),
  themeBtns: Array.from(document.querySelectorAll('[data-theme-opt]')),
  forceUpdateBtn: document.getElementById('force-update-btn'),

  toast: document.getElementById('toast'),
};

const historyStore = new HistoryStore();
let settings = loadSettings();

const state = {
  sessionMode: 'none', // 'none' | 'voice' | 'text'
  micPaused: false,
  isConnecting: false,
  isPlaying: false,
  online: navigator.onLine !== false,
  pendingAction: null,

  // Streaming turn buffers
  turnFinalInput: '',
  turnInterimInput: '',
  turnOutput: '',
  turnOutputHasNativeTranscript: false,
  turnMode: 'voice',
  turnIsFollowup: false,
  turnAudioStarted: false,
  turnNudged: false,
  goAwayPending: false,

  // Displayed items
  currentItem: null,
  previousItem: null,
  canUseRecordedReplay: false,

  // History sheet filter
  historyFilterFav: false,
  historySearch: '',

  // Timers & wake lock
  pauseTimerId: null,
  textIdleTimerId: null,
  nudgeTimerId: null,
  toastTimerId: null,
  wakeLockSentinel: null,
};

const MEANINGFUL_SPEECH_RE = /[A-Za-z]|解釋|舉例|怎麼拼|再說一次/;

function clearNudgeTimer() {
  if (state.nudgeTimerId) {
    clearTimeout(state.nudgeTimerId);
    state.nudgeTimerId = null;
  }
}

function triggerTurnNudgeIfSilent() {
  clearNudgeTimer();
  if (state.sessionMode !== 'voice' || state.micPaused || !liveClient.isOpen) return;
  if (state.turnNudged || state.turnAudioStarted || state.turnOutput) return;

  const captured = (state.turnFinalInput || state.turnInterimInput || '').trim();
  if (!captured || !MEANINGFUL_SPEECH_RE.test(captured)) return;

  // proactiveAudio occasionally stays silent on isolated single English words or spelled letters.
  // Nudging with realtimeInput.text forces an immediate spoken Traditional Chinese translation.
  state.turnNudged = true;
  const spelling = detectSpellingSequence(captured);
  liveClient.sendText(spelling.isSpelling ? buildSpellingPrompt(spelling) : captured);
}

function scheduleTurnNudge(delayMs = 1400) {
  clearNudgeTimer();
  if (state.sessionMode !== 'voice' || state.micPaused || state.turnNudged) return;
  if (state.turnAudioStarted || state.turnOutput) return;
  const captured = (state.turnFinalInput || state.turnInterimInput || '').trim();
  if (!captured || !MEANINGFUL_SPEECH_RE.test(captured)) return;

  // Give extra breathing room when the user is spelling letter-by-letter.
  const spelling = detectSpellingSequence(captured);
  const waitMs = spelling.isSpelling ? Math.max(delayMs, 1900) : delayMs;

  state.nudgeTimerId = setTimeout(() => {
    state.nudgeTimerId = null;
    triggerTurnNudgeIfSilent();
  }, waitMs);
}

const audioEngine = new AudioEngine({
  onPcmChunk: (base64Pcm) => {
    if (state.sessionMode === 'voice' && !state.micPaused && liveClient.isOpen) {
      liveClient.sendAudioChunk(base64Pcm);
    }
  },
  onLevel: (level) => {
    const quantized = state.sessionMode === 'voice' && !state.micPaused
      ? Math.min(5, Math.round(level * 5))
      : 0;
    els.micStage.dataset.level = String(quantized);
  },
  onPlaybackStateChange: (playing) => {
    state.isPlaying = playing;
    renderStatus();
  },
});

const liveClient = new GeminiLiveClient({
  onSetupComplete: () => {
    state.isConnecting = false;
    renderStatus();
  },
  onVoiceActivity: (type) => {
    if (type === 'ACTIVITY_END') {
      scheduleTurnNudge(1200);
    } else if (type === 'ACTIVITY_START') {
      clearNudgeTimer();
    }
  },
  onInputTranscript: (text, { interim }) => {
    if (!text) return;
    // If previous turn produced output that hasn't emitted turnComplete yet, finalize it cleanly first.
    if (state.turnOutput) {
      finalizeCurrentTurn();
    }
    if (interim) {
      state.turnInterimInput = text;
    } else {
      state.turnFinalInput = appendTranscriptChunk(state.turnFinalInput, text);
      state.turnInterimInput = '';
    }
    const combined = (state.turnFinalInput || state.turnInterimInput).trim();
    if (combined) {
      const spelling = detectSpellingSequence(combined);
      renderLiveSource(spelling.isSpelling ? `拼字偵測：${spelling.formatted}` : combined);
      scheduleTurnNudge(1400);
    }
  },
  onOutputTranscript: (text, { fromPartText }) => {
    if (!text) return;
    clearNudgeTimer();
    if (!fromPartText) {
      if (!state.turnOutputHasNativeTranscript) {
        state.turnOutput = '';
        state.turnOutputHasNativeTranscript = true;
      }
      state.turnOutput = appendTranscriptChunk(state.turnOutput, text);
    } else if (!state.turnOutputHasNativeTranscript) {
      state.turnOutput = appendTranscriptChunk(state.turnOutput, text);
    }

    const cleaned = sanitizeOutputText(state.turnOutput);
    if (cleaned) {
      renderLiveOutput(cleaned);
    }
  },
  onAudioChunk: (base64Pcm, sampleRate) => {
    clearNudgeTimer();
    if (!state.turnAudioStarted) {
      state.turnAudioStarted = true;
      audioEngine.beginNewTurnAudio();
    }
    audioEngine.enqueueServerAudioBase64(base64Pcm, sampleRate);
  },
  onInterrupted: () => {
    clearNudgeTimer();
    audioEngine.stopPlayback();
    if (state.turnOutput) {
      finalizeCurrentTurn();
    } else {
      state.turnAudioStarted = false;
    }
    renderStatus();
  },
  onWaitingForInput: () => {
    triggerTurnNudgeIfSilent();
  },
  onGenerationComplete: () => {
    audioEngine.commitTurnAudio();
  },
  onTurnComplete: () => {
    clearNudgeTimer();
    // If proactiveAudio completed the turn silently despite hearing English words, nudge once to translate & speak.
    if (
      !state.turnOutput &&
      !state.turnAudioStarted &&
      !state.turnNudged &&
      state.sessionMode === 'voice' &&
      !state.micPaused
    ) {
      const captured = (state.turnFinalInput || state.turnInterimInput || '').trim();
      if (captured && MEANINGFUL_SPEECH_RE.test(captured)) {
        triggerTurnNudgeIfSilent();
        return;
      }
    }

    finalizeCurrentTurn();
    if (state.goAwayPending) {
      state.goAwayPending = false;
      reconnectAfterGoAway();
    }
  },
  onGoAway: ({ timeLeft }) => {
    state.goAwayPending = true;
    showToast(timeLeft ? `連線即將續接（剩餘 ${timeLeft}）` : '正在自動續接連線…');
    if (!state.turnAudioStarted && !state.turnOutput) {
      state.goAwayPending = false;
      reconnectAfterGoAway();
    }
  },
  onClose: ({ intentional, info, wasSetupReady }) => {
    clearTimers();
    const prevMode = state.sessionMode;
    state.isConnecting = false;
    state.sessionMode = 'none';
    state.micPaused = false;
    audioEngine.stopMicrophone();
    releaseWakeLock();

    if (!intentional && wasSetupReady && info.message) {
      showAlert(info.message);
      if (info.shouldReopenKeyModal) {
        openKeyModal(info.message);
      }
    } else if (!intentional && prevMode !== 'none' && info.message) {
      showAlert(info.message);
      if (info.shouldReopenKeyModal) {
        openKeyModal(info.message);
      }
    }

    renderAll();
  },
  onErrorNote: (msg) => {
    if (msg) showAlert(msg);
  },
});

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function persistSettings() {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage failures.
  }
}

function getEffectiveModelId() {
  if (settings.model === 'custom') {
    const custom = String(settings.customModel || '').trim().replace(/^models\//, '');
    return custom || DEFAULT_SETTINGS.model;
  }
  return settings.model || DEFAULT_SETTINGS.model;
}

function appendTranscriptChunk(existing, chunk) {
  if (!existing) return chunk;
  if (!chunk) return existing;
  // Avoid inserting extra spaces between CJK characters while keeping English word spacing.
  const prevChar = existing[existing.length - 1];
  const nextChar = chunk[0];
  const needsSpace = /[A-Za-z0-9.,?!]$/.test(prevChar) && /^[A-Za-z0-9]/.test(nextChar);
  return needsSpace ? `${existing} ${chunk}` : `${existing}${chunk}`;
}

function resetTurnBuffers({ mode = 'voice', isFollowup = false, presetInput = '' } = {}) {
  clearNudgeTimer();
  state.turnFinalInput = presetInput;
  state.turnInterimInput = '';
  state.turnOutput = '';
  state.turnOutputHasNativeTranscript = false;
  state.turnMode = mode;
  state.turnIsFollowup = isFollowup;
  state.turnAudioStarted = false;
  state.turnNudged = false;
}

function finalizeCurrentTurn() {
  clearNudgeTimer();
  const hadPcmAudio = state.turnAudioStarted;
  audioEngine.commitTurnAudio();
  const output = sanitizeOutputText(state.turnOutput);
  const rawInput = (state.turnFinalInput || state.turnInterimInput || '').trim();
  const detectedSpelling = detectSpellingSequence(rawInput);
  const input = detectedSpelling.isSpelling ? `拼字：${detectedSpelling.formatted}` : rawInput;

  if (output) {
    if (state.currentItem) {
      state.previousItem = state.currentItem;
    }
    const saved = historyStore.add({
      input,
      output,
      mode: state.turnMode,
      isFollowup: state.turnIsFollowup,
    });
    state.currentItem = saved || {
      id: '',
      input,
      output,
      favorite: false,
    };
    state.canUseRecordedReplay = hadPcmAudio;

    // Safety net: if Gemini returned text translation without PCM audio while Speak mode is on,
    // speak it automatically via zh-TW SpeechSynthesis so continuous voice feedback never goes silent.
    if (settings.speakOutput && !hadPcmAudio) {
      audioEngine.speakWithBrowserTts(output);
    }

    renderAll();
  }

  resetTurnBuffers({ mode: state.sessionMode === 'text' ? 'text' : 'voice' });

  if (state.sessionMode === 'text') {
    scheduleTextIdleClose();
  }
}

function clearTimers() {
  clearNudgeTimer();
  if (state.pauseTimerId) {
    clearTimeout(state.pauseTimerId);
    state.pauseTimerId = null;
  }
  if (state.textIdleTimerId) {
    clearTimeout(state.textIdleTimerId);
    state.textIdleTimerId = null;
  }
}

function schedulePauseAutoClose() {
  clearTimers();
  state.pauseTimerId = setTimeout(() => {
    if (state.sessionMode === 'voice' && state.micPaused) {
      stopSession('暫停收音已逾 1 分鐘，已自動結束連線節省額度。');
    }
  }, PAUSE_AUTO_CLOSE_MS);
}

function scheduleTextIdleClose() {
  if (state.textIdleTimerId) {
    clearTimeout(state.textIdleTimerId);
  }
  state.textIdleTimerId = setTimeout(() => {
    if (state.sessionMode === 'text') {
      stopSession();
    }
  }, TEXT_IDLE_CLOSE_MS);
}

async function acquireWakeLockIfNeeded() {
  if (!settings.keepScreenAwake || state.sessionMode !== 'voice') return;
  if (!('wakeLock' in navigator) || typeof navigator.wakeLock.request !== 'function') return;
  try {
    state.wakeLockSentinel = await navigator.wakeLock.request('screen');
    state.wakeLockSentinel.addEventListener('release', () => {
      state.wakeLockSentinel = null;
    });
  } catch {
    // Best-effort only; some iOS/battery modes reject Wake Lock.
  }
}

async function releaseWakeLock() {
  if (state.wakeLockSentinel) {
    try {
      await state.wakeLockSentinel.release();
    } catch {
      // Ignore release errors.
    }
    state.wakeLockSentinel = null;
  }
}

function stopSession(noticeText = '') {
  clearTimers();
  state.isConnecting = false;
  state.sessionMode = 'none';
  state.micPaused = false;
  state.goAwayPending = false;
  audioEngine.stopMicrophone();
  audioEngine.stopPlayback();
  liveClient.disconnect({ clearHandle: false });
  releaseWakeLock();
  renderAll();
  if (noticeText) {
    showToast(noticeText);
  }
}

async function reconnectAfterGoAway() {
  if (state.sessionMode === 'none') return;
  const keyState = getApiKeyState();
  if (!keyState.hasKey) {
    stopSession();
    return;
  }
  const mode = state.sessionMode;
  state.isConnecting = true;
  renderStatus();
  try {
    await liveClient.connect({
      apiKey: keyState.key,
      model: getEffectiveModelId(),
      voice: settings.voice,
      vadPreset: settings.vadPreset,
      includeTechMeaning: settings.includeTechMeaning,
      reuseSession: true,
    });
    state.sessionMode = mode;
    state.isConnecting = false;
    renderAll();
  } catch (err) {
    stopSession();
    handleConnectionError(err);
  }
}

async function startVoiceSession() {
  hideAlert();
  if (!navigator.onLine) {
    showAlert('目前處於離線狀態，無法進行即時翻譯；您仍可點右上角瀏覽歷史紀錄。');
    renderStatus();
    return;
  }

  const keyState = getApiKeyState();
  if (!keyState.hasKey) {
    state.pendingAction = { type: 'voice' };
    openKeyModal('開始語音翻譯前，請先填入您的 Gemini API Key。');
    return;
  }

  // Step 1: Synchronously create & resume AudioContext inside tap gesture (iOS Safari requirement).
  try {
    audioEngine.ensureAudioContextSync();
    audioEngine.setSpeakEnabled(settings.speakOutput);
  } catch (err) {
    showAlert(err.message || '無法初始化音訊播放。');
    return;
  }

  state.isConnecting = true;
  state.sessionMode = 'voice';
  state.micPaused = false;
  resetTurnBuffers({ mode: 'voice' });
  renderAll();

  // Step 2: Acquire microphone permission BEFORE establishing WebSocket.
  try {
    await audioEngine.startMicrophone();
  } catch (err) {
    state.isConnecting = false;
    state.sessionMode = 'none';
    renderAll();
    const isDenied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
    showAlert(
      isDenied
        ? '麥克風權限被拒絕，請至 iPhone「設定 → Safari → 麥克風」允許此網站使用。'
        : `無法啟動麥克風：${err?.message || '未知錯誤'}`
    );
    return;
  }

  // Step 3: Connect WebSocket directly to Gemini Live API.
  try {
    await liveClient.connect({
      apiKey: keyState.key,
      model: getEffectiveModelId(),
      voice: settings.voice,
      vadPreset: settings.vadPreset,
      includeTechMeaning: settings.includeTechMeaning,
      reuseSession: true,
    });
    state.isConnecting = false;
    acquireWakeLockIfNeeded();
    renderAll();
  } catch (err) {
    audioEngine.stopMicrophone();
    state.isConnecting = false;
    state.sessionMode = 'none';
    renderAll();
    handleConnectionError(err);
  }
}

function togglePauseMic() {
  if (state.sessionMode !== 'voice' || state.isConnecting) return;

  if (!state.micPaused) {
    state.micPaused = true;
    audioEngine.setMicPaused(true);
    liveClient.sendAudioStreamEnd();
    schedulePauseAutoClose();
  } else {
    clearTimers();
    state.micPaused = false;
    audioEngine.ensureAudioContextSync();
    audioEngine.setMicPaused(false);
  }
  renderAll();
}

async function sendTextQuery(rawText, { isFollowup = false, displayLabel = '' } = {}) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return;

  hideAlert();
  if (!navigator.onLine) {
    showAlert('目前離線中，無法送出查詢；您仍可瀏覽本機歷史紀錄。');
    renderStatus();
    return;
  }

  const keyState = getApiKeyState();
  if (!keyState.hasKey) {
    state.pendingAction = { type: 'text', text: trimmed, isFollowup, displayLabel };
    openKeyModal('送出查詢前，請先填入您的 Gemini API Key。');
    return;
  }

  // Synchronously unlock AudioContext within user submit/tap gesture.
  try {
    audioEngine.ensureAudioContextSync();
    audioEngine.setSpeakEnabled(settings.speakOutput);
    audioEngine.stopPlayback();
  } catch (err) {
    showAlert(err.message || '無法初始化音訊播放。');
    return;
  }

  const typedSpelling = !isFollowup ? detectSpellingSequence(trimmed) : { isSpelling: false };
  const outboundText = typedSpelling.isSpelling ? buildSpellingPrompt(typedSpelling) : trimmed;
  const displaySource =
    displayLabel || (typedSpelling.isSpelling ? `拼字：${typedSpelling.formatted}` : trimmed);
  resetTurnBuffers({
    mode: state.sessionMode === 'voice' ? 'voice' : 'text',
    isFollowup,
    presetInput: displaySource,
  });
  renderLiveSource(displaySource);
  els.translationText.textContent = '翻譯中…';
  els.translationText.className = 'translation-text scale-md';
  els.translationHint.hidden = true;

  try {
    if (!liveClient.isOpen) {
      state.isConnecting = true;
      state.sessionMode = 'text';
      renderStatus();
      await liveClient.connect({
        apiKey: keyState.key,
        model: getEffectiveModelId(),
        voice: settings.voice,
        vadPreset: settings.vadPreset,
        includeTechMeaning: settings.includeTechMeaning,
        reuseSession: true,
      });
      state.isConnecting = false;
    }

    const ok = liveClient.sendText(outboundText);
    if (!ok) {
      throw new Error('送出文字失敗，請重試。');
    }
    if (state.sessionMode === 'text') {
      scheduleTextIdleClose();
    }
    renderAll();
  } catch (err) {
    state.isConnecting = false;
    if (state.sessionMode === 'text') {
      state.sessionMode = 'none';
    }
    renderAll();
    handleConnectionError(err);
  }
}

function handleFollowupClick(cmdId) {
  const cmd = FOLLOWUP_COMMANDS.find((c) => c.id === cmdId);
  if (!cmd || !state.currentItem) return;

  if (cmdId === 'repeat' && !navigator.onLine) {
    audioEngine.replayLatestOrSpeakText(state.currentItem.output, {
      useRecordedBuffer: state.canUseRecordedReplay,
    });
    return;
  }

  const contextSeed = state.currentItem.input || state.currentItem.output;
  // Always anchor follow-up with the currently displayed item if not in an active continuous voice session.
  const prompt = liveClient.isOpen && state.canUseRecordedReplay
    ? cmd.prompt
    : `針對「${contextSeed}」（先前翻譯：${state.currentItem.output}），${cmd.prompt}`;

  sendTextQuery(prompt, {
    isFollowup: true,
    displayLabel: `${cmd.label}：${contextSeed}`,
  });
}

function handleConnectionError(err) {
  const activeKey = getApiKeyState().key;
  const safeMsg = redactSecrets(err?.message || '連線失敗，請稍後再試。', activeKey);
  showAlert(safeMsg);
  if (err?.closeInfo?.shouldReopenKeyModal) {
    openKeyModal(safeMsg);
  }
}

function setSpeakOutputMode(speak) {
  settings.speakOutput = Boolean(speak);
  persistSettings();
  audioEngine.setSpeakEnabled(settings.speakOutput);
  renderModeButtons();
  showToast(settings.speakOutput ? '已切換：同步唸出' : '已切換：只看大字（連線保持不中斷）');
}

/* ==================== UI Rendering ==================== */

function renderAll() {
  renderStatus();
  renderKeyState();
  renderModeButtons();
  renderMainCard();
  renderPrevPreview();
  renderDockControls();
  renderHistoryBadge();
  renderModelPill();
}

function renderStatus() {
  let statusKey = 'idle';
  if (!state.online) {
    statusKey = 'offline';
  } else if (state.isConnecting) {
    statusKey = 'connecting';
  } else if (state.isPlaying) {
    statusKey = 'speaking';
  } else if (state.sessionMode === 'voice' && state.micPaused) {
    statusKey = 'paused';
  } else if (state.sessionMode === 'voice') {
    statusKey = 'listening';
  }

  els.statusBadge.className = `status-badge status-${statusKey}`;
  els.statusText.textContent = STATUS_LABELS[statusKey];
}

function renderKeyState() {
  const { hasKey, masked, remembered } = getApiKeyState();
  els.keyBanner.hidden = hasKey;

  if (hasKey) {
    els.settingsKeyStatus.textContent = remembered ? `${masked}・已記住` : `${masked}・僅本次`;
    els.settingsKeyStatus.classList.add('is-set');
    els.settingsKeyClear.disabled = false;
  } else {
    els.settingsKeyStatus.textContent = '未設定';
    els.settingsKeyStatus.classList.remove('is-set');
    els.settingsKeyClear.disabled = true;
  }
}

function renderModeButtons() {
  els.modeSpeakBtn.classList.toggle('is-active', settings.speakOutput);
  els.modeSpeakBtn.setAttribute('aria-pressed', String(settings.speakOutput));
  els.modeSilentBtn.classList.toggle('is-active', !settings.speakOutput);
  els.modeSilentBtn.setAttribute('aria-pressed', String(!settings.speakOutput));
}

function renderModelPill() {
  els.modelPill.textContent = getEffectiveModelId();
}

function renderLiveSource(text) {
  els.sourceText.textContent = text;
  els.sourceText.classList.remove('is-placeholder');
}

function renderLiveOutput(text) {
  els.translationText.textContent = text;
  els.translationText.className = `translation-text ${getTranslationScaleClass(text)}`;
  els.translationHint.hidden = true;
}

function renderMainCard() {
  const item = state.currentItem;
  if (!item) {
    els.sourceText.textContent =
      state.sessionMode === 'voice'
        ? '聆聽中，請說英文或逐字拼寫單字…'
        : '點下方麥克風說英文，或逐字拼寫單字';
    els.sourceText.classList.add('is-placeholder');
    els.translationText.textContent = state.sessionMode === 'voice' ? '等待語音輸入…' : '準備就緒';
    els.translationText.className = 'translation-text scale-empty';
    els.translationHint.hidden = false;

    els.replayBtn.disabled = true;
    els.copyBtn.disabled = true;
    els.favBtn.disabled = true;
    els.favBtn.classList.remove('is-favorited');
    els.favBtn.setAttribute('aria-pressed', 'false');
    els.favBtnLabel.textContent = '收藏';
    for (const btn of els.followupBtns) {
      btn.disabled = true;
    }
    return;
  }

  els.sourceText.textContent = item.input || '（語音輸入）';
  els.sourceText.classList.remove('is-placeholder');
  els.translationText.textContent = item.output;
  els.translationText.className = `translation-text ${getTranslationScaleClass(item.output)}`;
  els.translationHint.hidden = true;

  els.replayBtn.disabled = false;
  els.copyBtn.disabled = false;
  els.favBtn.disabled = !item.id;
  const isFav = Boolean(item.favorite);
  els.favBtn.classList.toggle('is-favorited', isFav);
  els.favBtn.setAttribute('aria-pressed', String(isFav));
  els.favBtnLabel.textContent = isFav ? '已收藏' : '收藏';
  for (const btn of els.followupBtns) {
    btn.disabled = false;
  }
}

function renderPrevPreview() {
  if (!state.previousItem) {
    els.prevPreviewBtn.hidden = true;
    return;
  }
  const en = state.previousItem.input ? `${state.previousItem.input} → ` : '';
  els.prevPreviewText.textContent = `${en}${state.previousItem.output}`;
  els.prevPreviewBtn.hidden = false;
}

function renderDockControls() {
  const isVoice = state.sessionMode === 'voice';
  els.micBtn.classList.toggle('is-live', isVoice);
  els.micBtn.setAttribute('aria-pressed', String(isVoice));
  els.micBtn.setAttribute('aria-label', isVoice ? '停止語音翻譯' : '開始語音翻譯');
  els.micIconIdle.hidden = isVoice;
  els.micIconStop.hidden = !isVoice;
  els.micStage.classList.toggle('is-live', isVoice && !state.micPaused);
  if (!isVoice || state.micPaused) {
    els.micStage.dataset.level = '0';
  }

  els.pauseBtn.disabled = !isVoice || state.isConnecting;
  els.pauseBtn.classList.toggle('is-active', isVoice && state.micPaused);
  els.pauseBtn.setAttribute('aria-pressed', String(isVoice && state.micPaused));
  els.pauseBtnLabel.textContent = state.micPaused ? '繼續收音' : '暫停收音';
}

function renderHistoryBadge() {
  const total = historyStore.count;
  els.historyBadge.textContent = String(total);
  els.historyBadge.hidden = total === 0;
}

function renderHistoryList() {
  const items = historyStore.list({
    query: state.historySearch,
    favoritesOnly: state.historyFilterFav,
  });

  els.historyList.textContent = '';
  els.historyEmpty.hidden = items.length > 0;
  els.historyExportBtn.disabled = historyStore.count === 0;
  els.historyClearBtn.disabled = historyStore.count === 0;

  const frag = document.createDocumentFragment();
  for (const item of items) {
    const card = document.createElement('div');
    card.className = 'history-item';

    const head = document.createElement('div');
    head.className = 'history-item-head';
    const timeEl = document.createElement('span');
    timeEl.textContent = formatShortTime(item.timestamp);
    const modeEl = document.createElement('span');
    modeEl.textContent = item.isFollowup ? '追問' : item.mode === 'text' ? '打字' : '語音';
    head.append(timeEl, modeEl);

    const bodyBtn = document.createElement('button');
    bodyBtn.type = 'button';
    bodyBtn.className = 'history-item-body';
    bodyBtn.addEventListener('click', () => {
      if (state.currentItem && state.currentItem.id !== item.id) {
        state.previousItem = state.currentItem;
      }
      state.currentItem = item;
      state.canUseRecordedReplay = false;
      closeHistorySheet();
      renderAll();
    });

    if (item.input) {
      const enEl = document.createElement('span');
      enEl.className = 'history-en';
      enEl.textContent = item.input;
      bodyBtn.appendChild(enEl);
    }
    const zhEl = document.createElement('span');
    zhEl.className = 'history-zh';
    zhEl.textContent = item.output;
    bodyBtn.appendChild(zhEl);

    const actions = document.createElement('div');
    actions.className = 'history-item-actions';

    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'hist-action-btn';
    speakBtn.textContent = '朗讀';
    speakBtn.addEventListener('click', () => {
      audioEngine.speakWithBrowserTts(item.output);
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'hist-action-btn';
    copyBtn.textContent = '複製';
    copyBtn.addEventListener('click', () => {
      copyTextToClipboard(item.output);
    });

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = `hist-action-btn${item.favorite ? ' is-fav' : ''}`;
    favBtn.textContent = item.favorite ? '已收藏' : '收藏';
    favBtn.addEventListener('click', () => {
      const updated = historyStore.toggleFavorite(item.id);
      if (updated && state.currentItem && state.currentItem.id === updated.id) {
        state.currentItem = updated;
      }
      renderHistoryList();
      renderMainCard();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'hist-action-btn is-delete';
    delBtn.textContent = '刪除';
    delBtn.addEventListener('click', () => {
      historyStore.deleteById(item.id);
      if (state.currentItem && state.currentItem.id === item.id) {
        state.currentItem = historyStore.getAll()[0] || null;
        state.canUseRecordedReplay = false;
      }
      if (state.previousItem && state.previousItem.id === item.id) {
        state.previousItem = null;
      }
      renderHistoryList();
      renderAll();
    });

    actions.append(speakBtn, copyBtn, favBtn, delBtn);
    card.append(head, bodyBtn, actions);
    frag.appendChild(card);
  }
  els.historyList.appendChild(frag);
}

/* ==================== Modals & Sheets ==================== */

function resetPasswordInput(inputEl, toggleBtn) {
  inputEl.type = 'password';
  toggleBtn.textContent = '顯示';
  toggleBtn.setAttribute('aria-pressed', 'false');
}

function togglePasswordVisibility(inputEl, toggleBtn) {
  const show = inputEl.type === 'password';
  inputEl.type = show ? 'text' : 'password';
  toggleBtn.textContent = show ? '隱藏' : '顯示';
  toggleBtn.setAttribute('aria-pressed', String(show));
}

function openKeyModal(reasonText = '') {
  els.keyModalReason.textContent =
    reasonText ||
    '金鑰只由您的瀏覽器直連 Google Gemini Live API，不會經過任何第三方伺服器。';
  els.modalKeyInput.value = '';
  els.modalKeyError.hidden = true;
  els.modalKeyError.textContent = '';
  els.modalKeyRemember.checked = getApiKeyState().remembered || true;
  resetPasswordInput(els.modalKeyInput, els.modalKeyToggle);
  els.keyModalBackdrop.hidden = false;
  els.modalKeyInput.focus();
}

function closeKeyModal({ clearPending = true } = {}) {
  resetPasswordInput(els.modalKeyInput, els.modalKeyToggle);
  els.modalKeyInput.value = '';
  els.modalKeyError.hidden = true;
  els.keyModalBackdrop.hidden = true;
  if (clearPending) {
    state.pendingAction = null;
  }
}

function openHistorySheet() {
  renderHistoryList();
  els.historySheetBackdrop.hidden = false;
}

function closeHistorySheet() {
  els.historySheetBackdrop.hidden = true;
}

function openSettingsSheet() {
  syncSettingsControls();
  els.settingsKeyInput.value = '';
  els.settingsKeyError.hidden = true;
  resetPasswordInput(els.settingsKeyInput, els.settingsKeyToggle);
  els.settingsSheetBackdrop.hidden = false;
}

function closeSettingsSheet() {
  resetPasswordInput(els.settingsKeyInput, els.settingsKeyToggle);
  els.settingsKeyInput.value = '';
  els.settingsKeyError.hidden = true;
  els.settingsSheetBackdrop.hidden = true;
}

function initSettingsOptions() {
  els.settingModel.textContent = '';
  for (const m of MODELS) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    els.settingModel.appendChild(opt);
  }
  const customOpt = document.createElement('option');
  customOpt.value = 'custom';
  customOpt.textContent = '自訂模型 ID…';
  els.settingModel.appendChild(customOpt);

  els.settingVoice.textContent = '';
  for (const v of VOICES) {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.label;
    els.settingVoice.appendChild(opt);
  }

  if (!('wakeLock' in navigator)) {
    els.wakelockSub.textContent = '此瀏覽器不支援 Wake Lock（已自動略過）';
  }
}

function applyTheme() {
  const mode = settings.theme || 'auto';
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.dataset.theme = mode;
  } else {
    delete document.documentElement.dataset.theme;
  }
}

function syncSettingsControls() {
  els.settingModel.value = settings.model;
  els.customModelWrap.hidden = settings.model !== 'custom';
  els.settingCustomModel.value = settings.customModel || '';
  const meta = getModelMeta(getEffectiveModelId());
  els.settingModelNote.textContent = meta.freeNote;

  els.settingVoice.value = settings.voice;

  const vad = VAD_PRESETS[settings.vadPreset] || VAD_PRESETS.normal;
  els.settingVadNote.textContent = vad.description;
  for (const btn of els.vadBtns) {
    const active = btn.dataset.vad === settings.vadPreset;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }

  for (const btn of els.themeBtns) {
    const active = btn.dataset.themeOpt === (settings.theme || 'auto');
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }

  els.settingTechMeaning.checked = Boolean(settings.includeTechMeaning);
  els.settingWakeLock.checked = Boolean(settings.keepScreenAwake);
  els.settingsKeyRemember.checked = getApiKeyState().remembered || true;
  renderKeyState();
}

function showAlert(msg) {
  els.alertText.textContent = redactSecrets(msg, getApiKeyState().key);
  els.alertBar.hidden = false;
}

function hideAlert() {
  els.alertBar.hidden = true;
  els.alertText.textContent = '';
}

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  if (state.toastTimerId) clearTimeout(state.toastTimerId);
  state.toastTimerId = setTimeout(() => {
    els.toast.hidden = true;
  }, 2400);
}

async function copyTextToClipboard(text) {
  if (!text) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'sr-only';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    showToast('已複製到剪貼簿');
  } catch {
    showToast('複製失敗，請長按文字手動複製');
  }
}

function exportHistoryCsv() {
  if (historyStore.count === 0) return;
  const csv = historyStore.toCsv();
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `live-en-zh-history-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('已匯出 CSV');
}

/* ==================== Event Wiring ==================== */

function bindEvents() {
  // Primary Mic Toggle
  els.micBtn.addEventListener('click', () => {
    if (state.sessionMode === 'voice' || state.isConnecting) {
      stopSession();
    } else {
      startVoiceSession();
    }
  });

  // Pause Mic
  els.pauseBtn.addEventListener('click', togglePauseMic);

  // One-tap Speak / Silent Toggle (no reconnect!)
  els.modeSpeakBtn.addEventListener('click', () => setSpeakOutputMode(true));
  els.modeSilentBtn.addEventListener('click', () => setSpeakOutputMode(false));

  // Typed Query Toggle & Submit
  els.typeToggleBtn.addEventListener('click', () => {
    const willOpen = els.textQueryForm.hidden;
    els.textQueryForm.hidden = !willOpen;
    els.typeToggleBtn.classList.toggle('is-active', willOpen);
    els.typeToggleBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      els.textQueryInput.focus();
    }
  });

  els.textQueryForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.textQueryInput.value.trim();
    if (!text) return;
    els.textQueryInput.value = '';
    sendTextQuery(text);
  });

  // Tap translation text while speaking to immediately stop playback and listen for next word
  els.translationText.addEventListener('click', () => {
    if (state.isPlaying) {
      audioEngine.stopPlayback();
      renderStatus();
    }
  });

  // Card Actions
  els.replayBtn.addEventListener('click', () => {
    if (!state.currentItem) return;
    audioEngine.ensureAudioContextSync();
    audioEngine.replayLatestOrSpeakText(state.currentItem.output, {
      useRecordedBuffer: state.canUseRecordedReplay,
    });
  });

  els.copyBtn.addEventListener('click', () => {
    if (!state.currentItem) return;
    copyTextToClipboard(state.currentItem.output);
  });

  els.favBtn.addEventListener('click', () => {
    if (!state.currentItem || !state.currentItem.id) return;
    const updated = historyStore.toggleFavorite(state.currentItem.id);
    if (updated) {
      state.currentItem = updated;
      renderMainCard();
      showToast(updated.favorite ? '已加入收藏' : '已取消收藏');
    }
  });

  for (const btn of els.followupBtns) {
    btn.addEventListener('click', () => {
      handleFollowupClick(btn.dataset.followup);
    });
  }

  // Previous Item Swap
  els.prevPreviewBtn.addEventListener('click', () => {
    if (!state.previousItem) return;
    const oldCurrent = state.currentItem;
    state.currentItem = state.previousItem;
    state.previousItem = oldCurrent;
    state.canUseRecordedReplay = false;
    renderMainCard();
    renderPrevPreview();
  });

  // Banners & Alerts
  els.bannerSetKeyBtn.addEventListener('click', () => openKeyModal());
  els.alertCloseBtn.addEventListener('click', hideAlert);

  els.dismissInstallBtn.addEventListener('click', () => {
    els.iosInstallBanner.hidden = true;
    try {
      localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage error.
    }
  });

  // Key Modal
  els.modalKeyToggle.addEventListener('click', () =>
    togglePasswordVisibility(els.modalKeyInput, els.modalKeyToggle)
  );
  els.keyModalClose.addEventListener('click', () => closeKeyModal());
  els.modalKeyCancel.addEventListener('click', () => closeKeyModal());
  els.keyModalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.keyModalBackdrop) closeKeyModal();
  });

  els.keyModalForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = saveApiKey(els.modalKeyInput.value, {
      remember: els.modalKeyRemember.checked,
    });
    if (!res.ok) {
      els.modalKeyError.textContent = res.error;
      els.modalKeyError.hidden = false;
      return;
    }
    const pending = state.pendingAction;
    closeKeyModal({ clearPending: true });
    hideAlert();
    renderKeyState();
    showToast(`已儲存金鑰（${res.masked}）`);

    if (pending && pending.type === 'voice') {
      startVoiceSession();
    } else if (pending && pending.type === 'text') {
      sendTextQuery(pending.text, {
        isFollowup: pending.isFollowup,
        displayLabel: pending.displayLabel,
      });
    }
  });

  // History Sheet
  els.historyBtn.addEventListener('click', openHistorySheet);
  els.historyCloseBtn.addEventListener('click', closeHistorySheet);
  els.historySheetBackdrop.addEventListener('click', (e) => {
    if (e.target === els.historySheetBackdrop) closeHistorySheet();
  });
  els.historySearchInput.addEventListener('input', () => {
    state.historySearch = els.historySearchInput.value;
    renderHistoryList();
  });
  els.filterAllBtn.addEventListener('click', () => {
    state.historyFilterFav = false;
    els.filterAllBtn.classList.add('is-active');
    els.filterAllBtn.setAttribute('aria-selected', 'true');
    els.filterFavBtn.classList.remove('is-active');
    els.filterFavBtn.setAttribute('aria-selected', 'false');
    renderHistoryList();
  });
  els.filterFavBtn.addEventListener('click', () => {
    state.historyFilterFav = true;
    els.filterFavBtn.classList.add('is-active');
    els.filterFavBtn.setAttribute('aria-selected', 'true');
    els.filterAllBtn.classList.remove('is-active');
    els.filterAllBtn.setAttribute('aria-selected', 'false');
    renderHistoryList();
  });
  els.historyExportBtn.addEventListener('click', exportHistoryCsv);
  els.historyClearBtn.addEventListener('click', () => {
    if (historyStore.count === 0) return;
    if (!window.confirm(`確定要清空全部 ${historyStore.count} 筆本機歷史紀錄嗎？`)) return;
    historyStore.clear();
    state.currentItem = null;
    state.previousItem = null;
    state.canUseRecordedReplay = false;
    audioEngine.clearRecordedReplayBuffer();
    renderHistoryList();
    renderAll();
    showToast('已清空所有歷史紀錄');
  });

  // Settings Sheet
  els.settingsBtn.addEventListener('click', openSettingsSheet);
  els.settingsCloseBtn.addEventListener('click', closeSettingsSheet);
  els.settingsSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === els.settingsSheetBackdrop) closeSettingsSheet();
  });

  els.settingsKeyToggle.addEventListener('click', () =>
    togglePasswordVisibility(els.settingsKeyInput, els.settingsKeyToggle)
  );

  els.settingsKeyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = saveApiKey(els.settingsKeyInput.value, {
      remember: els.settingsKeyRemember.checked,
    });
    if (!res.ok) {
      els.settingsKeyError.textContent = res.error;
      els.settingsKeyError.hidden = false;
      return;
    }
    els.settingsKeyInput.value = '';
    els.settingsKeyError.hidden = true;
    resetPasswordInput(els.settingsKeyInput, els.settingsKeyToggle);
    liveClient.clearResumptionHandle();
    renderKeyState();
    showToast(`已更新金鑰（${res.masked}）`);
  });

  els.settingsKeyClear.addEventListener('click', () => {
    stopSession();
    clearApiKey();
    liveClient.clearResumptionHandle();
    renderKeyState();
    showToast('已清除 API 金鑰');
  });

  els.settingModel.addEventListener('change', () => {
    settings.model = els.settingModel.value;
    persistSettings();
    liveClient.clearResumptionHandle();
    syncSettingsControls();
    renderModelPill();
    if (state.sessionMode !== 'none') {
      stopSession('模型已更改，下次點擊將以新模型連線。');
    }
  });

  els.settingCustomModel.addEventListener('change', () => {
    settings.customModel = els.settingCustomModel.value.trim();
    persistSettings();
    liveClient.clearResumptionHandle();
    syncSettingsControls();
    renderModelPill();
  });

  els.settingVoice.addEventListener('change', () => {
    settings.voice = els.settingVoice.value;
    persistSettings();
    liveClient.clearResumptionHandle();
    if (state.sessionMode !== 'none') {
      stopSession('語音已更換，下次點擊生效。');
    }
  });

  for (const btn of els.vadBtns) {
    btn.addEventListener('click', () => {
      settings.vadPreset = btn.dataset.vad;
      persistSettings();
      liveClient.clearResumptionHandle();
      syncSettingsControls();
      if (state.sessionMode !== 'none') {
        stopSession('停頓靈敏度已更新，下次點擊生效。');
      }
    });
  }

  els.settingTechMeaning.addEventListener('change', () => {
    settings.includeTechMeaning = els.settingTechMeaning.checked;
    persistSettings();
    if (liveClient.isOpen) {
      liveClient.updateSystemInstruction({ includeTechMeaning: settings.includeTechMeaning });
    }
  });

  els.settingWakeLock.addEventListener('change', () => {
    settings.keepScreenAwake = els.settingWakeLock.checked;
    persistSettings();
    if (settings.keepScreenAwake) {
      acquireWakeLockIfNeeded();
    } else {
      releaseWakeLock();
    }
  });

  for (const btn of els.themeBtns) {
    btn.addEventListener('click', () => {
      settings.theme = btn.dataset.themeOpt;
      persistSettings();
      applyTheme();
      syncSettingsControls();
    });
  }

  if (els.forceUpdateBtn) {
    els.forceUpdateBtn.addEventListener('click', async () => {
      els.forceUpdateBtn.disabled = true;
      els.forceUpdateBtn.textContent = '正在更新快取…';
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
        }
      } catch {
        // Ignore cleanup errors and reload anyway.
      }
      window.location.reload();
    });
  }

  // Escape key closes open sheets/modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!els.keyModalBackdrop.hidden) closeKeyModal();
    else if (!els.settingsSheetBackdrop.hidden) closeSettingsSheet();
    else if (!els.historySheetBackdrop.hidden) closeHistorySheet();
  });

  // Page Lifecycle (iOS Safari background / screen lock cleanup)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (state.sessionMode !== 'none' || state.isConnecting) {
        stopSession();
      } else {
        releaseWakeLock();
      }
    }
  });

  window.addEventListener('pagehide', () => {
    stopSession();
  });

  window.addEventListener('online', () => {
    state.online = true;
    renderStatus();
  });

  window.addEventListener('offline', () => {
    state.online = false;
    if (state.sessionMode !== 'none') {
      stopSession('網路已中斷，目前仍可瀏覽本機歷史紀錄。');
    } else {
      renderStatus();
    }
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloadedForUpdate = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloadedForUpdate) {
      reloadedForUpdate = true;
      window.location.reload();
    }
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {
        // Ignore SW registration errors on unsupported origins.
      });
  });
}

function checkIosInstallBanner() {
  try {
    if (localStorage.getItem(INSTALL_DISMISSED_KEY) === '1') return;
  } catch {
    // Ignore storage error.
  }
  if (isIosSafariNotStandalone()) {
    els.iosInstallBanner.hidden = false;
  }
}

function init() {
  loadStoredApiKey();
  applyTheme();
  initSettingsOptions();
  syncSettingsControls();
  audioEngine.setSpeakEnabled(settings.speakOutput);

  const recent = historyStore.getAll();
  if (recent.length > 0) {
    state.currentItem = recent[0];
    state.previousItem = recent[1] || null;
  }

  bindEvents();
  checkIosInstallBanner();
  renderAll();
  registerServiceWorker();
}

init();
