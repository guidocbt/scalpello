// WAV stereo: float 32 bit per l'audio dei progetti (senza perdite), PCM 24 bit per il master.
// Funzioni pure, senza Web Audio.

export const WAV_HEADER_BYTES = 44;

function writeText(view, off, s) {
  for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
}

/** Intestazione di 44 byte; format 1 = PCM intero, 3 = float IEEE. */
export function wavHeader(frames, sampleRate, bits, format, channels = 2) {
  const bytes = bits / 8;
  const dataLen = frames * channels * bytes;
  const buf = new ArrayBuffer(WAV_HEADER_BYTES);
  const v = new DataView(buf);
  writeText(v, 0, 'RIFF');
  v.setUint32(4, 36 + dataLen, true);
  writeText(v, 8, 'WAVE');
  writeText(v, 12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, format, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * bytes, true);
  v.setUint16(32, channels * bytes, true);
  v.setUint16(34, bits, true);
  writeText(v, 36, 'data');
  v.setUint32(40, dataLen, true);
  return new Uint8Array(buf);
}

export function encodeFloatWav(L, R, sampleRate) {
  const n = L.length;
  const out = new Uint8Array(WAV_HEADER_BYTES + n * 8);
  out.set(wavHeader(n, sampleRate, 32, 3));
  const v = new DataView(out.buffer);
  for (let i = 0, o = WAV_HEADER_BYTES; i < n; i++, o += 8) {
    v.setFloat32(o, L[i], true);
    v.setFloat32(o + 4, R[i], true);
  }
  return out;
}

/** Campioni float → PCM 24 bit interlacciato (little endian), con clip a ±1. */
export function encodePcm24(L, R, n = L.length) {
  const out = new Uint8Array(n * 6);
  let o = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 2; c++) {
      const x = c === 0 ? L[i] : R[i];
      let s = Math.round(x * 8388608);
      if (s > 8388607) s = 8388607;
      else if (s < -8388608) s = -8388608;
      out[o++] = s & 255;
      out[o++] = (s >> 8) & 255;
      out[o++] = (s >> 16) & 255;
    }
  }
  return out;
}
