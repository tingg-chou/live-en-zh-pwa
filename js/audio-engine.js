import { AUDIO_INPUT_SAMPLE_RATE, AUDIO_OUTPUT_SAMPLE_RATE } from './config.js';
import {
  base64ToUint8,
  computeRmsLevel,
  downsampleFloat32ToInt16,
  int16ToBase64,
  pcm16LeBytesToFloat32,
} from './audio-utils.js';

const ECHO_TAIL_MS = 220;
const SILENT_CHUNK_100MS_B64 = int16ToBase64(new Int16Array(Math.round(AUDIO_INPUT_SAMPLE_RATE * 0.1)));

export class AudioEngine {
  constructor({ onPcmChunk, onLevel, onPlaybackStateChange } = {}) {
    this.onPcmChunk = onPcmChunk || (() => {});
    this.onLevel = onLevel || (() => {});
    this.onPlaybackStateChange = onPlaybackStateChange || (() => {});

    this.audioContext = null;
    this.outputGain = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.captureNode = null;
    this.silentSinkGain = null;

    this.micPaused = false;
    this.speakEnabled = true;

    this.nextPlayTime = 0;
    this.activeSources = new Set();
    this.isPlayingAudio = false;
    this.echoGuardUntil = 0;
    this.playbackWatchdogId = null;

    // Stores current & last completed turn PCM (24kHz Float32Array chunks) for instant replay.
    this.currentTurnChunks = [];
    this.lastCompletedTurnChunks = [];
    this.workletLoaded = false;
  }

  isEchoGuarded() {
    if (!this.speakEnabled) return false;
    return this.isPlayingAudio || Date.now() < this.echoGuardUntil;
  }

  _emitCapturedChunk(int16, level) {
    if (this.micPaused) return;
    if (this.isEchoGuarded()) {
      // Send clean digital silence while iPhone speaker plays Turn 1 so speaker echo
      // never feeds back into Gemini VAD/context and disrupts Turn 2+.
      this.onLevel(0);
      this.onPcmChunk(SILENT_CHUNK_100MS_B64, 3200);
      return;
    }
    this.onLevel(level || 0);
    if (int16.length > 0) {
      this.onPcmChunk(int16ToBase64(int16), int16.byteLength);
    }
  }

  /**
   * MUST be called synchronously inside a user tap/click/submit gesture for iOS Safari.
   */
  ensureAudioContextSync() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('此瀏覽器不支援 Web Audio API。');
    }

    if (!this.audioContext || this.audioContext.state === 'closed') {
      this.audioContext = new AudioCtx();
      this.outputGain = this.audioContext.createGain();
      this.outputGain.gain.value = this.speakEnabled ? 1 : 0;
      this.outputGain.connect(this.audioContext.destination);
      this.workletLoaded = false;

      // Recover automatically if iOS Safari enters non-standard 'interrupted' state mid-session.
      this.audioContext.onstatechange = () => {
        const ctx = this.audioContext;
        if (!ctx || ctx.state === 'closed') return;
        if ((this.mediaStream || this.isPlayingAudio) && ctx.state !== 'running') {
          ctx.resume().catch(() => {});
        }
      };
    }

    if (this.audioContext.state !== 'running') {
      // Call resume synchronously within the gesture turn; handles both 'suspended' and iOS 'interrupted'.
      this.audioContext.resume().catch(() => {});
    }

    return this.audioContext;
  }

  async resumeContext() {
    const ctx = this.ensureAudioContextSync();
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
    return ctx;
  }

  /**
   * Acquires microphone permission BEFORE opening WebSocket (per iOS Safari & Live API guidelines).
   */
  async startMicrophone() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('無法存取麥克風，請確認網站使用 HTTPS 並使用 Safari 開啟。');
    }

    const ctx = await this.resumeContext();
    this.stopMicrophone();

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    // Re-resume AudioContext after getUserMedia resolves (iOS sometimes pauses context during route change).
    if (ctx.state !== 'running') {
      await ctx.resume().catch(() => {});
    }

    this.micPaused = false;
    this.sourceNode = ctx.createMediaStreamSource(this.mediaStream);
    this.silentSinkGain = ctx.createGain();
    this.silentSinkGain.gain.value = 0;

    let usedWorklet = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
      try {
        if (!this.workletLoaded) {
          await ctx.audioWorklet.addModule('./audio-worklet.js');
          this.workletLoaded = true;
        }
        const workletNode = new AudioWorkletNode(ctx, 'pcm-capture-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          processorOptions: {
            targetSampleRate: AUDIO_INPUT_SAMPLE_RATE,
            chunkDurationMs: 100,
          },
        });
        workletNode.port.onmessage = (event) => {
          const msg = event.data;
          if (!msg || msg.type !== 'chunk' || this.micPaused) return;
          const int16 = new Int16Array(msg.pcm);
          this._emitCapturedChunk(int16, msg.level || 0);
        };
        this.sourceNode.connect(workletNode);
        workletNode.connect(this.silentSinkGain);
        this.silentSinkGain.connect(ctx.destination);
        this.captureNode = workletNode;
        usedWorklet = true;
      } catch {
        usedWorklet = false;
      }
    }

    if (!usedWorklet) {
      // Fallback for older WebKit / restricted AudioWorklet contexts.
      const bufferSize = 4096;
      const processor = ctx.createScriptProcessor(bufferSize, 1, 1);
      const inputRate = ctx.sampleRate || 48000;
      processor.onaudioprocess = (event) => {
        if (this.micPaused) return;
        const input = event.inputBuffer.getChannelData(0);
        const level = computeRmsLevel(input);
        const int16 = downsampleFloat32ToInt16(input, inputRate, AUDIO_INPUT_SAMPLE_RATE);
        this._emitCapturedChunk(int16, level);
      };
      this.sourceNode.connect(processor);
      processor.connect(this.silentSinkGain);
      this.silentSinkGain.connect(ctx.destination);
      this.captureNode = processor;
    }

    return { sampleRate: ctx.sampleRate, usedWorklet };
  }

  setMicPaused(paused) {
    this.micPaused = Boolean(paused);
    if (this.captureNode && this.captureNode.port) {
      this.captureNode.port.postMessage({ muted: this.micPaused });
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) {
        track.enabled = !this.micPaused;
      }
    }
    if (this.micPaused) {
      this.onLevel(0);
    }
  }

  stopMicrophone() {
    this.micPaused = false;
    this.echoGuardUntil = 0;
    if (this.captureNode) {
      try {
        if (this.captureNode.port) {
          this.captureNode.port.onmessage = null;
        }
        if ('onaudioprocess' in this.captureNode) {
          this.captureNode.onaudioprocess = null;
        }
        this.captureNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.captureNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.sourceNode = null;
    }
    if (this.silentSinkGain) {
      try {
        this.silentSinkGain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.silentSinkGain = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors.
        }
      }
      this.mediaStream = null;
    }
    this.onLevel(0);
  }

  /**
   * Switches between "同步唸出" (speakEnabled=true) and "只看大字" (speakEnabled=false)
   * without tearing down the WebSocket connection.
   */
  setSpeakEnabled(enabled) {
    this.speakEnabled = Boolean(enabled);
    if (this.outputGain && this.audioContext) {
      this.outputGain.gain.setValueAtTime(
        this.speakEnabled ? 1 : 0,
        this.audioContext.currentTime
      );
    }
    if (!this.speakEnabled) {
      this.stopPlayback();
    }
  }

  beginNewTurnAudio() {
    this.currentTurnChunks = [];
  }

  commitTurnAudio() {
    if (this.currentTurnChunks.length > 0) {
      this.lastCompletedTurnChunks = this.currentTurnChunks.slice();
    }
  }

  /**
   * Enqueues incoming 24kHz 16-bit PCM base64 audio from Gemini Live API.
   * Always records chunks so manual replay works even when in "只看大字" mode.
   */
  enqueueServerAudioBase64(base64Pcm, sampleRate = AUDIO_OUTPUT_SAMPLE_RATE) {
    if (!base64Pcm) return;
    const bytes = base64ToUint8(base64Pcm);
    const float32 = pcm16LeBytesToFloat32(bytes);
    if (float32.length === 0) return;

    this.currentTurnChunks.push({ samples: float32, sampleRate });

    if (!this.speakEnabled) {
      return;
    }

    this._scheduleFloat32Chunk(float32, sampleRate, /* forceAudible */ false);
  }

  _finishPlaybackState() {
    if (this.playbackWatchdogId) {
      clearTimeout(this.playbackWatchdogId);
      this.playbackWatchdogId = null;
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
    if (this.isPlayingAudio) {
      this.isPlayingAudio = false;
      this.echoGuardUntil = Date.now() + ECHO_TAIL_MS;
      this.onPlaybackStateChange(false);
    }
  }

  _armPlaybackWatchdog(ctx) {
    if (this.playbackWatchdogId) {
      clearTimeout(this.playbackWatchdogId);
    }
    const remainingMs = Math.max(250, Math.ceil((this.nextPlayTime - ctx.currentTime) * 1000) + 450);
    this.playbackWatchdogId = setTimeout(() => {
      this.playbackWatchdogId = null;
      if (this.isPlayingAudio && this.audioContext && this.audioContext.currentTime >= this.nextPlayTime - 0.05) {
        this._finishPlaybackState();
      }
    }, remainingMs);
  }

  _scheduleFloat32Chunk(float32, sampleRate, forceAudible) {
    const ctx = this.ensureAudioContextSync();
    if (ctx.state !== 'running') {
      ctx.resume().catch(() => {});
    }

    const buffer = ctx.createBuffer(1, float32.length, sampleRate);
    buffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    if (forceAudible) {
      // Bypass muted outputGain during explicit manual replay in "只看大字" mode.
      source.connect(ctx.destination);
    } else {
      source.connect(this.outputGain);
    }

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.018, this.nextPlayTime);
    this.nextPlayTime = startAt + buffer.duration;

    this.activeSources.add(source);
    if (!this.isPlayingAudio) {
      this.isPlayingAudio = true;
      this.onPlaybackStateChange(true);
    }

    this._armPlaybackWatchdog(ctx);

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        this._finishPlaybackState();
      }
    };

    try {
      source.start(startAt);
    } catch {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        this._finishPlaybackState();
      }
    }
  }

  /**
   * Immediately stops queued and playing audio (used for barge-in, mute, or session stop).
   */
  stopPlayback() {
    if (this.playbackWatchdogId) {
      clearTimeout(this.playbackWatchdogId);
      this.playbackWatchdogId = null;
    }
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped nodes.
      }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
    this.echoGuardUntil = 0;
    if (this.isPlayingAudio) {
      this.isPlayingAudio = false;
      this.onPlaybackStateChange(false);
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speechSynthesis cancel errors.
      }
    }
  }

  /**
   * Replays the latest Gemini PCM audio if available and matching; otherwise uses zh-TW SpeechSynthesis.
   */
  replayLatestOrSpeakText(text, { useRecordedBuffer = true } = {}) {
    this.stopPlayback();

    const chunks =
      this.currentTurnChunks.length > 0
        ? this.currentTurnChunks
        : this.lastCompletedTurnChunks;

    if (useRecordedBuffer && chunks.length > 0) {
      this.ensureAudioContextSync();
      for (const chunk of chunks) {
        this._scheduleFloat32Chunk(chunk.samples, chunk.sampleRate, /* forceAudible */ true);
      }
      return true;
    }

    return this.speakWithBrowserTts(text);
  }

  speakWithBrowserTts(text) {
    if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return false;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'zh-TW';
      utterance.rate = 1.05;
      const voices = window.speechSynthesis.getVoices?.() || [];
      const twVoice =
        voices.find((v) => /zh[-_]TW/i.test(v.lang)) ||
        voices.find((v) => /zh[-_]Hant/i.test(v.lang)) ||
        voices.find((v) => /^zh/i.test(v.lang));
      if (twVoice) {
        utterance.voice = twVoice;
      }
      utterance.onstart = () => {
        this.isPlayingAudio = true;
        this.onPlaybackStateChange(true);
      };
      utterance.onend = () => {
        this.isPlayingAudio = false;
        this.onPlaybackStateChange(false);
      };
      utterance.onerror = () => {
        this.isPlayingAudio = false;
        this.onPlaybackStateChange(false);
      };
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }

  clearRecordedReplayBuffer() {
    this.currentTurnChunks = [];
    this.lastCompletedTurnChunks = [];
  }
}
