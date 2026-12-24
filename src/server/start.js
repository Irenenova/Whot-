import { createClient } from "redis";
import { createWhotServer } from "./socket-server.js";
import { RedisRoomManager } from "./redis-room-manager.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const redisClient = process.env.UPSTASH_REDIS_URL
  ? createClient({ url: process.env.UPSTASH_REDIS_URL })
  : null;

if (redisClient) {
  redisClient.on("error", (error) => {
    console.error("Upstash Redis connection error:", error);
  });
  await redisClient.connect();
}

const server = createWhotServer({
  ...(redisClient ? { roomManager: new RedisRoomManager(redisClient) } : {}),
});

server.httpServer.listen(port, host, () => {
  console.log(`Whot server listening on ${host}:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    try {
      await server.close();
      await redisClient?.quit();
      process.exit(0);
    } catch (error) {
      console.error("Could not shut down the Whot server cleanly:", error);
      process.exit(1);
    }
  });
}
