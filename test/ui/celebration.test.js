import assert from "node:assert/strict";
import test from "node:test";
import {
  celebrateWinner,
  clearActiveWinId,
  getActiveWinId,
  playVictoryOnce,
} from "../../src/ui/celebration.js";

function makeStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test("the active win id survives refresh and changes after a rematch", () => {
  const storage = makeStorage();
  const firstWinId = getActiveWinId("ROOM1", "seat-1", storage);

  assert.equal(getActiveWinId("ROOM1", "seat-1", storage), firstWinId);
  clearActiveWinId("ROOM1", "seat-1", storage);
  const rematchWinId = getActiveWinId("ROOM1", "seat-1", storage);
  assert.notEqual(rematchWinId, firstWinId);
});

test("winner confetti runs once and is remembered across refreshes", () => {
  const storage = makeStorage();
  const calls = [];
  const options = { storage, launchConfetti: (config) => calls.push(config) };

  assert.equal(celebrateWinner("win-once-1", options), true);
  assert.equal(celebrateWinner("win-once-1", options), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].zIndex, 10);
  assert.equal(calls[0].disableForReducedMotion, true);

  const afterRefresh = [];
  assert.equal(
    celebrateWinner("win-once-1", {
      storage,
      launchConfetti: (config) => afterRefresh.push(config),
    }),
    false,
  );
  assert.equal(afterRefresh.length, 0);
});

test("reduced motion skips confetti and records that win", () => {
  const storage = makeStorage();
  let calls = 0;
  const options = {
    storage,
    reducedMotion: true,
    launchConfetti: () => {
      calls += 1;
    },
  };

  assert.equal(celebrateWinner("win-reduced-1", options), false);
  assert.equal(celebrateWinner("win-reduced-1", { ...options, reducedMotion: false }), false);
  assert.equal(calls, 0);
});

test("the winner hears the victory sound once per win, including after refresh", () => {
  const storage = makeStorage();
  const calls = [];
  const options = {
    storage,
    soundPlayer: { play: (effect) => calls.push(effect) },
  };

  assert.equal(playVictoryOnce("victory-once-1", options), true);
  assert.equal(playVictoryOnce("victory-once-1", options), false);
  assert.deepEqual(calls, ["victory"]);

  const afterRefresh = [];
  assert.equal(
    playVictoryOnce("victory-once-1", {
      storage,
      soundPlayer: { play: (effect) => afterRefresh.push(effect) },
    }),
    false,
  );
  assert.deepEqual(afterRefresh, []);
});
