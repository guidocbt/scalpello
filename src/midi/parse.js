// Decodifica dei messaggi MIDI (Web MIDI consegna messaggi completi, senza running status).

export const MSG = Object.freeze({
  NONE: 0, NOTE_ON: 1, NOTE_OFF: 2, CC: 3, CLOCK: 4, START: 5, CONTINUE: 6, STOP: 7, SPP: 8,
});

/** Restituisce { kind, ch, a, b }: ch 0..15, a/b i due byte di dati (o la Song Position in a). */
export function parseMidi(data, out = { kind: MSG.NONE, ch: 0, a: 0, b: 0 }) {
  out.kind = MSG.NONE; out.ch = 0; out.a = 0; out.b = 0;
  if (!data || data.length === 0) return out;
  const st = data[0];
  switch (st) {
    case 0xf8: out.kind = MSG.CLOCK; return out;
    case 0xfa: out.kind = MSG.START; return out;
    case 0xfb: out.kind = MSG.CONTINUE; return out;
    case 0xfc: out.kind = MSG.STOP; return out;
    case 0xf2:
      if (data.length >= 3) { out.kind = MSG.SPP; out.a = (data[1] & 0x7f) | ((data[2] & 0x7f) << 7); }
      return out;
    default: break;
  }
  if (st < 0x80 || st >= 0xf0 || data.length < 3) return out;
  const type = st & 0xf0;
  out.ch = st & 0x0f;
  out.a = data[1] & 0x7f;
  out.b = data[2] & 0x7f;
  if (type === 0x90) out.kind = out.b > 0 ? MSG.NOTE_ON : MSG.NOTE_OFF; // velocità 0 = note off
  else if (type === 0x80) out.kind = MSG.NOTE_OFF;
  else if (type === 0xb0) out.kind = MSG.CC;
  return out;
}
