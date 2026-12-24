import { randomInt, randomUUID } from "node:crypto";
import {
  createGame,
  drawCard,
  playCard,
  RuleError,
  takePenalty,
} from "../game/rules.js";
import { chooseBotMove } from "../game/bot.js";

const CODE_CHARACTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const WINNER_MESSAGES = [
  "get in joorrr",
  "W's in the chat",
  "let's gooo",
];
export const LOSER_MESSAGES = [
  "Dohh, try again next time",
  "Seems like u lost",
  "Tuff",
];

export class RoomError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RoomError";
    this.code = code;
  }
}

export class RoomManager {
  constructor({
    emptyRoomTtl = 10 * 60 * 1000,
    createId = randomUUID,
    createCode = makeRoomCode,
    chooseWinnerMessage = () =>
      WINNER_MESSAGES[randomInt(WINNER_MESSAGES.length)],
    chooseLoserMessage = () =>
      LOSER_MESSAGES[randomInt(LOSER_MESSAGES.length)],
    now = Date.now,
  } = {}) {
    this.rooms = new Map();
    this.emptyRoomTtl = emptyRoomTtl;
    this.createId = createId;
    this.createCode = createCode;
    this.chooseWinnerMessage = chooseWinnerMessage;
    this.chooseLoserMessage = chooseLoserMessage;
    this.now = now;
  }

  createRoom(nickname, socketId) {
    const cleanNickname = validateNickname(nickname);
    let code;

    for (let attempt = 0; attempt < 10; attempt += 1) {
      code = this.createCode();
      if (!this.rooms.has(code)) {
        break;
      }
      code = undefined;
    }

    if (!code) {
      throw new RoomError("ROOM_CREATION_FAILED", "Could not create a room. Try again.");
    }

    const player = this.makePlayer(cleanNickname, socketId);
    const room = {
      code,
      players: [player],
      status: "waiting",
      game: null,
      rematchVotes: new Set(),
      lastCardAnnouncement: null,
      announcementSequence: 0,
      winnerMessage: null,
      loserMessage: null,
      leftPlayerNickname: null,
      animationLockUntil: 0,
      botDueAt: null,
      botThinkingAt: null,
      emptyRoomExpiresAt: null,
      revision: 0,
    };

    this.rooms.set(code, room);
    return { room, playerId: player.id };
  }

  createBotRoom(nickname, socketId) {
    const { room, playerId } = this.createRoom(nickname, socketId);
    const bot = {
      id: this.createId(),
      nickname: "Whot Bot",
      socketId: null,
      connected: true,
      isBot: true,
    };
    room.players.push(bot);
    room.isBotGame = true;
    room.game = createGame(room.players.map((player) => player.id));
    room.lastCardAnnouncement = null;
    room.announcementSequence = 0;
    room.winnerMessage = null;
    room.loserMessage = null;
    room.status = "playing";
    return { room, playerId };
  }

  joinRoom(roomCode, nickname, socketId) {
    const room = this.requireRoom(roomCode);
    if (room.players.length >= 2) {
      throw new RoomError("ROOM_FULL", "This game already has two players.");
    }

    const cleanNickname = validateNickname(nickname);
    const player = this.makePlayer(cleanNickname, socketId);
    this.clearExpiry(room);
    room.players.push(player);
    room.game = createGame(room.players.map((roomPlayer) => roomPlayer.id));
    room.rematchVotes.clear();
    room.lastCardAnnouncement = null;
    room.announcementSequence = 0;
    room.winnerMessage = null;
    room.loserMessage = null;
    room.leftPlayerNickname = null;
    room.status = "playing";
    return { room, playerId: player.id };
  }

  reconnectRoom(roomCode, playerId, socketId) {
    const room = this.requireRoom(roomCode);
    const player = room.players.find(
      (roomPlayer) => roomPlayer.id === playerId && !roomPlayer.exited,
    );
    if (!player) {
      throw new RoomError("PLAYER_NOT_FOUND", "That player seat was not found.");
    }

    const replacedSocketId = player.socketId;
    this.clearExpiry(room);
    player.socketId = socketId;
    player.connected = true;
    return { room, playerId: player.id, replacedSocketId };
  }

  playCard(roomCode, socketId, cardId, declaredShape) {
    const { room, player } = this.requireActionSeat(roomCode, socketId);
    this.assertAnimationFinished(room, player);
    const cardsBefore = room.game.players.find(
      (gamePlayer) => gamePlayer.id === player.id,
    ).hand.length;
    try {
      room.game = playCard(room.game, player.id, cardId, declaredShape);
    } catch (error) {
      throw asInvalidMove(error);
    }
    this.recordGameAnnouncements(room, player, cardsBefore);
    return room;
  }

  drawCard(roomCode, socketId) {
    const { room, player } = this.requireActionSeat(roomCode, socketId);
    this.assertAnimationFinished(room, player);
    try {
      room.game = drawCard(room.game, player.id);
    } catch (error) {
      throw asInvalidMove(error);
    }
    return room;
  }

  takePenalty(roomCode, socketId) {
    const { room, player } = this.requireActionSeat(roomCode, socketId);
    this.assertAnimationFinished(room, player);
    try {
      room.game = takePenalty(room.game, player.id);
    } catch (error) {
      throw asInvalidMove(error);
    }
    return room;
  }

  leaveRoom(roomCode, socketId) {
    const room = this.requireRoom(roomCode);
    const player = room.players.find(
      (roomPlayer) =>
        roomPlayer.socketId === socketId &&
        roomPlayer.connected &&
        !roomPlayer.isBot,
    );
    if (!player) {
      throw new RoomError("PLAYER_NOT_CONNECTED", "Reconnect to leave this game.");
    }

    player.socketId = null;
    player.connected = false;
    player.exited = true;
    if (room.status === "waiting") {
      this.clearExpiry(room);
      this.rooms.delete(room.code);
    } else {
      room.status = "left";
      room.leftPlayerNickname = player.nickname;
      if (!hasConnectedHumanPlayers(room)) {
        this.scheduleExpiry(room);
      }
    }
    return { room, playerId: player.id };
  }

  playBotTurn(roomCode) {
    const room = this.requireRoom(roomCode);
    const bot = room.players.find((player) => player.isBot);
    if (
      !bot ||
      room.status !== "playing" ||
      room.players.some((player) => !player.connected) ||
      room.game.winnerId ||
      room.game.players[room.game.currentPlayerIndex].id !== bot.id
    ) {
      return null;
    }

    const opponent = room.players.find((player) => player.id !== bot.id);
    const botHand = room.game.players.find(
      (player) => player.id === bot.id,
    ).hand;
    const cardsBefore = botHand.length;
    const move = chooseBotMove({
      hand: botHand,
      topCard: room.game.discardPile[room.game.discardPile.length - 1],
      activeShape: room.game.activeShape,
      pendingPenalty: room.game.pendingPenalty,
      opponentCardCount: room.game.players.find(
        (player) => player.id === opponent.id,
      ).hand.length,
    });

    if (move.type === "play") {
      room.game = playCard(
        room.game,
        bot.id,
        move.cardId,
        move.declaredShape,
      );
    } else if (move.type === "take-penalty") {
      room.game = takePenalty(room.game, bot.id);
    } else {
      room.game = drawCard(room.game, bot.id);
    }
    room.botDueAt = null;
    room.botThinkingAt = null;
    this.recordGameAnnouncements(room, bot, cardsBefore);
    return room;
  }

  requestRematch(roomCode, socketId) {
    const { room, player } = this.requireActionSeat(roomCode, socketId);
    if (!room.game.winnerId) {
      throw new RoomError("GAME_NOT_OVER", "Finish the game before requesting a rematch.");
    }
    room.rematchVotes.add(player.id);
    if (room.isBotGame || room.rematchVotes.size === 2) {
      room.game = createGame(room.players.map((roomPlayer) => roomPlayer.id));
      room.rematchVotes.clear();
      room.lastCardAnnouncement = null;
      room.winnerMessage = null;
      room.loserMessage = null;
      room.botDueAt = null;
      room.botThinkingAt = null;
    }
    return room;
  }

  disconnectSocket(socketId) {
    for (const room of this.rooms.values()) {
      const player = room.players.find(
        (roomPlayer) => roomPlayer.socketId === socketId && !roomPlayer.exited,
      );
      if (!player) {
        continue;
      }
      return this.disconnectPlayer(room.code, player.id, socketId);
    }

    return null;
  }

  disconnectPlayer(roomCode, playerId, socketId) {
    const room = this.getRoom(roomCode);
    const player = room?.players.find(
      (roomPlayer) =>
        roomPlayer.id === playerId &&
        roomPlayer.socketId === socketId &&
        !roomPlayer.exited,
    );
    if (!player) {
      return null;
    }

    player.socketId = null;
    player.connected = false;
    if (!hasConnectedHumanPlayers(room)) {
      this.scheduleExpiry(room);
    }
    return room;
  }

  getSnapshot(room, viewerId) {
    const viewerIndex = room.players.findIndex((player) => player.id === viewerId);
    if (viewerIndex === -1) {
      throw new RoomError("PLAYER_NOT_FOUND", "That player seat was not found.");
    }

    const viewer = room.players[viewerIndex];
    const opponent = room.players[viewerIndex === 0 ? 1 : 0];
    const game = room.game;
    const currentPlayerId =
      game && game.players[game.currentPlayerIndex].id;
    const now = this.now();

    return {
      roomCode: room.code,
      status: room.status,
      players: room.players.map((player) => ({
        nickname: player.nickname,
        isYou: player.id === viewerId,
        isBot: Boolean(player.isBot),
        connected: player.connected,
        cardCount: game
          ? game.players.find((gamePlayer) => gamePlayer.id === player.id).hand.length
          : 0,
      })),
      hand:
        game?.players.find((gamePlayer) => gamePlayer.id === viewerId)?.hand ?? [],
      topCard: game?.discardPile[game.discardPile.length - 1] ?? null,
      activeShape: game?.activeShape ?? null,
      currentPlayerNickname:
        room.players.find((player) => player.id === currentPlayerId)?.nickname ?? null,
      pendingPenalty: game?.pendingPenalty
        ? { ...game.pendingPenalty }
        : null,
      marketCount: game?.drawPile.length ?? 0,
      yourTurn: currentPlayerId === viewerId,
      botDueAt: room.botDueAt,
      botThinkingAt: room.botThinkingAt,
      botMoveMsRemaining:
        room.botDueAt === null ? null : Math.max(0, room.botDueAt - now),
      botThinkingMsRemaining:
        room.botThinkingAt === null
          ? null
          : Math.max(0, room.botThinkingAt - now),
      rematchVotes: room.rematchVotes.size,
      youRequestedRematch: room.rematchVotes.has(viewerId),
      winnerNickname:
        room.players.find((player) => player.id === game?.winnerId)?.nickname ?? null,
      winMessage:
        game?.winnerId === viewerId
          ? room.winnerMessage ?? room.winMessage ?? null
          : room.loserMessage ?? room.winMessage ?? null,
      botThinking: Boolean(
        room.botDueAt !== null &&
          room.botThinkingAt !== null &&
          now >= room.botThinkingAt &&
          now < room.botDueAt,
      ),
      animationMsRemaining: Math.max(
        0,
        room.animationLockUntil - now,
      ),
      lastCardAnnouncement: room.lastCardAnnouncement
        ? { ...room.lastCardAnnouncement }
        : null,
      leftPlayerNickname: room.leftPlayerNickname,
      paused: Boolean(
        room.status !== "left" &&
        game &&
        room.players.some((player) => !player.connected && !player.isBot),
      ),
      opponentReconnecting: Boolean(
        room.status !== "left" &&
        game &&
        opponent &&
        !opponent.connected &&
        !opponent.isBot,
      ),
    };
  }

  getRoom(roomCode) {
    const room = this.rooms.get(normalizeRoomCode(roomCode));
    if (room?.emptyRoomExpiresAt && room.emptyRoomExpiresAt <= this.now()) {
      this.rooms.delete(room.code);
      return null;
    }
    return room ?? null;
  }

  dispose() {
    this.rooms.clear();
  }

  mutate(roomCode, action) {
    return action(this, this.getRoom(roomCode));
  }

  makePlayer(nickname, socketId) {
    const id = this.createId();
    return { id, nickname, socketId, connected: true };
  }

  requireRoom(roomCode) {
    const room = this.getRoom(roomCode);
    if (!room) {
      throw new RoomError("ROOM_NOT_FOUND", "That game link is missing or expired.");
    }
    return room;
  }

  requireActionSeat(roomCode, socketId) {
    const room = this.requireRoom(roomCode);
    if (room.status !== "playing") {
      throw new RoomError("GAME_NOT_STARTED", "Wait for your friend to join first.");
    }
    if (room.players.some((player) => !player.connected)) {
      throw new RoomError("GAME_PAUSED", "Waiting for your friend to reconnect.");
    }

    const player = room.players.find(
      (roomPlayer) =>
        roomPlayer.socketId === socketId && roomPlayer.connected,
    );
    if (!player) {
      throw new RoomError("PLAYER_NOT_CONNECTED", "Reconnect to play this game.");
    }
    return { room, player };
  }

  assertAnimationFinished(room, player) {
    if (
      this.now() < room.animationLockUntil &&
      room.game.players[room.game.currentPlayerIndex].id === player.id
    ) {
      throw new RoomError("MOVE_ANIMATING", "Wait for the cards to finish moving.");
    }
  }

  recordGameAnnouncements(room, player, cardsBefore) {
    const cardsAfter = room.game.players.find(
      (gamePlayer) => gamePlayer.id === player.id,
    ).hand.length;

    if (room.game.winnerId) {
      room.winnerMessage = this.chooseWinnerMessage();
      room.loserMessage = this.chooseLoserMessage();
      return;
    }

    if (cardsBefore !== 1 && cardsAfter === 1) {
      room.announcementSequence += 1;
      room.lastCardAnnouncement = {
        id: room.announcementSequence,
        playerId: player.id,
        nickname: player.nickname,
      };
    }
  }

  scheduleExpiry(room) {
    room.emptyRoomExpiresAt = this.now() + this.emptyRoomTtl;
  }

  clearExpiry(room) {
    room.emptyRoomExpiresAt = null;
  }
}

function hasConnectedHumanPlayers(room) {
  return room.players.some((player) => !player.isBot && player.connected);
}

function asInvalidMove(error) {
  if (error instanceof RuleError) {
    return new RoomError("INVALID_MOVE", error.message);
  }
  throw error;
}

function validateNickname(nickname) {
  if (typeof nickname !== "string") {
    throw new RoomError("INVALID_NICKNAME", "Enter a nickname to continue.");
  }

  const cleanNickname = nickname.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (cleanNickname.length === 0) {
    throw new RoomError("INVALID_NICKNAME", "Enter a nickname to continue.");
  }
  if (cleanNickname.length > 20) {
    throw new RoomError("INVALID_NICKNAME", "Nicknames must be 20 characters or fewer.");
  }
  return cleanNickname;
}

function normalizeRoomCode(roomCode) {
  return typeof roomCode === "string" ? roomCode.trim().toUpperCase() : "";
}

function makeRoomCode() {
  let code = "";
  for (let index = 0; index < 6; index += 1) {
    code += CODE_CHARACTERS[randomInt(CODE_CHARACTERS.length)];
  }
  return code;
}
