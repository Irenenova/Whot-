import assert from "node:assert/strict";
import test from "node:test";
import {
  RoomError,
  RoomManager,
  LOSER_MESSAGES,
  WINNER_MESSAGES,
} from "../../src/server/room-manager.js";

function makeManager(options = {}) {
  let nextId = 0;
  return new RoomManager({
    createCode: () => "ABCD23",
    createId: () => `private-player-${++nextId}`,
    ...options,
  });
}

test("the second player starts a game without exposing their hand to the opponent", () => {
  const manager = makeManager();
  const { room, playerId: firstPlayerId } = manager.createRoom(" Ada ", "socket-a");

  assert.equal(room.status, "waiting");
  assert.throws(
    () => manager.joinRoom("missing", "Bea", "socket-b"),
    (error) => error instanceof RoomError && error.code === "ROOM_NOT_FOUND",
  );

  const { playerId: secondPlayerId } = manager.joinRoom(
    room.code.toLowerCase(),
    "Bea",
    "socket-b",
  );
  assert.equal(room.status, "playing");

  const firstView = manager.getSnapshot(room, firstPlayerId);
  const secondView = manager.getSnapshot(room, secondPlayerId);
  assert.equal(firstView.hand.length, 6);
  assert.equal(secondView.hand.length, 6);
  assert.equal(firstView.players[1].cardCount, 6);
  assert.equal("hand" in firstView.players[1], false);
  assert.equal(JSON.stringify(firstView).includes(secondPlayerId), false);
});

test("a full room rejects additional players and invalid names are rejected", () => {
  const manager = makeManager();
  const { room } = manager.createRoom("Ada", "socket-a");
  manager.joinRoom(room.code, "Bea", "socket-b");

  assert.throws(
    () => manager.joinRoom(room.code, "Cal", "socket-c"),
    (error) => error instanceof RoomError && error.code === "ROOM_FULL",
  );
  assert.throws(
    () => manager.createRoom("  ", "socket-c"),
    (error) => error instanceof RoomError && error.code === "INVALID_NICKNAME",
  );
});

test("a disconnected opponent pauses the game and reconnecting resumes it", () => {
  const manager = makeManager();
  const { room, playerId: firstPlayerId } = manager.createRoom("Ada", "socket-a");
  const { playerId: secondPlayerId } = manager.joinRoom(
    room.code,
    "Bea",
    "socket-b",
  );

  manager.disconnectSocket("socket-b");
  const paused = manager.getSnapshot(room, firstPlayerId);
  assert.equal(paused.paused, true);
  assert.equal(paused.opponentReconnecting, true);
  assert.equal(paused.players[1].connected, false);

  manager.reconnectRoom(room.code, secondPlayerId, "socket-b-new");
  const resumed = manager.getSnapshot(room, firstPlayerId);
  assert.equal(resumed.paused, false);
  assert.equal(resumed.opponentReconnecting, false);
});

test("fully disconnected rooms are removed after the ten-minute retention period", () => {
  let now = 1_000;
  const manager = makeManager({
    now: () => now,
  });
  const { room } = manager.createRoom("Ada", "socket-a");

  manager.disconnectSocket("socket-a");
  assert.equal(room.emptyRoomExpiresAt, now + 10 * 60 * 1000);
  assert.equal(manager.getRoom(room.code), room);

  now += 10 * 60 * 1000;
  assert.equal(manager.getRoom(room.code), null);
});

test("reconnecting before expiry clears the pending room deletion", () => {
  let now = 1_000;
  const manager = makeManager({
    now: () => now,
  });
  const { room, playerId } = manager.createRoom("Ada", "socket-a");

  manager.disconnectSocket("socket-a");
  const expiresAt = room.emptyRoomExpiresAt;
  now += 1;
  manager.reconnectRoom(room.code, playerId, "socket-a-new");

  assert.equal(room.emptyRoomExpiresAt, null);
  now = expiresAt + 1;
  assert.equal(manager.getRoom(room.code), room);
});

test("game actions are tied to the connected seat and invalid turns do not mutate state", () => {
  const manager = makeManager();
  const { room } = manager.createRoom("Ada", "socket-a");

  assert.throws(
    () => manager.drawCard(room.code, "socket-a"),
    (error) => error instanceof RoomError && error.code === "GAME_NOT_STARTED",
  );
  manager.joinRoom(room.code, "Bea", "socket-b");

  const startingHandSize = room.game.players[0].hand.length;
  assert.throws(
    () => manager.drawCard(room.code, "not-a-player"),
    (error) => error instanceof RoomError && error.code === "PLAYER_NOT_CONNECTED",
  );
  assert.throws(
    () => manager.drawCard(room.code, "socket-b"),
    (error) => error instanceof RoomError && error.code === "INVALID_MOVE",
  );
  assert.equal(room.game.players[0].hand.length, startingHandSize);

  manager.drawCard(room.code, "socket-a");
  assert.equal(room.game.players[0].hand.length, startingHandSize + 1);
});

test("both connected players must request a rematch before a fresh deal starts", () => {
  const manager = makeManager();
  const { room } = manager.createRoom("Ada", "socket-a");
  manager.joinRoom(room.code, "Bea", "socket-b");
  room.game.winnerId = room.players[0].id;

  manager.requestRematch(room.code, "socket-a");
  const firstVote = manager.getSnapshot(room, room.players[0].id);
  assert.equal(firstVote.youRequestedRematch, true);
  assert.equal(firstVote.rematchVotes, 1);
  assert.equal(room.game.winnerId, room.players[0].id);

  manager.requestRematch(room.code, "socket-b");
  assert.equal(room.game.winnerId, null);
  assert.equal(room.game.players[0].hand.length, 6);
  assert.equal(room.game.players[1].hand.length, 6);
  assert.equal(room.rematchVotes.size, 0);
});

test("bot games use a limited view and let the bot repeat turns using shared rules", () => {
  const manager = makeManager();
  const { room, playerId } = manager.createBotRoom("Ada", "socket-a");
  const initialView = manager.getSnapshot(room, playerId);

  assert.equal(room.status, "playing");
  assert.equal(initialView.players[1].isBot, true);
  assert.equal(initialView.hand.length, 6);
  assert.equal("id" in initialView.players[1], false);
  assert.equal(manager.playBotTurn(room.code), null);

  manager.drawCard(room.code, "socket-a");
  const botHandBefore = [...room.game.players[1].hand];
  assert.ok(manager.playBotTurn(room.code));
  assert.notDeepEqual(room.game.players[1].hand, botHandBefore);
  assert.equal(JSON.stringify(manager.getSnapshot(room, playerId)).includes(room.players[1].id), false);
});

test("a bot accepts a rematch automatically", () => {
  const manager = makeManager();
  const { room } = manager.createBotRoom("Ada", "socket-a");
  room.game.winnerId = room.players[0].id;

  manager.requestRematch(room.code, "socket-a");

  assert.equal(room.game.winnerId, null);
  assert.equal(room.rematchVotes.size, 0);
  assert.deepEqual(room.game.players.map((player) => player.hand.length), [6, 6]);
});

test("a bot room is still removed after its human player leaves", () => {
  let now = 1_000;
  const manager = makeManager({
    now: () => now,
  });
  const { room } = manager.createBotRoom("Ada", "socket-a");

  manager.disconnectSocket("socket-a");
  now += 10 * 60 * 1000;

  assert.equal(manager.getRoom(room.code), null);
});

test("leaving a waiting room removes it and is distinct from disconnecting", () => {
  const manager = makeManager();
  const { room } = manager.createRoom("Ada", "socket-a");

  manager.disconnectSocket("socket-a");
  assert.equal(manager.getRoom(room.code), room);
  assert.equal(room.status, "waiting");

  manager.reconnectRoom(room.code, room.players[0].id, "socket-a-new");
  manager.leaveRoom(room.code, "socket-a-new");
  assert.equal(manager.getRoom(room.code), null);
});

test("leaving a friend game notifies the other player without marking it as reconnecting", () => {
  const manager = makeManager();
  const { room, playerId: leavingId } = manager.createRoom("Ada", "socket-a");
  const { playerId: stayingId } = manager.joinRoom(room.code, "Bea", "socket-b");

  manager.leaveRoom(room.code, "socket-a");
  const stayingView = manager.getSnapshot(room, stayingId);
  assert.equal(stayingView.status, "left");
  assert.equal(stayingView.leftPlayerNickname, "Ada");
  assert.equal(stayingView.paused, false);
  assert.equal(stayingView.opponentReconnecting, false);
  assert.throws(
    () => manager.reconnectRoom(room.code, leavingId, "socket-a-new"),
    (error) => error instanceof RoomError && error.code === "PLAYER_NOT_FOUND",
  );

  manager.disconnectSocket("socket-b");
  manager.reconnectRoom(room.code, stayingId, "socket-b-new");
  assert.equal(manager.getSnapshot(room, stayingId).status, "left");
});

test("last-card announcements increment for each player who reaches one card", () => {
  const manager = makeManager();
  const { room, playerId: firstId } = manager.createRoom("Ada", "socket-a");
  const { playerId: secondId } = manager.joinRoom(room.code, "Bea", "socket-b");
  room.game = {
    players: [
      {
        id: firstId,
        hand: [
          { id: "circle-1", shape: "circle", number: 1 },
          { id: "circle-4", shape: "circle", number: 4 },
        ],
      },
      {
        id: secondId,
        hand: [
          { id: "square-3", shape: "square", number: 3 },
          { id: "square-4", shape: "square", number: 4 },
        ],
      },
    ],
    currentPlayerIndex: 0,
    drawPile: [],
    discardPile: [{ id: "star-1", shape: "star", number: 1 }],
    activeShape: "star",
    pendingPenalty: null,
    winnerId: null,
  };

  manager.playCard(room.code, "socket-a", "circle-1");
  const firstAnnouncement = manager.getSnapshot(room, firstId).lastCardAnnouncement;
  assert.equal(firstAnnouncement.nickname, "Ada");
  assert.equal(manager.getSnapshot(room, secondId).lastCardAnnouncement.id, firstAnnouncement.id);

  room.game.currentPlayerIndex = 1;
  room.game.activeShape = "square";
  manager.playCard(room.code, "socket-b", "square-3");
  const secondAnnouncement = manager.getSnapshot(room, firstId).lastCardAnnouncement;
  assert.equal(secondAnnouncement.nickname, "Bea");
  assert.equal(secondAnnouncement.id, firstAnnouncement.id + 1);
});

test("the server personalizes winner and loser messages and keeps them through reconnects", () => {
  assert.deepEqual(WINNER_MESSAGES, [
    "get in joorrr",
    "W's in the chat",
    "let's gooo",
  ]);
  assert.deepEqual(LOSER_MESSAGES, [
    "Dohh, try again next time",
    "Seems like u lost",
    "Tuff",
  ]);

  let winnerMessageIndex = 0;
  let loserMessageIndex = 0;
  const manager = makeManager({
    chooseWinnerMessage: () =>
      WINNER_MESSAGES[winnerMessageIndex++ % WINNER_MESSAGES.length],
    chooseLoserMessage: () =>
      LOSER_MESSAGES[loserMessageIndex++ % LOSER_MESSAGES.length],
  });
  const { room, playerId: firstId } = manager.createRoom("Ada", "socket-a");
  const { playerId: secondId } = manager.joinRoom(room.code, "Bea", "socket-b");
  room.game.players[0].hand = [
    { id: "circle-3", shape: "circle", number: 3 },
  ];
  room.game.discardPile = [{ id: "star-3", shape: "star", number: 3 }];

  manager.playCard(room.code, "socket-a", "circle-3");
  const firstView = manager.getSnapshot(room, firstId);
  const secondView = manager.getSnapshot(room, secondId);
  assert.equal(firstView.winnerNickname, "Ada");
  assert.equal(secondView.winnerNickname, "Ada");
  assert.equal(firstView.winMessage, "get in joorrr");
  assert.equal(secondView.winMessage, "Dohh, try again next time");

  manager.disconnectSocket("socket-b");
  manager.reconnectRoom(room.code, secondId, "socket-b-reconnected");
  assert.equal(
    manager.getSnapshot(room, secondId).winMessage,
    "Dohh, try again next time",
  );
  assert.equal(winnerMessageIndex, 1);
  assert.equal(loserMessageIndex, 1);

  manager.requestRematch(room.code, "socket-a");
  manager.requestRematch(room.code, "socket-b-reconnected");
  room.game.players[0].hand = [
    { id: "circle-4", shape: "circle", number: 4 },
  ];
  room.game.discardPile = [{ id: "star-4", shape: "star", number: 4 }];
  manager.playCard(room.code, "socket-a", "circle-4");
  assert.equal(manager.getSnapshot(room, firstId).winMessage, "W's in the chat");
  assert.equal(
    manager.getSnapshot(room, secondId).winMessage,
    "Seems like u lost",
  );
  assert.equal(winnerMessageIndex, 2);
  assert.equal(loserMessageIndex, 2);

  const botManager = makeManager({
    chooseWinnerMessage: () => "let's gooo",
    chooseLoserMessage: () => "Tuff",
  });
  const { room: botRoom, playerId: humanId } = botManager.createBotRoom(
    "Bea",
    "socket-bot-test",
  );
  botRoom.game.players[1].hand = [
    { id: "circle-3", shape: "circle", number: 3 },
  ];
  botRoom.game.currentPlayerIndex = 1;
  botRoom.game.discardPile = [{ id: "star-3", shape: "star", number: 3 }];
  botRoom.game.activeShape = "star";

  botManager.playBotTurn(botRoom.code);
  assert.equal(botManager.getSnapshot(botRoom, humanId).winnerNickname, "Whot Bot");
  assert.equal(botManager.getSnapshot(botRoom, humanId).winMessage, "Tuff");
  assert.equal(botRoom.winnerMessage, "let's gooo");
  assert.equal(botRoom.loserMessage, "Tuff");
});

test("the bot also triggers a last-card announcement when its hand reaches one", () => {
  const manager = makeManager();
  const { room, playerId } = manager.createBotRoom("Ada", "socket-a");
  room.game.players[1].hand = [
    { id: "circle-3", shape: "circle", number: 3 },
    { id: "circle-4", shape: "circle", number: 4 },
  ];
  room.game.currentPlayerIndex = 1;
  room.game.discardPile = [{ id: "star-3", shape: "star", number: 3 }];
  room.game.activeShape = "star";

  manager.playBotTurn(room.code);

  const view = manager.getSnapshot(room, playerId);
  assert.equal(view.lastCardAnnouncement.nickname, "Whot Bot");
  assert.equal(view.lastCardAnnouncement.id, 1);
});
