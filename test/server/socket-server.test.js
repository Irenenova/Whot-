import assert from "node:assert/strict";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { createDeck } from "../../src/game/rules.js";
import { RoomManager } from "../../src/server/room-manager.js";
import { createWhotServer } from "../../src/server/socket-server.js";

function connect(url) {
  const socket = createClient(url, {
    reconnection: false,
    transports: ["websocket"],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Socket connection timed out.")), 3000);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("connect_error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function nextRoomState(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Room state event timed out.")),
      3000,
    );
    socket.once("room:state", (state) => {
      clearTimeout(timer);
      resolve(state);
    });
  });
}

function nextRoomMove(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Room move event timed out.")),
      4000,
    );
    const onState = (state) => {
      if (!state.move?.steps?.length) {
        return;
      }
      clearTimeout(timer);
      socket.off("room:state", onState);
      resolve(state.move);
    };
    socket.on("room:state", onState);
  });
}

function nextRoomMoves(socket, count) {
  return new Promise((resolve, reject) => {
    const moves = [];
    const timer = setTimeout(
      () => reject(new Error("Room move events timed out.")),
      5000,
    );
    const onState = (state) => {
      if (!state.move?.steps?.length) {
        return;
      }
      moves.push(state.move);
      if (moves.length === count) {
        clearTimeout(timer);
        socket.off("room:state", onState);
        resolve(moves);
      }
    };
    socket.on("room:state", onState);
  });
}

function nextRoomStates(socket, count) {
  return new Promise((resolve, reject) => {
    const states = [];
    const timer = setTimeout(
      () => reject(new Error("Room state events timed out.")),
      4500,
    );
    const onState = (state) => {
      states.push(state);
      if (states.length === count) {
        clearTimeout(timer);
        socket.off("room:state", onState);
        resolve(states);
      }
    };
    socket.on("room:state", onState);
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

test("socket events create, join, reconnect, and publish private room states", async () => {
  let nextId = 0;
  const server = createWhotServer({
    roomManager: new RoomManager({
      createCode: () => "ABCD23",
      createId: () => `private-player-${++nextId}`,
    }),
  });
  const clients = [];

  try {
    await new Promise((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.httpServer.address().port}`;
    const first = await connect(url);
    clients.push(first);

    const firstStatePromise = nextRoomState(first);
    const created = await emitWithAck(first, "room:create", { nickname: "Ada" });
    const firstState = await firstStatePromise;
    assert.equal(created.ok, true);
    assert.equal(firstState.status, "waiting");

    const second = await connect(url);
    clients.push(second);
    const firstPlayingStatePromise = nextRoomState(first);
    const secondStatePromise = nextRoomState(second);
    const joined = await emitWithAck(second, "room:join", {
      roomCode: created.roomCode,
      nickname: "Bea",
    });
    const [firstPlayingState, secondState] = await Promise.all([
      firstPlayingStatePromise,
      secondStatePromise,
    ]);

    assert.equal(joined.ok, true);
    assert.equal(firstPlayingState.hand.length, 6);
    assert.equal(secondState.hand.length, 6);
    assert.equal(firstPlayingState.players[1].cardCount, 6);
    assert.equal("hand" in firstPlayingState.players[1], false);
    assert.equal(JSON.stringify(firstPlayingState).includes(joined.playerId), false);

    const firstDrawStatePromise = nextRoomState(first);
    const secondDrawStatePromise = nextRoomState(second);
    const firstDrawMovePromise = nextRoomMove(first);
    const secondDrawMovePromise = nextRoomMove(second);
    const drewCard = await emitWithAck(first, "game:draw", {
      roomCode: created.roomCode,
    });
    const [firstAfterDraw, secondAfterDraw, firstDrawMove, secondDrawMove] = await Promise.all([
      firstDrawStatePromise,
      secondDrawStatePromise,
      firstDrawMovePromise,
      secondDrawMovePromise,
    ]);
    assert.equal(drewCard.ok, true);
    assert.equal(firstAfterDraw.hand.length, 7);
    assert.ok(firstAfterDraw.animationMsRemaining > 0);
    assert.equal(
      secondAfterDraw.players.find((player) => player.nickname === "Ada").cardCount,
      7,
    );
    assert.equal(firstDrawMove.steps.length, 1);
    assert.equal(firstDrawMove.steps[0].recipientIsYou, true);
    assert.ok(firstAfterDraw.hand.some((card) => card.id === firstDrawMove.steps[0].card.id));
    assert.equal(secondDrawMove.steps[0].recipientIsYou, false);
    assert.equal("card" in secondDrawMove.steps[0], false);
    assert.equal(
      JSON.stringify(secondDrawMove).includes(firstDrawMove.steps[0].card.id),
      false,
    );
    const animationBlocked = await emitWithAck(second, "game:draw", {
      roomCode: created.roomCode,
    });
    assert.equal(animationBlocked.error.code, "MOVE_ANIMATING");
    const wrongTurn = await emitWithAck(first, "game:draw", {
      roomCode: created.roomCode,
    });
    assert.equal(wrongTurn.error.code, "INVALID_MOVE");

    const third = await connect(url);
    clients.push(third);
    const fullRoom = await emitWithAck(third, "room:join", {
      roomCode: created.roomCode,
      nickname: "Cal",
    });
    assert.equal(fullRoom.ok, false);
    assert.equal(fullRoom.error.code, "ROOM_FULL");

    const missingRoom = await emitWithAck(third, "room:join", {
      roomCode: "MISSING",
      nickname: "Cal",
    });
    assert.equal(missingRoom.error.code, "ROOM_NOT_FOUND");

    const firstPausedStatePromise = nextRoomState(first);
    second.disconnect();
    const pausedState = await firstPausedStatePromise;
    assert.equal(pausedState.paused, true);
    assert.equal(pausedState.opponentReconnecting, true);

    const replacement = await connect(url);
    clients.push(replacement);
    let replayedMoves = 0;
    replacement.on("room:state", (state) => {
      if (state.move?.steps?.length) {
        replayedMoves += 1;
      }
    });
    const firstResumedStatePromise = nextRoomState(first);
    const replacementResumedStatePromise = nextRoomState(replacement);
    const reconnected = await emitWithAck(replacement, "room:reconnect", {
      roomCode: created.roomCode,
      playerId: joined.playerId,
    });
    const [resumedState] = await Promise.all([
      firstResumedStatePromise,
      replacementResumedStatePromise,
    ]);
    assert.equal(reconnected.ok, true);
    assert.equal(resumedState.paused, false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(replayedMoves, 0);

    server.roomManager.getRoom(created.roomCode).game.winnerId = created.playerId;
    const firstRematchStatePromise = nextRoomState(first);
    const pendingRematch = await emitWithAck(first, "game:rematch", {
      roomCode: created.roomCode,
    });
    const pendingRematchState = await firstRematchStatePromise;
    assert.equal(pendingRematch.ok, true);
    assert.equal(pendingRematchState.youRequestedRematch, true);

    const firstNewGameStatePromise = nextRoomState(first);
    const secondNewGameStatePromise = nextRoomState(replacement);
    const secondRematch = await emitWithAck(replacement, "game:rematch", {
      roomCode: created.roomCode,
    });
    const [firstNewGameState, secondNewGameState] = await Promise.all([
      firstNewGameStatePromise,
      secondNewGameStatePromise,
    ]);
    assert.equal(secondRematch.ok, true);
    assert.equal(firstNewGameState.winnerNickname, null);
    assert.equal(firstNewGameState.hand.length, 6);
    assert.equal(secondNewGameState.hand.length, 6);
  } finally {
    for (const client of clients) {
      client.disconnect();
    }
    await server.close();
  }
});

test("a bot room starts immediately and the bot responds after a natural delay", async () => {
  let nextId = 0;
  const server = createWhotServer({
    roomManager: new RoomManager({
      createCode: () => "BOT123",
      createId: () => `bot-test-player-${++nextId}`,
    }),
  });
  let client;

  try {
    await new Promise((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.httpServer.address().port}`;
    client = await connect(url);

    const initialStatePromise = nextRoomState(client);
    const created = await emitWithAck(client, "room:create-bot", {
      nickname: "Ada",
    });
    const initialState = await initialStatePromise;
    assert.equal(created.ok, true);
    assert.equal(initialState.status, "playing");
    assert.equal(initialState.yourTurn, true);
    assert.equal(initialState.players[1].isBot, true);
    assert.equal(initialState.hand.length, 6);
    assert.equal("hand" in initialState.players[1], false);

    const humanDrawStatePromise = nextRoomState(client);
    const movesPromise = nextRoomMoves(client, 2);
    const turnStartedAt = Date.now();
    await emitWithAck(client, "game:draw", { roomCode: created.roomCode });
    const humanDrawState = await humanDrawStatePromise;
    const botResponseStates = nextRoomStates(client, 1);
    const moveAction = new Promise((resolve) => {
      setTimeout(
        () =>
          resolve(
            emitWithAck(client, "game:bot-move", {
              roomCode: created.roomCode,
            }),
          ),
        humanDrawState.botMoveMsRemaining,
      );
    });
    const [states, moves] = await Promise.all([
      botResponseStates,
      movesPromise,
      moveAction,
    ]);
    const elapsed = Date.now() - turnStartedAt;
    assert.equal(states[0].players[1].isBot, true);
    assert.notEqual(states[0].players[1].cardCount, 6);
    for (const step of moves[1].steps) {
      if (step.type === "draw") {
        assert.equal(step.recipientIsYou, false);
        assert.equal("card" in step, false);
      }
    }
    assert.ok(elapsed >= 950 && elapsed <= 3500, `bot response took ${elapsed}ms`);
  } finally {
    client?.disconnect();
    await server.close();
  }
});

test("special-card move events keep General Market draws private and Whot calls public", async () => {
  let nextId = 0;
  const server = createWhotServer({
    roomManager: new RoomManager({
      createCode: () => "SPECIAL1",
      createId: () => `special-test-player-${++nextId}`,
    }),
  });
  const clients = [];

  try {
    await new Promise((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.httpServer.address().port}`;
    const first = await connect(url);
    const second = await connect(url);
    clients.push(first, second);

    const created = await emitWithAck(first, "room:create", { nickname: "Ada" });
    await emitWithAck(second, "room:join", {
      roomCode: created.roomCode,
      nickname: "Bea",
    });
    const room = server.roomManager.getRoom(created.roomCode);
    const cardById = new Map(createDeck().map((card) => [card.id, card]));
    const usedIds = new Set(["circle-14", "circle-1", "triangle-1", "circle-3"]);
    room.game = {
      players: [
        {
          id: room.players[0].id,
          hand: [cardById.get("circle-14"), cardById.get("circle-1")],
        },
        { id: room.players[1].id, hand: [cardById.get("triangle-1")] },
      ],
      currentPlayerIndex: 0,
      drawPile: createDeck().filter((card) => !usedIds.has(card.id)),
      discardPile: [cardById.get("circle-3")],
      activeShape: "circle",
      pendingPenalty: null,
      winnerId: null,
    };

    const firstMarketMove = nextRoomMove(first);
    const secondMarketMove = nextRoomMove(second);
    await emitWithAck(first, "game:play", {
      roomCode: created.roomCode,
      cardId: "circle-14",
    });
    const [firstMarket, secondMarket] = await Promise.all([
      firstMarketMove,
      secondMarketMove,
    ]);
    assert.deepEqual(firstMarket.steps.map((step) => step.type), ["play", "draw"]);
    assert.equal(firstMarket.steps[1].recipientIsYou, false);
    assert.equal("card" in firstMarket.steps[1], false);
    assert.equal(secondMarket.steps[1].recipientIsYou, true);
    assert.ok(secondMarket.steps[1].card);
    assert.ok(
      room.game.players[1].hand.some(
        (card) => card.id === secondMarket.steps[1].card.id,
      ),
    );

    room.animationLockUntil = 0;
    room.game = {
      players: [
        {
          id: room.players[0].id,
          hand: [cardById.get("whot-1"), cardById.get("circle-1")],
        },
        { id: room.players[1].id, hand: [cardById.get("triangle-1")] },
      ],
      currentPlayerIndex: 0,
      drawPile: createDeck().filter(
        (card) => !new Set(["whot-1", "circle-1", "triangle-1", "circle-3"]).has(card.id),
      ),
      discardPile: [cardById.get("circle-3")],
      activeShape: "circle",
      pendingPenalty: null,
      winnerId: null,
    };
    const firstWhotMove = nextRoomMove(first);
    const secondWhotMove = nextRoomMove(second);
    await emitWithAck(first, "game:play", {
      roomCode: created.roomCode,
      cardId: "whot-1",
      declaredShape: "star",
    });
    const [firstWhot, secondWhot] = await Promise.all([
      firstWhotMove,
      secondWhotMove,
    ]);
    assert.equal(firstWhot.steps[0].calledShape, "star");
    assert.equal(secondWhot.steps[0].calledShape, "star");
    assert.equal(secondWhot.steps[0].card.number, 20);
  } finally {
    for (const client of clients) {
      client.disconnect();
    }
    await server.close();
  }
});

test("leaving through Socket.IO notifies the other player and retains reconnect behavior", async () => {
  let nextId = 0;
  const server = createWhotServer({
    roomManager: new RoomManager({
      createCode: () => "LEAVE1",
      createId: () => `leave-test-player-${++nextId}`,
    }),
  });
  const clients = [];

  try {
    await new Promise((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.httpServer.address().port}`;
    const first = await connect(url);
    const second = await connect(url);
    clients.push(first, second);

    const created = await emitWithAck(first, "room:create", { nickname: "Ada" });
    const joined = await emitWithAck(second, "room:join", {
      roomCode: created.roomCode,
      nickname: "Bea",
    });

    const leftStatePromise = nextRoomState(second);
    const left = await emitWithAck(first, "room:leave", {
      roomCode: created.roomCode,
    });
    const leftState = await leftStatePromise;
    assert.equal(left.ok, true);
    assert.equal(leftState.status, "left");
    assert.equal(leftState.leftPlayerNickname, "Ada");
    assert.equal(leftState.paused, false);

    second.disconnect();
    const replacement = await connect(url);
    clients.push(replacement);
    const restoredStatePromise = nextRoomState(replacement);
    const restored = await emitWithAck(replacement, "room:reconnect", {
      roomCode: created.roomCode,
      playerId: joined.playerId,
    });
    const restoredState = await restoredStatePromise;
    assert.equal(restored.ok, true);
    assert.equal(restoredState.status, "left");
  } finally {
    for (const client of clients) {
      client.disconnect();
    }
    await server.close();
  }
});
