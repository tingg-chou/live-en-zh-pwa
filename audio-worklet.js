class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetSampleRate = opts.targetSampleRate || 16000;
    this.chunkDurationMs = opts.chunkDurationMs || 100;
    this.targetChunkSamples = Math.max(
      320,
      Math.round((this.targetSampleRate * this.chunkDurationMs) / 1000)
    );
    this.inputRate = sampleRate;
    this.ratio = this.inputRate / this.targetSampleRate;
    this.muted = false;
    this.accumSamples = [];
    this.accumRmsSq = 0;
    this.accumRmsCount = 0;
    this.resampleCarry = new Float32Array(0);

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data && typeof data.muted === 'boolean') {
        this.muted = data.muted;
        if (this.muted) {
          this.accumSamples = [];
          this.resampleCarry = new Float32Array(0);
        }
      }
    };
  }

  process(inputs) {
    const inputList = inputs[0];
    if (!inputList || inputList.length === 0) {
      return true;
    }
    const channel = inputList[0];
    if (!channel || channel.length === 0) {
      return true;
    }

    if (this.muted) {
      return true;
    }

    for (let i = 0; i < channel.length; i += 1) {
      const s = channel[i];
      this.accumRmsSq += s * s;
    }
    this.accumRmsCount += channel.length;

    // Combine with leftover carry samples from previous render quantum (128 frames).
    const combined = new Float32Array(this.resampleCarry.length + channel.length);
    combined.set(this.resampleCarry, 0);
    combined.set(channel, this.resampleCarry.length);

    if (Math.abs(this.inputRate - this.targetSampleRate) < 1) {
      for (let i = 0; i < combined.length; i += 1) {
        this.accumSamples.push(this._toInt16(combined[i]));
      }
      this.resampleCarry = new Float32Array(0);
    } else if (this.ratio > 1) {
      const outCount = Math.floor(combined.length / this.ratio);
      let consumed = 0;
      for (let i = 0; i < outCount; i += 1) {
        const start = consumed;
        const end = Math.min(combined.length, Math.round((i + 1) * this.ratio));
        let sum = 0;
        let cnt = 0;
        for (let j = start; j < end; j += 1) {
          sum += combined[j];
          cnt += 1;
        }
        const avg = cnt > 0 ? sum / cnt : combined[Math.min(start, combined.length - 1)];
        this.accumSamples.push(this._toInt16(avg));
        consumed = end;
      }
      this.resampleCarry = combined.slice(consumed);
    } else {
      const outCount = Math.floor(combined.length / this.ratio);
      for (let i = 0; i < outCount; i += 1) {
        const pos = i * this.ratio;
        const idx0 = Math.floor(pos);
        const idx1 = Math.min(idx0 + 1, combined.length - 1);
        const frac = pos - idx0;
        const sample = combined[idx0] * (1 - frac) + combined[idx1] * frac;
        this.accumSamples.push(this._toInt16(sample));
      }
      this.resampleCarry = new Float32Array(0);
    }

    if (this.accumSamples.length >= this.targetChunkSamples) {
      const pcm = new Int16Array(this.accumSamples);
      this.accumSamples = [];
      const rms =
        this.accumRmsCount > 0 ? Math.sqrt(this.accumRmsSq / this.accumRmsCount) : 0;
      this.accumRmsSq = 0;
      this.accumRmsCount = 0;
      const level = Math.min(1, Math.pow(rms * 4.2, 0.72));

      this.port.postMessage(
        {
          type: 'chunk',
          pcm: pcm.buffer,
          level,
        },
        [pcm.buffer]
      );
    }

    return true;
  }

  _toInt16(value) {
    const clamped = Math.max(-1, Math.min(1, value));
    return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
