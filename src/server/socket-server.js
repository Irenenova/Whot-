import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import express from "express";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";
import { RoomError, RoomManager } from "./room-manager.js";

export function createWhotServer({
  roomManager = new RoomManager(),
  clientOrigin = process.env.CLIENT_ORIGIN,
} = {}) {
  const app = express();
  const httpServer = createServer(app);
  const io = attachWhotSocketServer({ httpServer, roomManager, clientOrigin });

  app.get("/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  const webRoot = fileURLToPath(new URL("../../dist/", import.meta.url));
  const webIndex = path.join(webRoot, "index.html");
  if (existsSync(webIndex)) {
    app.use(
      express.static(webRoot, {
        setHeaders(response, filePath) {
          const relativePath = path.relative(webRoot, filePath);
          if (relativePath.startsWith(`assets${path.sep}`)) {
            response.setHeader(
              "Cache-Control",
              "public, max-age=31536000, immutable",
            );
          } else {
            response.setHeader("Cache-Control", "no-cache");
          }
        },
      }),
    );
    app.get(/.*/, (_request, response, next) => {
      response.setHeader("Cache-Control", "no-cache");
      response.sendFile(webIndex, (error) => {
        if (error) {
          next(error);
        }
      });
    });
  }

  return {
    app,
    httpServer,
    io,
    roomManager,
    close() {
      roomManager.dispose();
      return new Promise((resolve, reject) => {
        io.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

export function attachWhotSocketServer({
  httpServer,
  roomManager = new RoomManager(),
  clientOrigin = process.env.CLIENT_ORIGIN,
  adapter,
  socketOptions = {},
}) {
  const io = new Server(httpServer, {
    cors: { origin: clientOrigin || true },
    ...socketOptions,
  });
  if (adapter) {
    io.adapter(adapter);
  }

  io.on("connection", (socket) => {
    registerRoomEvent(io, socket, roomManager, "room:create", (payload) =>
      roomManager.createRoom(payload?.nickname, socket.id),
    );
    registerRoomEvent(io, socket, roomManager, "room:create-bot", (payload) =>
      roomManager.createBotRoom(payload?.nickname, socket.id),
    );
    registerRoomEvent(io, socket, roomManager, "room:join", (payload) =>
      roomManager.mutate(payload?.roomCode, (manager) => {
        const result = manager.joinRoom(
          payload?.roomCode,
          payload?.nickname,
          socket.id,
        );
        prepareRoom(result.room);
        return result;
      }),
    );
    registerRoomEvent(io, socket, roomManager, "room:reconnect", (payload) =>
      roomManager.mutate(payload?.roomCode, (manager) => {
        const result = manager.reconnectRoom(
          payload?.roomCode,
          payload?.playerId,
          socket.id,
        );
        prepareRoom(result.room);
        return result;
      }),
    );
    registerRoomEvent(io, socket, roomManager, "room:leave", (payload) =>
      roomManager.mutate(payload?.roomCode, (manager) => {
        const result = manager.leaveRoom(payload?.roomCode, socket.id);
        const room = manager.getRoom(payload?.roomCode);
        if (room) {
          prepareRoom(room);
        }
        return { ...result, room };
      }),
    );
    registerRoomEvent(io, socket, roomManager, "game:play", (payload) =>
      withMove(roomManager, payload, socket.id, "play", (manager) =>
        manager.playCard(
          payload?.roomCode,
          socket.id,
          payload?.cardId,
          payload?.declaredShape,
        ),
      ),
    );
    registerRoomEvent(io, socket, roomManager, "game:draw", (payload) =>
      withMove(roomManager, payload, socket.id, "draw", (manager) =>
        manager.drawCard(payload?.roomCode, socket.id),
      ),
    );
    registerRoomEvent(io, socket, roomManager, "game:take-penalty", (payload) =>
      withMove(roomManager, payload, socket.id, "draw", (manager) =>
        manager.takePenalty(payload?.roomCode, socket.id),
      ),
    );
    registerRoomEvent(io, socket, roomManager, "game:rematch", (payload) =>
      roomManager.mutate(payload?.roomCode, (manager) => {
        const room = manager.requestRematch(payload?.roomCode, socket.id);
        prepareRoom(room);
        return { room };
      }),
    );
    registerRoomEvent(io, socket, roomManager, "game:bot-move", (payload) =>
      roomManager.mutate(payload?.roomCode, (manager) => {
        const room = manager.getRoom(payload?.roomCode);
        if (!room || !room.botDueAt || Date.now() < room.botDueAt) {
          return { changed: false };
        }
        const before = captureAnimationState(room);
        const bot = room.players.find((player) => player.isBot);
        const updatedRoom = manager.playBotTurn(payload?.roomCode);
        if (!updatedRoom) {
          return { changed: false };
        }
        const move = describeMove(updatedRoom, before, bot?.id, "play");
        prepareRoom(updatedRoom, move);
        return { room: updatedRoom, move };
      }),
    );

    socket.on("disconnect", () => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) {
        return;
      }

      Promise.resolve(
        roomManager.disconnectPlayer(roomCode, playerId, socket.id),
      )
        .then((result) => {
          const room = result?.room ?? (result?.players ? result : null);
          if (room) {
            prepareRoom(room);
            publishRoom(io, roomManager, room);
          }
        })
        .catch((error) => {
          if (
            !(error instanceof RoomError) ||
            error.code !== "ROOM_NOT_FOUND"
          ) {
            console.error("Could not save the disconnected player seat:", error);
          }
        });
    });
  });

  return io;
}

function registerRoomEvent(io, socket, roomManager, eventName, action) {
  socket.on(eventName, (payload, acknowledge) => {
    Promise.resolve()
      .then(() => action(payload))
      .then((result) => {
        if (eventName === "room:leave") {
          socket.data.roomCode = null;
          socket.data.playerId = null;
        } else if (result?.playerId && result.room) {
          socket.data.roomCode = result.room.code;
          socket.data.playerId = result.playerId;
        }

        if (typeof acknowledge === "function") {
          acknowledge({
            ok: true,
            ...(result?.room?.code ? { roomCode: result.room.code } : {}),
            ...(result?.playerId ? { playerId: result.playerId } : {}),
          });
        }

        if (
          result?.replacedSocketId &&
          result.replacedSocketId !== socket.id
        ) {
          io.in(result.replacedSocketId).disconnectSockets(true);
        }
        if (result?.room) {
          publishRoom(io, roomManager, result.room, result.move);
        }
      })
      .catch((error) => {
        const expectedError = error instanceof RoomError;
        if (!expectedError) {
          console.error("Unexpected room event error:", error);
        }
        const response = {
          ok: false,
          error: {
            code: expectedError ? error.code : "INTERNAL_ERROR",
            message: expectedError
              ? error.message
              : "Something went wrong. Please try again.",
          },
        };
        if (typeof acknowledge === "function") {
          acknowledge(response);
        } else {
          socket.emit("room:error", response.error);
        }
      });
  });
}

function withMove(roomManager, payload, socketId, action, perform) {
  return roomManager.mutate(payload?.roomCode, (manager) => {
    const room = manager.getRoom(payload?.roomCode);
    const actor = room?.players.find((player) => player.socketId === socketId);
    const before = room ? captureAnimationState(room) : null;
    const updatedRoom = perform(manager);
    const move = describeMove(updatedRoom, before, actor?.id, action);
    prepareRoom(updatedRoom, move);
    return { room: updatedRoom, move };
  });
}

function prepareRoom(room, move) {
  if (move?.steps.length) {
    room.animationLockUntil = Date.now() + move.steps.length * 600 + 80;
  }

  const bot = room.players.find((player) => player.isBot);
  const currentPlayerId = room.game?.players[room.game.currentPlayerIndex]?.id;
  const botTurn =
    bot &&
    room.status === "playing" &&
    !room.game.winnerId &&
    !room.players.some((player) => !player.connected && !player.isBot) &&
    currentPlayerId === bot.id;

  if (!botTurn) {
    room.botDueAt = null;
    room.botThinkingAt = null;
    return;
  }

  if (!room.botDueAt) {
    room.botDueAt = Math.max(
      Date.now() + randomInt(1000, 3001),
      room.animationLockUntil + 1000,
    );
    room.botThinkingAt = room.botDueAt - 1000;
  }
}

function captureAnimationState(room) {
  if (!room.game) {
    return null;
  }
  return {
    hands: new Map(
      room.game.players.map((player) => [
        player.id,
        new Set(player.hand.map((card) => card.id)),
      ]),
    ),
    topCardId: room.game.discardPile[room.game.discardPile.length - 1]?.id,
  };
}

function describeMove(room, before, actorId, action) {
  if (!before || !room.game) {
    return { steps: [] };
  }

  const steps = [];
  const topCard = room.game.discardPile[room.game.discardPile.length - 1];
  if (action === "play" && topCard?.id !== before.topCardId) {
    steps.push({
      type: "play",
      actorId,
      card: topCard,
      calledShape: topCard.number === 20 ? room.game.activeShape : null,
    });
  }

  for (const player of room.game.players) {
    const oldHand = before.hands.get(player.id) ?? new Set();
    for (const card of player.hand) {
      if (!oldHand.has(card.id)) {
        steps.push({ type: "draw", playerId: player.id, card });
      }
    }
  }
  return { steps };
}

function publishRoom(io, roomManager, room, move) {
  for (const player of room.players) {
    if (!player.connected || !player.socketId) {
      continue;
    }

    const publicMove = move?.steps.length
      ? {
          steps: move.steps.map((step) => {
            if (step.type === "play") {
              return {
                type: "play",
                actorIsYou: step.actorId === player.id,
                card: step.card,
                calledShape: step.calledShape,
              };
            }
            const recipientIsYou = step.playerId === player.id;
            return {
              type: "draw",
              recipientIsYou,
              ...(recipientIsYou ? { card: step.card } : {}),
            };
          }),
        }
      : null;
    io.to(player.socketId).emit("room:state", {
      ...roomManager.getSnapshot(room, player.id),
      ...(publicMove ? { move: publicMove } : {}),
    });
  }
}
