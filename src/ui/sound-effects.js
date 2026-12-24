export const SOUND_MUTED_STORAGE_KEY = "whot-sound-muted";

const SOUND_PROFILES = {
  play: { type: "flick" },
  draw: { frequency: 410, endFrequency: 285, duration: 0.13, gain: 0.025 },
  victory: { notes: [587.33, 739.99, 880] },
};

export function createSoundPlayer({ getAudioContext = createBrowserAudioContext } = {}) {
  let audioContext = null;
  let unlocked = false;
  let muted = false;

  function getContext() {
    if (audioContext?.state === "closed") {
      audioContext = null;
    }
    if (!audioContext) {
      try {
        audioContext = getAudioContext();
      } catch (error) {
        console.warn("Could not create Whot audio:", error);
        return null;
      }
    }
    return audioContext;
  }

  function resumeContext(context) {
    if (context.state === "running") {
      return Promise.resolve();
    }
    return context.resume();
  }

  function unlock() {
    unlocked = true;
    const context = getContext();
    if (!context) {
      return;
    }
    resumeContext(context).catch((error) => {
      console.warn("Could not start Whot audio:", error);
    });
  }

  function play(effect) {
    if (!unlocked || muted || !SOUND_PROFILES[effect]) {
      return;
    }

    const context = getContext();
    if (!context) {
      return;
    }

    const playNow = () => {
      if (muted || context.state !== "running") {
        return;
      }
      if (effect === "play") {
        playFlick(context);
      } else if (effect === "victory") {
        playVictory(context);
      } else {
        playTone(context, SOUND_PROFILES.draw);
      }
    };

    if (context.state === "running") {
      playNow();
      return;
    }
    resumeContext(context)
      .then(playNow)
      .catch((error) => {
        console.warn("Could not play Whot audio:", error);
      });
  }

  return {
    unlock,
    play,
    setMuted(value) {
      muted = Boolean(value);
    },
  };
}

export function readSoundMuted(storage = getBrowserStorage()) {
  try {
    return storage?.getItem(SOUND_MUTED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveSoundMuted(muted, storage = getBrowserStorage()) {
  try {
    storage?.setItem(SOUND_MUTED_STORAGE_KEY, String(Boolean(muted)));
    return Boolean(storage);
  } catch {
    return false;
  }
}

function createBrowserAudioContext() {
  const AudioContextConstructor =
    globalThis.window?.AudioContext ?? globalThis.window?.webkitAudioContext;
  return AudioContextConstructor ? new AudioContextConstructor() : null;
}

function getBrowserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function playFlick(context) {
  const duration = 0.085;
  const buffer = context.createBuffer(
    1,
    Math.max(1, Math.floor(context.sampleRate * duration)),
    context.sampleRate,
  );
  const samples = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.random() * 2 - 1;
  }

  const source = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  const now = context.currentTime;
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(1750, now);
  filter.Q.setValueAtTime(0.65, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.065, now + 0.009);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  source.buffer = buffer;
  source.connect(filter);
  filter.connect(gain);
  gain.connect(context.destination);
  source.onended = () => {
    source.disconnect();
    filter.disconnect();
    gain.disconnect();
  };
  source.start(now);
  source.stop(now + duration);
}

function playVictory(context) {
  SOUND_PROFILES.victory.notes.forEach((frequency, index) => {
    playTone(context, {
      frequency,
      endFrequency: frequency * 1.015,
      duration: 0.24,
      gain: 0.035,
      delay: index * 0.105,
    });
  });
}

function playTone(context, { frequency, endFrequency, duration, gain: volume, delay = 0 }) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const startAt = context.currentTime + delay;
  oscillator.type = "triangle";
  oscillator.frequency.setValueAtTime(frequency, startAt);
  oscillator.frequency.exponentialRampToValueAtTime(
    Math.max(1, endFrequency),
    startAt + duration,
  );
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(volume, startAt + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
  };
  oscillator.start(startAt);
  oscillator.stop(startAt + duration);
}
