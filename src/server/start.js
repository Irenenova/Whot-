import { createWhotServer } from "./socket-server.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const server = createWhotServer();

server.httpServer.listen(port, host, () => {
  console.log(`Whot server listening on ${host}:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close().then(() => process.exit(0));
  });
}
