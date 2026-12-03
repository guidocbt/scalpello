// Decodifica di un file audio al sample rate del contesto. decodeAudioData copre WAV, MP3,
// M4A/AAC (e AIFF su Safari); per l'AIFF negli altri browser usa il parser interno e
// ricampiona con un OfflineAudioContext.
import { isAiff, parseAiff } from './aiff.js';

export async function decodeAudioFile(ctx, arrayBuffer, maxSeconds) {
  const copy = arrayBuffer.slice(0); // decodeAudioData stacca (detach) il buffer
  let audioBuffer;
  try {
    audioBuffer = await ctx.decodeAudioData(arrayBuffer);
  } catch (err) {
    if (!isAiff(copy)) throw new Error('Formato non supportato da questo browser');
    audioBuffer = await resampleAiff(ctx, parseAiff(copy));
  }
  const maxLen = Math.floor(maxSeconds * ctx.sampleRate);
  const length = Math.min(audioBuffer.length, maxLen);
  const L = new Float32Array(length);
  const R = new Float32Array(length);
  L.set(audioBuffer.getChannelData(0).subarray(0, length));
  R.set(audioBuffer.getChannelData(audioBuffer.numberOfChannels > 1 ? 1 : 0).subarray(0, length));
  return { L, R, length, truncated: audioBuffer.length > maxLen, seconds: audioBuffer.duration };
}

async function resampleAiff(ctx, { sampleRate, channels }) {
  const frames = channels[0].length;
  const nCh = Math.min(2, channels.length);
  const outLen = Math.max(1, Math.ceil((frames * ctx.sampleRate) / sampleRate));
  const off = new OfflineAudioContext(nCh, outLen, ctx.sampleRate);
  const src = off.createBuffer(nCh, frames, sampleRate);
  for (let c = 0; c < nCh; c++) src.copyToChannel(channels[c], c);
  const node = off.createBufferSource();
  node.buffer = src;
  node.connect(off.destination);
  node.start();
  return off.startRendering();
}
