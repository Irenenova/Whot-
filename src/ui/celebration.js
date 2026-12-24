import confetti from "canvas-confetti";

const CELEBRATED_WINS_STORAGE_KEY = "whot-celebrated-wins";
const VICTORY_SOUND_WINS_STORAGE_KEY = "whot-victory-sound-wins";
const ACTIVE_WIN_PREFIX = "whot-active-win:";
const celebratedWins = new Set();
const victorySoundWins = new Set();
const activeWinIds = new Map();

export function getActiveWinId(roomCode, playerId, storage = getBrowserStorage()) {
  if (!roomCode || !playerId) {
    return null;
  }
  const key = `${ACTIVE_WIN_PREFIX}${roomCode}:${playerId}`;
  if (activeWinIds.has(key)) {
    return activeWinIds.get(key);
  }

  try {
    const savedWinId = storage?.getItem(key);
    if (savedWinId) {
      activeWinIds.set(key, savedWinId);
      return savedWinId;
    }
  } catch (error) {
    console.warn("Could not read the Whot win state:", error);
  }

  const winId = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  activeWinIds.set(key, winId);
  try {
    storage?.setItem(key, winId);
  } catch (error) {
    console.warn("Could not save the Whot win state:", error);
  }
  return winId;
}

export function clearActiveWinId(roomCode, playerId, storage = getBrowserStorage()) {
  if (!roomCode || !playerId) {
    return;
  }
  const key = `${ACTIVE_WIN_PREFIX}${roomCode}:${playerId}`;
  activeWinIds.delete(key);
  try {
    storage?.removeItem(key);
  } catch (error) {
    console.warn("Could not clear the Whot win state:", error);
  }
}

export function celebrateWinner(
  winId,
  {
    reducedMotion = false,
    storage = getBrowserStorage(),
    launchConfetti = confetti,
  } = {},
) {
  if (!winId || celebratedWins.has(winId)) {
    return false;
  }

  celebratedWins.add(winId);
  if (hasRememberedWin(winId, storage, CELEBRATED_WINS_STORAGE_KEY)) {
    return false;
  }
  rememberWin(winId, storage, CELEBRATED_WINS_STORAGE_KEY);
  if (reducedMotion) {
    return false;
  }

  launchConfetti({
    particleCount: 85,
    spread: 68,
    startVelocity: 32,
    decay: 0.91,
    gravity: 0.9,
    ticks: 120,
    origin: { x: 0.5, y: 0.62 },
    zIndex: 10,
    disableForReducedMotion: true,
  });
  return true;
}

export function playVictoryOnce(
  winId,
  { storage = getBrowserStorage(), soundPlayer } = {},
) {
  if (
    !winId ||
    victorySoundWins.has(winId) ||
    hasRememberedWin(winId, storage, VICTORY_SOUND_WINS_STORAGE_KEY)
  ) {
    return false;
  }
  victorySoundWins.add(winId);
  rememberWin(winId, storage, VICTORY_SOUND_WINS_STORAGE_KEY);
  soundPlayer?.play("victory");
  return true;
}

function hasRememberedWin(winId, storage, key) {
  try {
    const wins = JSON.parse(storage?.getItem(key) ?? "[]");
    return Array.isArray(wins) && wins.includes(winId);
  } catch {
    return false;
  }
}

function rememberWin(winId, storage, key) {
  try {
    const saved = JSON.parse(storage?.getItem(key) ?? "[]");
    const wins = Array.isArray(saved) ? saved : [];
    storage?.setItem(key, JSON.stringify([...new Set([...wins, winId])]));
  } catch {
    return;
  }
}

function getBrowserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
