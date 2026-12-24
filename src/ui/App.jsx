import { useEffect, useLayoutEffect, useRef, useState } from "react";
import confetti from "canvas-confetti";
import { motion } from "motion/react";
import { io } from "socket.io-client";
import { SHAPES } from "../game/rules.js";
import {
  celebrateWinner,
  clearActiveWinId,
  getActiveWinId,
  playVictoryOnce,
} from "./celebration.js";
import {
  createSoundPlayer,
  readSoundMuted,
  saveSoundMuted,
} from "./sound-effects.js";
import { resolveTheme, THEME_STORAGE_KEY } from "./theme.js";

const PLAYER_TOKEN_KEY = "whot-player-seat";

const SPECIAL_CARDS = {
  1: "Hold On",
  2: "Pick Two",
  5: "Pick Three",
  8: "Suspension",
  14: "General Market",
  20: "Whot",
};

function readRoomCode() {
  const url = new URL(window.location.href);
  const queryCode = url.searchParams.get("room");
  const pathCode = window.location.pathname.match(/^\/room\/([a-z0-9]+)$/i)?.[1];
  return (queryCode || pathCode || "").toUpperCase();
}

function readPlayerToken() {
  try {
    const saved = JSON.parse(localStorage.getItem(PLAYER_TOKEN_KEY));
    if (
      typeof saved?.roomCode === "string" &&
      typeof saved?.playerId === "string"
    ) {
      return saved;
    }
  } catch {
    localStorage.removeItem(PLAYER_TOKEN_KEY);
  }
  return null;
}

function getInitialTheme() {
  let savedTheme = null;
  try {
    savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    savedTheme = null;
  }
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  return resolveTheme(savedTheme, Boolean(prefersDark));
}

function connectSocket(socket) {
  if (socket.connected) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const onConnect = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("No connection to the game server. Check your internet and try again."));
    };
    const cleanup = () => {
      socket.off("connect", onConnect);
      socket.off("connect_error", onError);
    };

    socket.once("connect", onConnect);
    socket.once("connect_error", onError);
    socket.connect();
  });
}

function emitRequest(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.timeout(8000).emit(event, payload, (timeoutError, response) => {
      if (timeoutError) {
        reject(new Error("No connection to the game server. Check your internet and try again."));
        return;
      }
      if (!response?.ok) {
        const error = new Error(
          response?.error?.message || "Something went wrong. Please try again.",
        );
        error.code = response?.error?.code;
        reject(error);
        return;
      }
      resolve(response);
    });
  });
}

function CardShape({ shape, small = false }) {
  const common = {
    className: small ? "shape-icon shape-icon-small" : "shape-icon",
    viewBox: "0 0 40 40",
    "aria-hidden": true,
  };

  if (shape === "circle") {
    return <svg {...common}><circle cx="20" cy="20" r="13" /></svg>;
  }
  if (shape === "triangle") {
    return <svg {...common}><polygon points="20,5 35,33 5,33" /></svg>;
  }
  if (shape === "cross") {
    return <svg {...common}><path d="M16 5h8v11h11v8H24v11h-8V24H5v-8h11z" /></svg>;
  }
  if (shape === "square") {
    return <svg {...common}><rect x="7" y="7" width="26" height="26" rx="2" /></svg>;
  }
  if (shape === "star") {
    return <svg {...common}><polygon points="20,3 24.5,14.5 37,15 27.5,23 30.5,36 20,28.5 9.5,36 12.5,23 3,15 15.5,14.5" /></svg>;
  }
  return <span className="whot-mark">W</span>;
}

function CardFace({ card }) {
  const special = SPECIAL_CARDS[card.number];
  const shapeLabel = card.shape === "whot" ? "Whot" : card.shape;

  return (
    <>
      <span className="card-number">{card.number}</span>
      <CardShape shape={card.shape} />
      <span className="card-caption">{special || shapeLabel}</span>
    </>
  );
}

function WhotCard({ card, playable, onClick, style }) {
  const special = SPECIAL_CARDS[card.number];
  const shapeLabel = card.shape === "whot" ? "Whot" : card.shape;

  return (
    <button
      className={`playing-card ${card.shape} ${playable ? "playable" : ""}`}
      type="button"
      disabled={!playable}
      onClick={onClick}
      data-card-id={card.id}
      style={style}
      aria-label={`${card.number} ${shapeLabel}${special ? `, ${special}` : ""}`}
    >
      <CardFace card={card} />
    </button>
  );
}

function CardFlight({
  step,
  fromRect,
  toRect,
  targetRef,
  targetCardId,
  targetBackIndex,
  soundPlayer,
  onComplete,
}) {
  const [measuredTargetRect, setMeasuredTargetRect] = useState(null);
  const finishedRef = useRef(false);
  useEffect(() => {
    soundPlayer.play(step.type === "play" ? "play" : "draw");
  }, [soundPlayer, step]);

  useLayoutEffect(() => {
    const root = targetRef?.current;
    if (step.type === "draw" && step.recipientIsYou && root) {
      root.scrollLeft = root.scrollWidth;
    }
    const target = targetCardId
      ? [...(root?.querySelectorAll("[data-card-id]") ?? [])].find(
          (element) => element.dataset.cardId === targetCardId,
        )
      : step.type === "draw" && !step.recipientIsYou
        ? root?.children.item(targetBackIndex) ?? root?.lastElementChild
        : root;
    if (target) {
      setMeasuredTargetRect(measureRect(target));
    }
  }, [step, targetRef, targetCardId]);

  const fallbackRect = {
    left: window.innerWidth / 2 - 34,
    top: window.innerHeight / 2 - 50,
    width: 68,
    height: 100,
  };
  const startRect = fromRect ?? fallbackRect;
  const endRect = measuredTargetRect ?? toRect ?? fallbackRect;
  const width = Math.min(startRect.width || 68, 76);
  const height = Math.min(startRect.height || 100, 112);
  const endWidth =
    step.type === "play" ? Math.min(endRect.width || 68, 82) : width;
  const endHeight =
    step.type === "play" ? Math.min(endRect.height || 100, 120) : height;
  const from = {
    left: startRect.left + (startRect.width - width) / 2,
    top: startRect.top + (startRect.height - height) / 2,
  };
  const to = {
    left: endRect.left + (endRect.width - endWidth) / 2,
    top: endRect.top + (endRect.height - endHeight) / 2,
  };
  const flip =
    (step.type === "play" && !step.actorIsYou) ||
    (step.type === "draw" && step.recipientIsYou);
  const faceUpInitially = step.type === "play" && step.actorIsYou;
  const frontRotation = flip || faceUpInitially ? 180 : 0;
  const finishOnce = () => {
    if (!finishedRef.current) {
      finishedRef.current = true;
      onComplete();
    }
  };

  return (
    <motion.div
      className="card-flight"
      initial={{ left: from.left, top: from.top, width, height }}
      animate={{ left: to.left, top: to.top, width: endWidth, height: endHeight }}
      transition={{ duration: 0.56, ease: [0.22, 0.7, 0.25, 1] }}
      onAnimationComplete={finishOnce}
      aria-hidden="true"
    >
      <motion.div
        className="card-flight-flipper"
        initial={{ rotateY: faceUpInitially ? 180 : 0 }}
        animate={{ rotateY: frontRotation }}
        transition={{ duration: flip ? 0.48 : 0, delay: flip ? 0.08 : 0 }}
      >
        <div className="card-flight-back"><span>WHOT</span></div>
        {step.card && (
          <div className={`card-flight-front playing-card ${step.card.shape}`}>
            <CardFace card={step.card} />
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}

function measureRect(element) {
  if (!element) {
    return null;
  }
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function measureZones(refs) {
  const ownCardRects = {};
  refs.ownHand.current
    ?.querySelectorAll("[data-card-id]")
    .forEach((element) => {
      ownCardRects[element.dataset.cardId] = measureRect(element);
    });
  return {
    ownHand: measureRect(refs.ownHand.current),
    opponentHand: measureRect(refs.opponentHand.current),
    market: measureRect(refs.market.current),
    discard: measureRect(refs.discard.current),
    ownCardRects,
  };
}

export default function App() {
  const [theme, setTheme] = useState(getInitialTheme);
  const [muted, setMuted] = useState(readSoundMuted);
  const [roomCode, setRoomCode] = useState(readRoomCode);
  const [nickname, setNickname] = useState("");
  const [room, setRoom] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [copied, setCopied] = useState(false);
  const [selectedWhot, setSelectedWhot] = useState(null);
  const [lastCardNotice, setLastCardNotice] = useState(null);
  const [moveAnimation, setMoveAnimation] = useState(null);
  const [hiddenDrawnIds, setHiddenDrawnIds] = useState(() => new Set());
  const [hiddenOpponentBacks, setHiddenOpponentBacks] = useState(0);
  const [calledShapeNotice, setCalledShapeNotice] = useState(null);
  const [botThinking, setBotThinking] = useState(false);
  const [animationWait, setAnimationWait] = useState(false);
  const socketRef = useRef(null);
  const tokenRef = useRef(null);
  const allowRestoreRef = useRef(false);
  const restoreInFlightRef = useRef(false);
  const botThinkingTimerRef = useRef(null);
  const botMoveTimerRef = useRef(null);
  const botRequestInFlightRef = useRef({ thinking: false, move: false });
  const lastAnnouncementIdRef = useRef(null);
  const lastNoticeTimerRef = useRef(null);
  const animationWaitTimerRef = useRef(null);
  const calledShapeTimerRef = useRef(null);
  const animationSequenceRef = useRef(0);
  const previousAnimationRectsRef = useRef(null);
  const soundPlayerRef = useRef(null);
  if (!soundPlayerRef.current) {
    soundPlayerRef.current = createSoundPlayer();
    soundPlayerRef.current.setMuted(muted);
  }
  const zoneRefs = {
    ownHand: useRef(null),
    opponentHand: useRef(null),
    market: useRef(null),
    discard: useRef(null),
  };

  const isAnimating = Boolean(moveAnimation);

  if (!socketRef.current) {
    socketRef.current = io({
      autoConnect: false,
      path:
        import.meta.env.VITE_SOCKET_PATH ??
        (import.meta.env.DEV ? "/socket.io" : "/api/socket-io/socket.io"),
      transports: ["websocket"],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#1b201a" : "#f2eddf");
  }, [theme]);

  useEffect(() => {
    if (!room?.roomCode || room.status === "left") {
      return;
    }

    const playerId = tokenRef.current?.playerId;
    if (!room.winnerNickname) {
      clearActiveWinId(room.roomCode, playerId);
      return;
    }
    if (room.hand.length !== 0 || !playerId) {
      return;
    }

    const winId = getActiveWinId(room.roomCode, playerId);
    const reducedMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    playVictoryOnce(winId, { soundPlayer: soundPlayerRef.current });
    celebrateWinner(winId, { reducedMotion, launchConfetti: confetti });
  }, [room?.roomCode, room?.status, room?.winnerNickname, room?.hand.length]);

  useEffect(() => {
    const socket = socketRef.current;
    const savedToken = readPlayerToken();
    const inviteCode = readRoomCode();
    const shouldRestore =
      savedToken && (!inviteCode || inviteCode === savedToken.roomCode);

    tokenRef.current = shouldRestore ? savedToken : null;
    allowRestoreRef.current = Boolean(shouldRestore);

    const clearBotTimers = () => {
      window.clearTimeout(botThinkingTimerRef.current);
      window.clearTimeout(botMoveTimerRef.current);
    };
    const sendBotMove = (code) => {
      if (!socket.connected || botRequestInFlightRef.current.move) {
        return;
      }

      botRequestInFlightRef.current.move = true;
      socket.timeout(8000).emit("game:bot-move", { roomCode: code }, (error, response) => {
        botRequestInFlightRef.current.move = false;
        if ((error || !response?.ok) && socket.connected) {
          window.clearTimeout(botMoveTimerRef.current);
          botMoveTimerRef.current = window.setTimeout(
            () => sendBotMove(code),
            1000,
          );
        }
      });
    };
    const scheduleBotActions = (nextRoom) => {
      clearBotTimers();
      const moveDelay = nextRoom.botMoveMsRemaining;
      if (
        nextRoom.status !== "playing" ||
        !Number.isFinite(moveDelay)
      ) {
        return;
      }

      if (
        !nextRoom.botThinking &&
        moveDelay > 0 &&
        Number.isFinite(nextRoom.botThinkingMsRemaining)
      ) {
        botThinkingTimerRef.current = window.setTimeout(
          () => setBotThinking(true),
          Math.max(0, nextRoom.botThinkingMsRemaining),
        );
      }
      botMoveTimerRef.current = window.setTimeout(
        () => sendBotMove(nextRoom.roomCode),
        Math.max(0, moveDelay),
      );
    };
    const onState = (nextRoom) => {
      const animationRects = nextRoom.move?.steps?.length
        ? measureZones(zoneRefs)
        : null;
      previousAnimationRectsRef.current = animationRects;
      setRoom(nextRoom);
      setRoomCode(nextRoom.roomCode);
      setError("");
      setBotThinking(nextRoom.botThinking);
      scheduleBotActions(nextRoom);
      window.clearTimeout(animationWaitTimerRef.current);
      if (nextRoom.animationMsRemaining > 0) {
        setAnimationWait(true);
        animationWaitTimerRef.current = window.setTimeout(
          () => setAnimationWait(false),
          nextRoom.animationMsRemaining,
        );
      } else {
        setAnimationWait(false);
      }
      if (nextRoom.status === "left") {
        setLastCardNotice(null);
        setMoveAnimation(null);
        setHiddenDrawnIds(new Set());
        setHiddenOpponentBacks(0);
        setAnimationWait(false);
        window.clearTimeout(animationWaitTimerRef.current);
        window.clearTimeout(lastNoticeTimerRef.current);
      }
      const announcement = nextRoom.lastCardAnnouncement;
      if (
        nextRoom.status !== "left" &&
        announcement &&
        announcement.id !== lastAnnouncementIdRef.current
      ) {
        lastAnnouncementIdRef.current = announcement.id;
        setLastCardNotice(announcement);
        window.clearTimeout(lastNoticeTimerRef.current);
        lastNoticeTimerRef.current = window.setTimeout(
          () => setLastCardNotice(null),
          4500,
        );
      }
      if (nextRoom.move?.steps?.length) {
        const drawnCardIds = nextRoom.move.steps
          .filter(
            (step) =>
              step.type === "draw" && step.recipientIsYou && step.card,
          )
          .map((step) => step.card.id);
        setHiddenDrawnIds(new Set(drawnCardIds));
        setHiddenOpponentBacks(
          nextRoom.move.steps.filter(
            (step) => step.type === "draw" && !step.recipientIsYou,
          ).length,
        );
        setCalledShapeNotice(null);
        setBotThinking(false);
        setMoveAnimation({
          id: ++animationSequenceRef.current,
          steps: nextRoom.move.steps,
          index: 0,
          rects: animationRects,
        });
      }
    };
    const onConnect = () => {
      setError("");
      if (
        allowRestoreRef.current &&
        tokenRef.current &&
        !restoreInFlightRef.current
      ) {
        restoreInFlightRef.current = true;
        setRestoring(true);
        emitRequest(socket, "room:reconnect", tokenRef.current)
          .catch((restoreError) => {
            if (
              restoreError.code === "ROOM_NOT_FOUND" ||
              restoreError.code === "PLAYER_NOT_FOUND"
            ) {
              clearPlayerToken();
              allowRestoreRef.current = false;
            }
            setError(restoreError.message);
          })
          .finally(() => {
            restoreInFlightRef.current = false;
            setRestoring(false);
          });
      }
    };
    const onConnectError = () => {
      setError("No connection to the game server. Check your internet and try again.");
      setRestoring(false);
      setBusy(false);
    };
    const onRoomError = (roomError) => {
      setError(roomError?.message || "The game ran into a problem. Please try again.");
    };
    const onDisconnect = () => {
      clearBotTimers();
      botRequestInFlightRef.current = { thinking: false, move: false };
      setMoveAnimation(null);
      setHiddenDrawnIds(new Set());
      setHiddenOpponentBacks(0);
      setCalledShapeNotice(null);
      setAnimationWait(false);
      window.clearTimeout(animationWaitTimerRef.current);
      if (tokenRef.current) {
        setError("Connection lost. Reconnecting to your game...");
      }
    };

    socket.on("room:state", onState);
    socket.on("connect", onConnect);
    socket.on("connect_error", onConnectError);
    socket.on("disconnect", onDisconnect);
    socket.on("room:error", onRoomError);

    if (shouldRestore) {
      setRestoring(true);
      socket.connect();
    }

    return () => {
      socket.off("room:state", onState);
      socket.off("connect", onConnect);
      socket.off("connect_error", onConnectError);
      socket.off("disconnect", onDisconnect);
      socket.off("room:error", onRoomError);
      socket.disconnect();
      clearBotTimers();
      window.clearTimeout(lastNoticeTimerRef.current);
      window.clearTimeout(calledShapeTimerRef.current);
      window.clearTimeout(animationWaitTimerRef.current);
    };
  }, []);

  function clearPlayerToken() {
    localStorage.removeItem(PLAYER_TOKEN_KEY);
    tokenRef.current = null;
  }

  function savePlayerToken(token) {
    localStorage.setItem(PLAYER_TOKEN_KEY, JSON.stringify(token));
    tokenRef.current = token;
    allowRestoreRef.current = true;
  }

  function toggleTheme() {
    const nextTheme = theme === "dark" ? "light" : "dark";
    setTheme(nextTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      setError("Theme changed, but this browser could not save the preference.");
    }
  }

  function toggleMute() {
    const nextMuted = !muted;
    setMuted(nextMuted);
    soundPlayerRef.current.setMuted(nextMuted);
    if (!saveSoundMuted(nextMuted)) {
      setError("Sound setting changed, but this browser could not save the preference.");
    }
  }

  function unlockSound() {
    soundPlayerRef.current.unlock();
  }

  async function enterRoom(eventName) {
    setError("");
    setBusy(true);
    allowRestoreRef.current = false;
    try {
      await connectSocket(socketRef.current);
      const response = await emitRequest(socketRef.current, eventName, {
        nickname,
        roomCode,
      });
      const token = {
        roomCode: response.roomCode,
        playerId: response.playerId,
      };
      savePlayerToken(token);
      setRoomCode(response.roomCode);
      updateInviteUrl(response.roomCode);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function gameAction(eventName, payload = {}) {
    setError("");
    setBusy(true);
    try {
      await emitRequest(socketRef.current, eventName, {
        roomCode: room?.roomCode,
        ...payload,
      });
      setSelectedWhot(null);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function leaveRoom(confirmFirst = true) {
    if (confirmFirst && !window.confirm("Leave this game?")) {
      return;
    }

    setError("");
    setBusy(true);
    try {
      await emitRequest(socketRef.current, "room:leave", {
        roomCode: room?.roomCode,
      });
      clearActiveWinId(room?.roomCode, tokenRef.current?.playerId);
      clearPlayerToken();
      allowRestoreRef.current = false;
      setRoom(null);
      setRoomCode("");
      setSelectedWhot(null);
      setLastCardNotice(null);
      setMoveAnimation(null);
      setHiddenDrawnIds(new Set());
      setHiddenOpponentBacks(0);
      setCalledShapeNotice(null);
      setAnimationWait(false);
      lastAnnouncementIdRef.current = null;
      window.clearTimeout(lastNoticeTimerRef.current);
      window.clearTimeout(animationWaitTimerRef.current);
      const url = new URL(window.location.href);
      url.searchParams.delete("room");
      if (/^\/room\/[a-z0-9]+$/i.test(url.pathname)) {
        url.pathname = "/";
      }
      window.history.replaceState({}, "", url);
      socketRef.current.disconnect();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function updateInviteUrl(code) {
    const url = new URL(window.location.href);
    url.searchParams.set("room", code);
    window.history.replaceState({}, "", url);
  }

  async function copyInviteLink() {
    const url = new URL(window.location.href);
    url.searchParams.set("room", room?.roomCode || roomCode);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy the link. You can select and copy it below.");
    }
  }

  function shareOnWhatsApp() {
    const url = new URL(window.location.href);
    url.searchParams.set("room", room?.roomCode || roomCode);
    const message = encodeURIComponent(`Join my Whot game: ${url.toString()}`);
    window.open(`https://wa.me/?text=${message}`, "_blank", "noopener,noreferrer");
  }

  const ownPlayer = room?.players.find((player) => player.isYou);
  const opponent = room?.players.find((player) => !player.isYou);
  const opponentCardCount = opponent?.cardCount ?? 0;
  const isMyTurn =
    room?.yourTurn &&
    !room.paused &&
    !room.winnerNickname &&
    !busy &&
    !isAnimating &&
    !animationWait;
  const currentAnimationStep =
    moveAnimation?.steps[moveAnimation.index] ?? null;
  const whotIsInFlight =
    currentAnimationStep?.type === "play" &&
    currentAnimationStep.card.number === 20;
  const flightFromRect = currentAnimationStep
    ? currentAnimationStep.type === "play"
      ? currentAnimationStep.actorIsYou
        ? moveAnimation.rects?.ownCardRects[currentAnimationStep.card.id] ??
          moveAnimation.rects?.ownHand
        : moveAnimation.rects?.opponentHand
      : moveAnimation.rects?.market
    : null;
  const flightToRect = currentAnimationStep
    ? currentAnimationStep.type === "play"
      ? moveAnimation.rects?.discard
      : currentAnimationStep.recipientIsYou
        ? moveAnimation.rects?.ownHand
        : moveAnimation.rects?.opponentHand
    : null;
  const flightTargetRef = currentAnimationStep
    ? currentAnimationStep.type === "play"
      ? zoneRefs.discard
      : currentAnimationStep.recipientIsYou
        ? zoneRefs.ownHand
        : zoneRefs.opponentHand
    : null;
  const flightTargetCardId =
    currentAnimationStep?.type === "draw" && currentAnimationStep.recipientIsYou
      ? currentAnimationStep.card?.id
      : null;
  const opponentDrawCount =
    moveAnimation?.steps.filter(
      (step) => step.type === "draw" && !step.recipientIsYou,
    ).length ?? 0;
  const priorOpponentDrawCount =
    moveAnimation?.steps
      .slice(0, moveAnimation.index)
      .filter((step) => step.type === "draw" && !step.recipientIsYou).length ?? 0;
  const flightTargetBackIndex =
    currentAnimationStep?.type === "draw" && !currentAnimationStep.recipientIsYou
      ? opponentCardCount - opponentDrawCount + priorOpponentDrawCount
      : null;
  const playableCards = room?.hand.filter((card) => {
    if (!isMyTurn) return false;
    if (room.pendingPenalty) return card.number === room.pendingPenalty.number;
    return (
      card.number === 20 ||
      card.shape === room.activeShape ||
      card.number === room.topCard?.number
    );
  }) ?? [];
  const playableIds = new Set(playableCards.map((card) => card.id));
  const inviteUrl = room
    ? `${window.location.origin}${window.location.pathname}?room=${room.roomCode}`
    : "";

  function finishAnimationStep() {
    if (!moveAnimation) {
      return;
    }
    const step = moveAnimation.steps[moveAnimation.index];
    if (step.type === "draw") {
      if (step.recipientIsYou && step.card) {
        setHiddenDrawnIds((previous) => {
          const next = new Set(previous);
          next.delete(step.card.id);
          return next;
        });
      } else {
        setHiddenOpponentBacks((count) => Math.max(0, count - 1));
      }
    }
    if (step.type === "play" && step.calledShape) {
      setCalledShapeNotice(step.calledShape);
      window.clearTimeout(calledShapeTimerRef.current);
      calledShapeTimerRef.current = window.setTimeout(
        () => setCalledShapeNotice(null),
        2600,
      );
    }

    const nextIndex = moveAnimation.index + 1;
    if (nextIndex >= moveAnimation.steps.length) {
      setMoveAnimation(null);
      setHiddenDrawnIds(new Set());
      setHiddenOpponentBacks(0);
    } else {
      setMoveAnimation({ ...moveAnimation, index: nextIndex });
    }
  }

  if (restoring && !room) {
    return (
      <main className="page-shell centered" onClickCapture={unlockSound}>
        <header className="site-header">
          <Brand />
          <div className="header-actions">
            <SoundToggle muted={muted} onToggle={toggleMute} />
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
          </div>
        </header>
        <p className="loading-message">Restoring your seat...</p>
        {error && <p className="error-message">{error}</p>}
      </main>
    );
  }

  return (
    <main className="page-shell" onClickCapture={unlockSound}>
      <header className="site-header">
        <Brand />
        <div className="header-actions">
          {room && room.status !== "left" && (
            <button
              className="leave-room-button"
              type="button"
              disabled={busy}
              onClick={() => leaveRoom(true)}
            >
              Leave room
            </button>
          )}
          <SoundToggle muted={muted} onToggle={toggleMute} />
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
        </div>
      </header>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {room && lastCardNotice && (
        <div className="last-card-banner" role="status" aria-live="polite">
          {lastCardNotice.nickname} is on last card!
        </div>
      )}

      {!room ? (
        <section className="welcome-panel">
          <div className="eyebrow">NO SIGNUP. JUST YOU TWO.</div>
          <h1>Good friends.<br /><span>Good Whot.</span></h1>
          <p className="intro-copy">
            Start a game, send your friend the link, and get straight to it.
          </p>

          <form
            className="entry-form"
            onSubmit={(event) => {
              event.preventDefault();
              enterRoom("room:create");
            }}
          >
            <label htmlFor="nickname">Your nickname</label>
            <input
              id="nickname"
              maxLength={20}
              autoComplete="nickname"
              placeholder="What should we call you?"
              value={nickname}
              onChange={(event) => setNickname(event.target.value)}
              required
            />
            <button className="primary-button" disabled={busy || !nickname.trim()}>
              {busy ? "Creating..." : "Create game"}
            </button>
          </form>

          <form
            className="join-code-form"
            onSubmit={(event) => {
              event.preventDefault();
              enterRoom("room:join");
            }}
          >
            <label htmlFor="room-code">Join with room code</label>
            <p>Enter the code your friend shared with you.</p>
            <input
              id="room-code"
              autoCapitalize="characters"
              autoComplete="off"
              placeholder="Enter room code"
              value={roomCode}
              onChange={(event) => setRoomCode(event.target.value.toUpperCase())}
              required
            />
            <button
              className="secondary-button"
              disabled={busy || !nickname.trim() || !roomCode.trim()}
            >
              {busy ? "Joining..." : "Join game"}
            </button>
          </form>
          <div className="bot-option">
            <span>Just you for now?</span>
            <button
              className="secondary-button bot-button"
              type="button"
              disabled={busy || !nickname.trim()}
              onClick={() => enterRoom("room:create-bot")}
            >
              Play with bot
            </button>
          </div>
        </section>
      ) : room.status === "waiting" ? (
        <section className="waiting-panel">
          <div className="eyebrow">YOUR ROOM IS READY</div>
          <h1>Invite your<br /><span>friend to play.</span></h1>
          <div className="room-code-card">
            <span>ROOM CODE</span>
            <strong>{room.roomCode}</strong>
          </div>
          <div className="share-actions">
            <button className="primary-button" onClick={copyInviteLink}>
              {copied ? "Link copied!" : "Copy invite link"}
            </button>
            <button className="secondary-button" onClick={shareOnWhatsApp}>
              Share on WhatsApp
            </button>
          </div>
          <label className="link-label" htmlFor="invite-link">Or copy this link</label>
          <input id="invite-link" className="invite-link-input" readOnly value={inviteUrl} />
          <div className="waiting-note">
            <span className="pulse-dot" />
            Waiting for your friend to join...
          </div>
        </section>
      ) : room.status === "left" ? (
        <section className="left-room-panel">
          <div className="eyebrow">GAME ENDED</div>
          <h1>{room.leftPlayerNickname} left the game</h1>
          <p className="intro-copy">
            This room is closed. You can head back home and start another game.
          </p>
          <button
            className="primary-button"
            type="button"
            disabled={busy}
            onClick={() => leaveRoom(false)}
          >
            Go home
          </button>
        </section>
      ) : (
        <section className="game-shell">
          <div className="game-topbar">
            <div className="room-tag">ROOM <strong>{room.roomCode}</strong></div>
            <div className="game-status">
              {room.paused
                ? "Paused"
                : room.winnerNickname
                  ? "Game over"
                  : room.yourTurn
                    ? "Your turn"
                    : "Opponent's turn"}
            </div>
          </div>

          <div className="opponent-zone">
            <div className={`player-chip opponent-chip ${!room.yourTurn && !room.winnerNickname ? "active-player" : ""}`}>
              <span className="avatar">{opponent?.nickname?.slice(0, 1).toUpperCase() || "?"}</span>
              <span className="player-info">
                <strong>{opponent?.nickname || "Friend"}</strong>
                <small>{opponentCardCount} cards</small>
              </span>
            </div>
            <div
              className="opponent-hand"
              ref={zoneRefs.opponentHand}
              style={{
                width: `min(100%, ${Math.max(42, 42 + (opponentCardCount - 1) * 18)}px)`,
              }}
              aria-label={`Opponent hand, ${opponentCardCount} cards`}
            >
              {Array.from({ length: opponentCardCount }, (_, index) => {
                const position =
                  opponentCardCount > 1 ? index / (opponentCardCount - 1) : 0;
                return (
                  <div
                    className="card-back"
                    key={index}
                    style={{
                      left: `${position * 100}%`,
                      transform: `translateX(${-position * 42}px)`,
                      zIndex: index + 1,
                      visibility:
                        index >= opponentCardCount - hiddenOpponentBacks
                          ? "hidden"
                          : "visible",
                    }}
                    aria-hidden="true"
                  />
                );
              })}
            </div>
          </div>

          <div className="table-area">
            {room.paused && (
              <div className="pause-message" role="status">
                <span className="pulse-dot" />
                Opponent reconnecting...
              </div>
            )}
            {room.winnerNickname && (
              <div className="winner-message" role="status">
                <strong>{room.winnerNickname} wins</strong>
                <span>{room.winMessage}</span>
                <button
                  className="primary-button rematch-button"
                  disabled={
                    busy ||
                    isAnimating ||
                    animationWait ||
                    room.youRequestedRematch ||
                    room.paused
                  }
                  onClick={() => gameAction("game:rematch")}
                >
                  Rematch
                </button>
                {room.youRequestedRematch && (
                  <small>Waiting for your friend to rematch...</small>
                )}
                {room.rematchVotes > 0 &&
                  !room.youRequestedRematch &&
                  !opponent?.isBot && (
                    <small>Your friend wants a rematch.</small>
                )}
              </div>
            )}
            <div className="table-center">
              <div className="market-stack">
                <button
                  className="market-card"
                  ref={zoneRefs.market}
                  disabled={!isMyTurn || Boolean(room.pendingPenalty)}
                  onClick={() => gameAction("game:draw")}
                  aria-label={`Draw a card; ${room.marketCount} cards in market`}
                >
                  <span>WHOT</span>
                  <small>DRAW</small>
                </button>
                <span className="market-count">{room.marketCount} in market</span>
              </div>
              <div className="discard-card-wrap">
                <span
                  className={`active-shape-label ${whotIsInFlight ? "shape-waiting" : ""}`}
                  aria-live="polite"
                >
                  {calledShapeNotice
                    ? `Shape called: ${calledShapeNotice}`
                    : room.activeShape === "whot"
                      ? "Choose a shape"
                      : room.activeShape}
                </span>
                {room.topCard && (
                  <div
                    className="played-pile-anchor"
                    ref={zoneRefs.discard}
                    style={{
                      visibility:
                        currentAnimationStep?.type === "play" ? "hidden" : "visible",
                    }}
                  >
                    <WhotCard card={room.topCard} playable={false} onClick={() => {}} />
                  </div>
                )}
              </div>
            </div>
            {room.pendingPenalty && (
              <div className="penalty-notice">
                Pick {room.pendingPenalty.amount} cards or defend with a {room.pendingPenalty.number}.
                {isMyTurn && (
                  <button
                    className="penalty-button"
                    disabled={!isMyTurn}
                    onClick={() => gameAction("game:take-penalty")}
                  >
                    Take {room.pendingPenalty.amount}
                  </button>
                )}
              </div>
            )}
            {opponent?.isBot && !room.yourTurn && botThinking && !room.paused && (
              <div className="bot-thinking" role="status" aria-live="polite">
                <span className="pulse-dot" />
                Bot is thinking...
              </div>
            )}
            {!room.pendingPenalty && !room.winnerNickname && (
              <div className="turn-message">
                {animationWait && !isAnimating
                  ? "Cards are still moving..."
                  : room.yourTurn
                    ? "Play a matching card or draw one."
                    : opponent?.isBot
                      ? "Waiting for the bot..."
                      : `Waiting for ${opponent?.nickname || "your friend"}...`}
              </div>
            )}
          </div>

          <div className="own-zone">
            <div className={`player-chip self-chip ${room.yourTurn && !room.winnerNickname ? "active-player" : ""}`}>
              <span className="avatar">{ownPlayer?.nickname?.slice(0, 1).toUpperCase() || "?"}</span>
              <span className="player-info">
                <strong>{ownPlayer?.nickname || "You"}</strong>
                <small>Your hand · {room.hand.length} cards</small>
              </span>
            </div>
            <div className="hand-cards" ref={zoneRefs.ownHand}>
            {room.hand.map((card) => (
              <WhotCard
                key={card.id}
                card={card}
                playable={playableIds.has(card.id) && !busy && !isAnimating}
                style={
                  hiddenDrawnIds.has(card.id)
                    ? { visibility: "hidden" }
                    : undefined
                }
                onClick={() => {
                  if (card.number === 20) {
                    setSelectedWhot(card.id);
                  } else {
                    gameAction("game:play", { cardId: card.id });
                  }
                }}
              />
            ))}
            {room.hand.length === 0 && room.winnerNickname && (
              <span className="empty-hand">Your hand is empty.</span>
            )}
            </div>
          </div>

          {selectedWhot && (
            <div className="modal-backdrop" role="presentation">
              <section className="shape-dialog" role="dialog" aria-modal="true" aria-labelledby="shape-title">
                <button
                  className="dialog-close"
                  aria-label="Close"
                  onClick={() => setSelectedWhot(null)}
                >
                  ×
                </button>
                <div className="eyebrow">WHOT CARD</div>
                <h2 id="shape-title">Call a shape</h2>
                <p>Choose the shape your friend has to follow.</p>
                <div className="shape-options">
                  {SHAPES.map((shape) => (
                    <button
                      key={shape}
                      className={`shape-option ${shape}`}
                      disabled={busy || isAnimating || animationWait}
                      onClick={() => gameAction("game:play", {
                        cardId: selectedWhot,
                        declaredShape: shape,
                      })}
                    >
                      <CardShape shape={shape} />
                      <span>{shape}</span>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          )}
        </section>
      )}
      {moveAnimation && currentAnimationStep && (
        <CardFlight
          key={`${moveAnimation.id}-${moveAnimation.index}`}
          step={currentAnimationStep}
          fromRect={flightFromRect}
          toRect={flightToRect}
          targetRef={flightTargetRef}
          targetCardId={flightTargetCardId}
          targetBackIndex={flightTargetBackIndex}
          soundPlayer={soundPlayerRef.current}
          onComplete={finishAnimationStep}
        />
      )}
      <footer className="site-footer">Made for Whot.</footer>
    </main>
  );
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">W</span>
      <span>WHOT<span className="brand-dot">.</span></span>
    </div>
  );
}

function ThemeToggle({ theme, onToggle }) {
  const label = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      className="theme-toggle"
      type="button"
      onClick={onToggle}
      aria-label={label}
      title={label}
    >
      {theme === "dark" ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.2 15.1A8.5 8.5 0 0 1 8.9 3.8 8.7 8.7 0 1 0 20.2 15.1Z" />
        </svg>
      )}
      <span>{theme === "dark" ? "Light" : "Dark"}</span>
    </button>
  );
}

function SoundToggle({ muted, onToggle }) {
  const label = muted ? "Unmute sound" : "Mute sound";
  return (
    <button
      className="theme-toggle sound-toggle"
      type="button"
      onClick={onToggle}
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 10v4h4l5 4V6l-5 4H4Z" />
        {muted ? (
          <path d="m17 9 5 6m0-6-5 6" />
        ) : (
          <>
            <path d="M16 9a5 5 0 0 1 0 6" />
            <path d="M18.5 6.5a9 9 0 0 1 0 11" />
          </>
        )}
      </svg>
    </button>
  );
}
