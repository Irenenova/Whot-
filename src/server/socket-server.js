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
  const io = new Server(httpServer, {
    cors: { origin: clientOrigin || true },
  });
  const botTimers = new Map();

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

  function clearBotTimer(roomCode) {
    const timer = botTimers.get(roomCode);
    if (timer) {
      clearTimeout(timer);
      botTimers.delete(roomCode);
    }
    const room = roomManager.getRoom(roomCode);
    if (room) {
      room.botThinking = false;
    }
  }

  function publishRoom(room, move) {
    if (room.status !== "playing" || room.game.winnerId) {
      clearBotTimer(room.code);
    }
    if (move?.steps.length) {
      room.animationLockUntil = Date.now() + move.steps.length * 600 + 80;
    }
    emitRoomState(io.sockets, room, roomManager);
    if (move?.steps.length) {
      emitRoomMove(io.sockets, room, move);
    }
    scheduleBotTurn(room);
  }

  function scheduleBotTurn(room) {
    const bot = room?.players.find((player) => player.isBot);
    if (
      !bot ||
      room.status !== "playing" ||
      room.game.winnerId ||
      room.players.some((player) => !player.connected) ||
      room.game.players[room.game.currentPlayerIndex].id !== bot.id ||
      botTimers.has(room.code)
    ) {
      return;
    }

    const delay = Math.max(randomInt(0, 2001), room.animationLockUntil - Date.now());
    const timer = setTimeout(() => {
      const currentRoom = roomManager.getRoom(room.code);
      if (!currentRoom || currentRoom.status !== "playing") {
        botTimers.delete(room.code);
        return;
      }

      currentRoom.botThinking = true;
      for (const player of currentRoom.players) {
        if (!player.isBot && player.connected && player.socketId) {
          io.to(player.socketId).emit("room:bot-thinking");
        }
      }

      const moveTimer = setTimeout(() => {
        botTimers.delete(room.code);
        currentRoom.botThinking = false;
        const before = captureAnimationState(currentRoom);
        const bot = currentRoom.players.find((player) => player.isBot);
        try {
          const updatedRoom = roomManager.playBotTurn(room.code);
          if (updatedRoom) {
            const move = describeMove(updatedRoom, before, bot?.id, "play");
            publishRoom(updatedRoom, move);
          }
        } catch (error) {
          console.error("Bot turn failed:", error);
          for (const player of currentRoom.players) {
            if (player.connected && player.socketId) {
              io.to(player.socketId).emit("room:error", {
                code: "BOT_MOVE_FAILED",
                message: "The bot could not complete its turn. Please try again.",
              });
            }
          }
        }
      }, 1000);
      botTimers.set(room.code, moveTimer);
    }, delay);
    botTimers.set(room.code, timer);
  }

  io.on("connection", (socket) => {
    registerRoomEvent(socket, roomManager, publishRoom, "room:create", (payload) =>
      roomManager.createRoom(payload?.nickname, socket.id),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "room:create-bot", (payload) =>
      roomManager.createBotRoom(payload?.nickname, socket.id),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "room:join", (payload) =>
      roomManager.joinRoom(payload?.roomCode, payload?.nickname, socket.id),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "room:reconnect", (payload) =>
      roomManager.reconnectRoom(
        payload?.roomCode,
        payload?.playerId,
        socket.id,
      ),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "room:leave", (payload) =>
      roomManager.leaveRoom(payload?.roomCode, socket.id),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "game:play", (payload) =>
      withMove(roomManager, socket.id, payload, "play", () =>
        roomManager.playCard(
          payload?.roomCode,
          socket.id,
          payload?.cardId,
          payload?.declaredShape,
        ),
      ),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "game:draw", (payload) =>
      withMove(roomManager, socket.id, payload, "draw", () =>
        roomManager.drawCard(payload?.roomCode, socket.id),
      ),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "game:take-penalty", (payload) =>
      withMove(roomManager, socket.id, payload, "draw", () =>
        roomManager.takePenalty(payload?.roomCode, socket.id),
      ),
    );
    registerRoomEvent(socket, roomManager, publishRoom, "game:rematch", (payload) => ({
      room: roomManager.requestRematch(payload?.roomCode, socket.id),
    }));

    socket.on("disconnect", () => {
      const room = roomManager.disconnectSocket(socket.id);
      if (room) {
        clearBotTimer(room.code);
        publishRoom(room);
      }
    });
  });

  return {
    app,
    httpServer,
    io,
    roomManager,
    close() {
      for (const timer of botTimers.values()) {
        clearTimeout(timer);
      }
      botTimers.clear();
      roomManager.dispose();
      return new Promise((resolve, reject) => {
        io.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

function registerRoomEvent(socket, roomManager, publishRoom, eventName, action) {
  socket.on(eventName, (payload, acknowledge) => {
    try {
      const result = action(payload);
      if (typeof acknowledge === "function") {
        acknowledge({
          ok: true,
          ...(result.room ? { roomCode: result.room.code } : {}),
          ...(result.playerId ? { playerId: result.playerId } : {}),
        });
      }
      if (result.replacedSocketId && result.replacedSocketId !== socket.id) {
        socket.nsp.sockets.get(result.replacedSocketId)?.disconnect(true);
      }
      if (result.room) {
        publishRoom(result.room, result.move);
      }
    } catch (error) {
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
    }
  });
}

function withMove(roomManager, socketId, payload, action, perform) {
  const room = roomManager.getRoom(payload?.roomCode);
  const actor = room?.players.find((player) => player.socketId === socketId);
  const before = room ? captureAnimationState(room) : null;
  const updatedRoom = perform();
  return {
    room: updatedRoom,
    move: describeMove(updatedRoom, before, actor?.id, action),
  };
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

function emitRoomState(namespace, room, roomManager) {
  for (const player of room.players) {
    if (!player.connected || !player.socketId) {
      continue;
    }
    const recipient = namespace.sockets.get(player.socketId);
    recipient?.emit("room:state", roomManager.getSnapshot(room, player.id));
  }
}

function emitRoomMove(namespace, room, move) {
  for (const player of room.players) {
    if (!player.connected || !player.socketId) {
      continue;
    }
    const steps = move.steps.map((step) => {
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
    });
    namespace.sockets.get(player.socketId)?.emit("room:move", { steps });
  }
}
