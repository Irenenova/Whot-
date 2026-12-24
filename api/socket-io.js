import { createServer } from "node:http";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import { RedisRoomManager } from "../src/server/redis-room-manager.js";
import { attachWhotSocketServer } from "../src/server/socket-server.js";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) {
  throw new Error("REDIS_URL must be set for the Socket.IO function.");
}

const publisher = createClient({ url: redisUrl });
const subscriber = publisher.duplicate();
publisher.on("error", (error) => {
  console.error("Upstash Redis publisher error:", error);
});
subscriber.on("error", (error) => {
  console.error("Upstash Redis subscriber error:", error);
});
await Promise.all([publisher.connect(), subscriber.connect()]);

const server = createServer();
server.on("upgrade", (req) => console.log("upgrade:", req.url));
server.on("request", (req) => console.log("request:", req.url));

attachWhotSocketServer({
  httpServer: server,
  roomManager: new RedisRoomManager(publisher),
  adapter: createAdapter(publisher, subscriber, { key: "whot:socket.io" }),
  socketOptions: {
    path: "/api/socket-io/socket.io",
    transports: ["websocket"],
  },
});

export default server;