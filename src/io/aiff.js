// Parser AIFF/AIFF-C minimale (PCM 8/16/24/32 bit big-endian, 'sowt' little-endian,
// 'fl32'/'fl64' float). Serve perché Chrome e Android non decodificano l'AIFF con
// decodeAudioData. Puro: nessuna API del browser.

function readExtended80(view, off) {
  // Float a 80 bit IEEE 754 esteso (big-endian) usato da AIFF per il sample rate.
  const expon = view.getUint16(off) & 0x7fff;
  const sign = view.getUint16(off) & 0x8000 ? -1 : 1;
  const hi = view.getUint32(off + 2);
  const lo = view.getUint32(off + 6);
  if (expon === 0 && hi === 0 && lo === 0) return 0;
  const mant = hi * 2 ** -31 + lo * 2 ** -63;
  return sign * mant * 2 ** (expon - 16383);
}

function fourcc(view, off) {
  return String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
}

export function isAiff(arrayBuffer) {
  if (arrayBuffer.byteLength < 12) return false;
  const v = new DataView(arrayBuffer);
  const form = fourcc(v, 8);
  return fourcc(v, 0) === 'FORM' && (form === 'AIFF' || form === 'AIFC');
}

/** @returns {{ sampleRate: number, channels: Float32Array[] }} */
export function parseAiff(arrayBuffer) {
  const v = new DataView(arrayBuffer);
  if (!isAiff(arrayBuffer)) throw new Error('Non è un file AIFF');
  const isAifc = fourcc(v, 8) === 'AIFC';
  let numChannels = 0, numFrames = 0, bits = 0, sampleRate = 0;
  let compression = 'NONE';
  let dataOff = -1, dataLen = 0;

  let off = 12;
  const end = Math.min(arrayBuffer.byteLength, 8 + v.getUint32(4));
  while (off + 8 <= end) {
    const id = fourcc(v, off);
    const size = v.getUint32(off + 4);
    const body = off + 8;
    if (id === 'COMM') {
      numChannels = v.getUint16(body);
      numFrames = v.getUint32(body + 2);
      bits = v.getUint16(body + 6);
      sampleRate = readExtended80(v, body + 8);
      if (isAifc && size >= 22) compression = fourcc(v, body + 18);
    } else if (id === 'SSND') {
      const offset = v.getUint32(body);
      dataOff = body + 8 + offset;
      dataLen = size - 8 - offset;
    }
    off = body + size + (size & 1); // i chunk sono allineati a 2 byte
  }
  if (!numChannels || dataOff < 0) throw new Error('AIFF incompleto (manca COMM o SSND)');

  const comp = compression.toLowerCase();
  let little = false;
  let float = false;
  if (comp === 'sowt') little = true;
  else if (comp === 'fl32') { float = true; bits = 32; }
  else if (comp === 'fl64') { float = true; bits = 64; }
  else if (comp !== 'none' && comp !== 'twos') throw new Error(`Compressione AIFF non supportata: ${compression}`);

  const bytes = bits <= 8 ? 1 : bits <= 16 ? 2 : bits <= 24 ? 3 : bits <= 32 ? 4 : 8;
  const frameBytes = bytes * numChannels;
  const frames = Math.min(numFrames, Math.floor(Math.max(0, Math.min(dataLen, arrayBuffer.byteLength - dataOff)) / frameBytes));
  const channels = [];
  for (let c = 0; c < numChannels; c++) channels.push(new Float32Array(frames));

  let p = dataOff;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      let x;
      if (float) {
        x = bytes === 4 ? v.getFloat32(p, little) : v.getFloat64(p, little);
      } else if (bytes === 1) {
        x = v.getInt8(p) / 128;
      } else if (bytes === 2) {
        x = v.getInt16(p, little) / 32768;
      } else if (bytes === 3) {
        const b0 = v.getUint8(p), b1 = v.getUint8(p + 1), b2 = v.getUint8(p + 2);
        let n = little ? (b2 << 16) | (b1 << 8) | b0 : (b0 << 16) | (b1 << 8) | b2;
        if (n & 0x800000) n -= 0x1000000;
        x = n / 8388608;
      } else {
        x = v.getInt32(p, little) / 2147483648;
      }
      channels[c][i] = x;
      p += bytes;
    }
  }
  return { sampleRate, channels };
}
