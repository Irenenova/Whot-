import assert from "node:assert/strict";
import test from "node:test";
import { RoomError } from "../../src/server/room-manager.js";
import { RedisRoomManager, roomKey } from "../../src/server/redis-room-manager.js";

class FakeRedis {
  constructor() {
    this.values = new Map();
    this.ttls = new Map();
  }

  async get(key) {
    return this.values.get(key) ?? null;
  }

  async set(key, value, options = {}) {
    if (options.NX && this.values.has(key)) {
      return null;
    }
    this.values.set(key, value);
    if (options.PX) {
      this.ttls.set(key, options.PX);
    } else {
      this.ttls.delete(key);
    }
    return "OK";
  }

  async eval(_script, { keys, arguments: args }) {
    const [key] = keys;
    const [expected, replacement, ttl] = args;
    if (this.values.get(key) !== expected) {
      return 0;
    }
    if (ttl === "DELETE") {
      this.values.delete(key);
      this.ttls.delete(key);
      return 1;
    }

    this.values.set(key, replacement);
    if (Number(ttl) > 0) {
      this.ttls.set(key, Number(ttl));
    } else {
      this.ttls.delete(key);
    }
    return 1;
  }
}

function makeStore(redis, options = {}) {
  let nextId = 0;
  return new RedisRoomManager(redis, {
    createCode: () => "ABCD23",
    createId: () => `private-player-${++nextId}`,
    ...options,
  });
}

test("concurrent joins cannot overwrite the room's second seat", async () => {
  const redis = new FakeRedis();
  let nextId = 0;
  const instanceA = makeStore(redis, {
    createId: () => `private-player-${++nextId}`,
  });
  const instanceB = makeStore(redis, {
    createId: () => `private-player-${++nextId}`,
  });
  const created = await instanceA.createRoom("Ada", "socket-a");
  const roomCode = created.room.code;

  const attempts = await Promise.allSettled([
    instanceA.mutate(roomCode, (roomManager) =>
      roomManager.joinRoom(roomCode, "Bea", "socket-b"),
    ),
    instanceB.mutate(roomCode, (roomManager) =>
      roomManager.joinRoom(roomCode, "Cal", "socket-c"),
    ),
  ]);
  const successfulJoins = attempts.filter(
    (attempt) => attempt.status === "fulfilled",
  );
  const rejectedJoin = attempts.find(
    (attempt) => attempt.status === "rejected",
  );
  const room = await instanceB.getRoom(roomCode);

  assert.equal(successfulJoins.length, 1);
  assert.equal(rejectedJoin.reason.code, "ROOM_FULL");
  assert.equal(room.players.length, 2);
  assert.equal(room.revision, 2);
});

test("concurrent moves are revalidated after the atomic compare-and-set", async () => {
  const redis = new FakeRedis();
  let nextId = 0;
  const instanceA = makeStore(redis, {
    createId: () => `private-player-${++nextId}`,
  });
  const instanceB = makeStore(redis, {
    createId: () => `private-player-${++nextId}`,
  });
  const created = await instanceA.createRoom("Ada", "socket-a");
  const roomCode = created.room.code;
  await instanceA.mutate(roomCode, (roomManager) =>
    roomManager.joinRoom(roomCode, "Bea", "socket-b"),
  );
  const original = await instanceA.getRoom(roomCode);
  const initialHandSize = original.game.players[0].hand.length;

  const attempts = await Promise.allSettled([
    instanceA.mutate(roomCode, (roomManager) => ({
      room: roomManager.drawCard(roomCode, "socket-a"),
    })),
    instanceB.mutate(roomCode, (roomManager) => ({
      room: roomManager.drawCard(roomCode, "socket-a"),
    })),
  ]);
  const successfulMoves = attempts.filter(
    (attempt) => attempt.status === "fulfilled",
  );
  const rejectedMove = attempts.find(
    (attempt) => attempt.status === "rejected",
  );
  const room = await instanceB.getRoom(roomCode);

  assert.equal(successfulMoves.length, 1);
  assert.ok(rejectedMove.reason instanceof RoomError);
  assert.equal(rejectedMove.reason.code, "INVALID_MOVE");
  assert.equal(room.game.players[0].hand.length, initialHandSize + 1);
  assert.equal(room.game.currentPlayerIndex, 1);
});

test("personalized result messages survive Redis reloads and reconnects", async () => {
  const redis = new FakeRedis();
  let nextId = 0;
  const managerOptions = {
    createCode: () => "ABCD23",
    createId: () => `private-player-${++nextId}`,
    chooseWinnerMessage: () => "get in joorrr",
    chooseLoserMessage: () => "Tuff",
  };
  const writer = new RedisRoomManager(redis, managerOptions);
  const created = await writer.createRoom("Ada", "socket-a");
  const roomCode = created.room.code;
  let secondPlayerId;

  await writer.mutate(roomCode, (roomManager) => {
    const result = roomManager.joinRoom(roomCode, "Bea", "socket-b");
    secondPlayerId = result.playerId;
    return result;
  });
  await writer.mutate(roomCode, (roomManager) => {
    const room = roomManager.getRoom(roomCode);
    room.game.players[0].hand = [
      { id: "circle-3", shape: "circle", number: 3 },
    ];
    room.game.discardPile = [{ id: "star-3", shape: "star", number: 3 }];
    room.game.activeShape = "star";
    return { room: roomManager.playCard(roomCode, "socket-a", "circle-3") };
  });

  const reader = new RedisRoomManager(redis, managerOptions);
  const savedRoom = await reader.getRoom(roomCode);
  assert.equal(
    reader.getSnapshot(savedRoom, created.playerId).winMessage,
    "get in joorrr",
  );
  assert.equal(
    reader.getSnapshot(savedRoom, secondPlayerId).winMessage,
    "Tuff",
  );

  await reader.mutate(roomCode, (roomManager) =>
    roomManager.reconnectRoom(roomCode, secondPlayerId, "socket-b-new"),
  );
  const reconnectedRoom = await writer.getRoom(roomCode);
  assert.equal(
    writer.getSnapshot(reconnectedRoom, secondPlayerId).winMessage,
    "Tuff",
  );
});

test("disconnected-room expiry is stored as a Redis TTL and removed on reconnect", async () => {
  let now = 1_000;
  const redis = new FakeRedis();
  const manager = makeStore(redis, { now: () => now });
  const created = await manager.createRoom("Ada", "socket-a");
  const key = roomKey(created.room.code);

  await manager.disconnectPlayer(created.room.code, created.playerId, "socket-a");
  assert.equal(redis.ttls.get(key), 10 * 60 * 1000);

  now += 1;
  await manager.mutate(created.room.code, (roomManager) =>
    roomManager.reconnectRoom(
      created.room.code,
      created.playerId,
      "socket-a-new",
    ),
  );
  assert.equal(redis.ttls.has(key), false);
  assert.equal((await manager.getRoom(created.room.code)).players[0].connected, true);
});
