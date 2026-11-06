import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    host: "127.0.0.1",
    // Same-origin API in dev, so session cookies just work. The Host header is passed through unchanged: the API
    // refuses changes whose Origin doesn't match it (cross-site request protection, docs/security.md).
    proxy: {
      "/api": { target: "http://127.0.0.1:3000", changeOrigin: false },
      "/socket.io": { target: "http://127.0.0.1:3000", ws: true, changeOrigin: false },
    },
  },
});
