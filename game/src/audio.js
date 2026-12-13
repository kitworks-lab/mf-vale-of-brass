export function createAudio() {
  let ctx = null;
  let muted = false;

  function ensureCtx() {
    if (muted) return null;
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }
    try {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      return ctx;
    } catch {
      return null;
    }
  }

  function tone(freq, duration, type = 'triangle', gainPeak = 0.08, endFreq = null, delay = 0) {
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function noise(duration, gainPeak = 0.06, filterFreq = 900, delay = 0) {
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime + delay;
    const bufferSize = Math.max(1, Math.floor(ac.sampleRate * duration));
    const buffer = ac.createBuffer(1, bufferSize, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource();
    src.buffer = buffer;
    const filter = ac.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, now);
    const gain = ac.createGain();
    gain.gain.setValueAtTime(gainPeak, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ac.destination);
    src.start(now);
  }

  return {
    isMuted() {
      return muted;
    },
    toggleMute() {
      muted = !muted;
      return muted;
    },
    playSelect() {
      tone(520, 0.06, 'sine', 0.05, 640);
    },
    playFootstep() {
      noise(0.05, 0.04, 420);
      tone(130, 0.05, 'triangle', 0.04, 85);
    },
    playAttack(style) {
      if (style === 'ranged') {
        tone(680, 0.12, 'sawtooth', 0.06, 220);
        noise(0.08, 0.04, 1600);
      } else if (style === 'fire') {
        noise(0.24, 0.09, 650);
        tone(340, 0.2, 'sawtooth', 0.05, 160);
      } else if (style === 'alch') {
        noise(0.18, 0.07, 1200);
        tone(280, 0.14, 'sine', 0.06, 140);
      } else {
        tone(210, 0.14, 'square', 0.06, 90);
        noise(0.1, 0.06, 800);
      }
    },
    playHit(isCrit = false) {
      tone(isCrit ? 190 : 140, 0.14, 'triangle', isCrit ? 0.11 : 0.08, 60);
      if (isCrit) tone(560, 0.16, 'sine', 0.06, 820, 0.03);
    },
    playMiss() {
      noise(0.14, 0.05, 1400);
      tone(320, 0.14, 'sine', 0.04, 170);
    },
    playIgnite() {
      noise(0.35, 0.11, 520);
      tone(160, 0.28, 'sawtooth', 0.06, 420);
    },
    playHeal() {
      tone(440, 0.14, 'sine', 0.05, 587);
      tone(587, 0.18, 'sine', 0.05, 784, 0.09);
    },
    playVictory() {
      tone(392, 0.22, 'triangle', 0.07, null, 0);
      tone(493.88, 0.22, 'triangle', 0.07, null, 0.12);
      tone(587.33, 0.25, 'triangle', 0.08, null, 0.24);
      tone(783.99, 0.45, 'triangle', 0.09, null, 0.36);
    },
    playDefeat() {
      tone(311, 0.26, 'triangle', 0.07, 277, 0);
      tone(261, 0.45, 'triangle', 0.07, 196, 0.22);
    },
  };
}
