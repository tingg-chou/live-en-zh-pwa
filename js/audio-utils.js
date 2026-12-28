/**
 * Downsamples mono Float32 PCM audio from `inputSampleRate` to `targetSampleRate`
 * using box-averaging anti-aliasing for integer/high ratios and linear interpolation,
 * outputting signed 16-bit little-endian PCM (Int16Array).
 */
export function downsampleFloat32ToInt16(input, inputSampleRate, targetSampleRate = 16000) {
  if (!input || input.length === 0) {
    return new Int16Array(0);
  }
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    throw new Error('Invalid inputSampleRate');
  }
  if (!Number.isFinite(targetSampleRate) || targetSampleRate <= 0) {
    throw new Error('Invalid targetSampleRate');
  }

  if (Math.abs(inputSampleRate - targetSampleRate) < 1) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      out[i] = floatToInt16Sample(input[i]);
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.floor(input.length / ratio);
  const result = new Int16Array(outputLength);

  if (ratio > 1) {
    // Box-filter averaging over each output bin to prevent aliasing (e.g. 48kHz -> 16kHz).
    let offsetBuffer = 0;
    for (let i = 0; i < outputLength; i += 1) {
      const nextOffsetBuffer = Math.min(input.length, Math.round((i + 1) * ratio));
      let accum = 0;
      let count = 0;
      for (let j = offsetBuffer; j < nextOffsetBuffer; j += 1) {
        accum += input[j];
        count += 1;
      }
      const sample = count > 0 ? accum / count : input[Math.min(offsetBuffer, input.length - 1)];
      result[i] = floatToInt16Sample(sample);
      offsetBuffer = nextOffsetBuffer;
    }
  } else {
    // Upsampling with linear interpolation if device runs below 16kHz.
    for (let i = 0; i < outputLength; i += 1) {
      const srcPos = i * ratio;
      const idx0 = Math.floor(srcPos);
      const idx1 = Math.min(idx0 + 1, input.length - 1);
      const frac = srcPos - idx0;
      const sample = input[idx0] * (1 - frac) + input[idx1] * frac;
      result[i] = floatToInt16Sample(sample);
    }
  }

  return result;
}

export function floatToInt16Sample(value) {
  const clamped = Math.max(-1, Math.min(1, value));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

/**
 * Converts little-endian 16-bit signed PCM bytes to normalized Float32Array [-1, 1].
 */
export function pcm16LeBytesToFloat32(bytes) {
  if (!bytes || bytes.byteLength < 2) {
    return new Float32Array(0);
  }
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/**
 * Encodes an Int16Array (little-endian PCM) to Base64 without stack overflow on large chunks.
 */
export function int16ToBase64(int16Array) {
  const bytes = new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength);
  return uint8ToBase64(bytes);
}

export function uint8ToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUint8(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Computes normalized RMS loudness [0, 1] for UI volume ring animation.
 */
export function computeRmsLevel(floatSamples) {
  if (!floatSamples || floatSamples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < floatSamples.length; i += 1) {
    const v = floatSamples[i];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / floatSamples.length);
  // Apply gentle perceptual gain curve for microphone speech levels.
  return Math.min(1, Math.pow(rms * 4.2, 0.72));
}
