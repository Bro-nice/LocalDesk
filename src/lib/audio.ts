const DTMF_FREQS: Record<string, [number, number]> = {
  '1': [697, 1209],
  '2': [697, 1336],
  '3': [697, 1477],
  '4': [770, 1209],
  '5': [770, 1336],
  '6': [770, 1477],
  '7': [852, 1209],
  '8': [852, 1336],
  '9': [852, 1477],
  '*': [941, 1209],
  '0': [941, 1336],
  '#': [941, 1477],
};

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (Ctor) {
      audioCtx = new Ctor();
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playDtmfTone(digit: string) {
  const freqs = DTMF_FREQS[digit];
  const ctx = getAudioContext();
  if (!freqs || !ctx) return;

  const now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.08, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
  gain.connect(ctx.destination);

  freqs.forEach((f) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, now);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.14);
  });
}

export function playSubtleChime(kind: 'connect' | 'transfer' | 'ring') {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;

  const playNote = (freq: number, startOffset: number, duration: number, vol = 0.05) => {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, now + startOffset);
    gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
    gain.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + startOffset);
    osc.connect(gain);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + duration);
  };

  if (kind === 'connect') {
    playNote(523.25, 0, 0.12);
    playNote(659.25, 0.08, 0.16);
  } else if (kind === 'transfer') {
    playNote(587.33, 0, 0.1);
    playNote(880, 0.07, 0.18);
  } else if (kind === 'ring') {
    playNote(440, 0, 0.18, 0.04);
    playNote(554.37, 0.2, 0.24, 0.04);
  }
}

export function playFindDeviceRing() {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const notes = [880, 1174.66, 880, 1318.51];
  notes.forEach((freq, i) => {
    const start = now + i * 0.16;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.14, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, start);
    osc.connect(gain);
    osc.start(start);
    osc.stop(start + 0.14);
  });
}
