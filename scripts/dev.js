import { networkInterfaces } from "node:os";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const serverPort = process.env.PORT ?? "3000";
const vitePort = process.env.VITE_PORT ?? "5173";
const lanAddress = getLanAddress();
const env = {
  ...process.env,
  HOST: "0.0.0.0",
  PORT: serverPort,
  VITE_PORT: vitePort,
  VITE_SOCKET_PATH: "/socket.io",
  WHOT_SERVER_URL:
    process.env.WHOT_SERVER_URL ?? `http://${lanAddress}:${serverPort}`,
};

const server = spawn(process.execPath, [path.join(root, "src/server/start.js")], {
  cwd: root,
  env,
  stdio: "inherit",
});
const client = spawn(
  process.execPath,
  [
    path.join(root, "node_modules/vite/bin/vite.js"),
    "--host",
    "0.0.0.0",
    "--port",
    env.VITE_PORT,
    "--strictPort",
  ],
  {
    cwd: root,
    env,
    stdio: "inherit",
  },
);
const children = [server, client];

console.log(`\nWhot phone test address: http://${lanAddress}:${env.VITE_PORT}`);
console.log("Keep this terminal open while testing. Press Ctrl+C to stop both servers.\n");

let stopping = false;
function stop(exitCode = 0) {
  if (stopping) {
    return;
  }
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  }
  process.exitCode = exitCode;
}

for (const child of children) {
  child.on("error", (error) => {
    console.error("Could not start a development service:", error);
    stop(1);
  });
  child.on("exit", (code) => {
    if (!stopping) {
      stop(code ?? 1);
    }
  });
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

function getLanAddress() {
  const addresses = [];
  for (const [interfaceName, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) {
        continue;
      }
      const priority = isPrivateAddress(entry.address) ? 0 : 1;
      const wifiPriority = /wi-?fi|wireless/i.test(interfaceName) ? 0 : 1;
      addresses.push({ address: entry.address, priority, wifiPriority });
    }
  }

  addresses.sort(
    (left, right) =>
      left.priority - right.priority || left.wifiPriority - right.wifiPriority,
  );
  if (addresses.length === 0) {
    throw new Error(
      "No non-loopback IPv4 address found. Connect to Wi-Fi and try again.",
    );
  }
  return addresses[0].address;
}

function isPrivateAddress(address) {
  return (
    /^10\./.test(address) ||
    /^192\.168\./.test(address) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(address)
  );
}
