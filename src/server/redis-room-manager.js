import { RoomError, RoomManager } from "./room-manager.js";

const ROOM_PREFIX = "whot:room:";
const MAX_MUTATION_ATTEMPTS = 8;

const COMPARE_AND_SET_ROOM = `
local current = redis.call("GET", KEYS[1])
if not current or current ~= ARGV[1] then
  return 0
end
if ARGV[3] == "DELETE" then
  redis.call("DEL", KEYS[1])
  return 1
end
local ttl = tonumber(ARGV[3])
if ttl and ttl > 0 then
  redis.call("SET", KEYS[1], ARGV[2], "PX", ttl)
else
  redis.call("SET", KEYS[1], ARGV[2])
end
return 1
`;

export class RedisRoomManager {
  constructor(redis, managerOptions = {}) {
    this.redis = redis;
    this.managerOptions = managerOptions;
    this.now = managerOptions.now ?? Date.now;
  }

  async createRoom(nickname, socketId) {
    return this.create("createRoom", nickname, socketId);
  }

  async createBotRoom(nickname, socketId) {
    return this.create("createBotRoom", nickname, socketId);
  }

  async getRoom(roomCode) {
    const code = normalizeRoomCode(roomCode);
    const serialized = await this.redis.get(roomKey(code));
    return serialized ? deserializeRoom(serialized) : null;
  }

  getSnapshot(room, playerId) {
    return this.createManager().getSnapshot(room, playerId);
  }

  async mutate(roomCode, action) {
    const code = normalizeRoomCode(roomCode);
    const key = roomKey(code);

    for (let attempt = 0; attempt < MAX_MUTATION_ATTEMPTS; attempt += 1) {
      const current = await this.redis.get(key);
      if (!current) {
        throw roomNotFound();
      }

      const room = deserializeRoom(current);
      const manager = this.createManager();
      manager.rooms.set(code, room);
      const result = action(manager, room);

      if (result?.changed === false) {
        return result;
      }

      const updatedRoom = manager.getRoom(code);
      if (updatedRoom) {
        updatedRoom.revision = (room.revision ?? 0) + 1;
      }
      const ttl = updatedRoom
        ? ttlForRoom(updatedRoom, this.now())
        : "DELETE";
      const serialized = updatedRoom ? serializeRoom(updatedRoom) : "";
      const committed = await this.redis.eval(COMPARE_AND_SET_ROOM, {
        keys: [key],
        arguments: [current, serialized, String(ttl)],
      });

      if (committed === 1) {
        if (result && typeof result === "object" && "room" in result) {
          result.room = updatedRoom;
        }
        return result;
      }
    }

    throw new RoomError(
      "ROOM_BUSY",
      "The game changed at the same time. Please try that move again.",
    );
  }

  async disconnectPlayer(roomCode, playerId, socketId) {
    return this.mutate(roomCode, (manager) => {
      const room = manager.disconnectPlayer(roomCode, playerId, socketId);
      return room ? { room } : { changed: false };
    });
  }

  dispose() {}

  async create(method, nickname, socketId) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const manager = this.createManager();
      const { room, playerId } = manager[method](nickname, socketId);
      room.revision = 1;
      const created = await this.redis.set(roomKey(room.code), serializeRoom(room), {
        NX: true,
      });
      if (created === "OK") {
        return { room, playerId };
      }
    }

    throw new RoomError(
      "ROOM_CREATION_FAILED",
      "Could not create a room. Try again.",
    );
  }

  createManager() {
    return new RoomManager(this.managerOptions);
  }
}

export function serializeRoom(room) {
  return JSON.stringify({
    ...room,
    rematchVotes: [...room.rematchVotes],
  });
}

export function deserializeRoom(serialized) {
  const room = JSON.parse(serialized);
  room.rematchVotes = new Set(room.rematchVotes ?? []);
  return room;
}

export function roomKey(roomCode) {
  return `${ROOM_PREFIX}${normalizeRoomCode(roomCode)}`;
}

function ttlForRoom(room, now) {
  if (!room.emptyRoomExpiresAt) {
    return 0;
  }
  const ttl = Math.ceil(room.emptyRoomExpiresAt - now);
  return ttl > 0 ? ttl : "DELETE";
}

function normalizeRoomCode(roomCode) {
  return typeof roomCode === "string" ? roomCode.trim().toUpperCase() : "";
}

function roomNotFound() {
  return new RoomError("ROOM_NOT_FOUND", "That game link is missing or expired.");
}
