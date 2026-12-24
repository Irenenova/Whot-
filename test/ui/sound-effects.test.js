import assert from "node:assert/strict";
import test from "node:test";
import {
  createSoundPlayer,
  readSoundMuted,
  saveSoundMuted,
  SOUND_MUTED_STORAGE_KEY,
} from "../../src/ui/sound-effects.js";

class FakeAudioParam {
  setValueAtTime() {}
  exponentialRampToValueAtTime() {}
}

class FakeAudioNode {
  constructor() {
    this.frequency = new FakeAudioParam();
    this.Q = new FakeAudioParam();
    this.gain = new FakeAudioParam();
    this.connected = [];
  }

  connect(node) {
    this.connected.push(node);
  }

  disconnect() {}
  start() {}
  stop() {}
}

class FakeAudioContext {
  constructor() {
    this.state = "suspended";
    this.currentTime = 0;
    this.sampleRate = 8_000;
    this.destination = new FakeAudioNode();
    this.buffersCreated = 0;
    this.oscillatorsCreated = 0;
  }

  resume() {
    this.state = "running";
    return Promise.resolve();
  }

  createBuffer(_channels, length) {
    this.buffersCreated += 1;
    const samples = new Float32Array(length);
    return { getChannelData: () => samples };
  }

  createBufferSource() {
    return new FakeAudioNode();
  }

  createBiquadFilter() {
    return new FakeAudioNode();
  }

  createGain() {
    return new FakeAudioNode();
  }

  createOscillator() {
    this.oscillatorsCreated += 1;
    return new FakeAudioNode();
  }
}

test("sound waits for the first tap, plays synthesized effects, and respects mute", () => {
  const context = new FakeAudioContext();
  let contextRequests = 0;
  const sound = createSoundPlayer({
    getAudioContext: () => {
      contextRequests += 1;
      return context;
    },
  });

  sound.play("play");
  assert.equal(contextRequests, 0);

  sound.unlock();
  sound.play("play");
  sound.play("draw");
  sound.play("victory");
  assert.equal(contextRequests, 1);
  assert.equal(context.buffersCreated, 1);
  assert.equal(context.oscillatorsCreated, 4);

  sound.setMuted(true);
  sound.play("draw");
  assert.equal(context.oscillatorsCreated, 4);
});

test("sound mute preference can be saved and restored", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };

  assert.equal(readSoundMuted(storage), false);
  assert.equal(saveSoundMuted(true, storage), true);
  assert.equal(values.get(SOUND_MUTED_STORAGE_KEY), "true");
  assert.equal(readSoundMuted(storage), true);
  assert.equal(saveSoundMuted(false, storage), true);
  assert.equal(readSoundMuted(storage), false);
});
