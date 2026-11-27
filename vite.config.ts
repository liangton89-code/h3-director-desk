import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 主应用只负责前端壳；开发时由 server/index.mjs 以 middleware 模式挂载。
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true
  }
});
