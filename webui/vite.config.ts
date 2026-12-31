import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "../dist/webui", emptyOutDir: true },
  server: { proxy: { "/api": { target: "http://localhost:3000", changeOrigin: false } } }
});
