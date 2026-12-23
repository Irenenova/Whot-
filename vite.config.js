import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const serverUrl = process.env.WHOT_SERVER_URL;

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: Number(process.env.VITE_PORT ?? 5173),
    strictPort: true,
    proxy: serverUrl
      ? {
          "/socket.io": {
            target: serverUrl,
            ws: true,
          },
        }
      : {},
  },
});
