import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 3D 导演台是主应用的子应用：构建产物落到 public/3d，由主服务以 /3d 前缀静态托管。
export default defineConfig({
  base: "/3d/",
  assetsInclude: ["**/*.fbx", "**/*.obj"],
  plugins: [react()],
  build: {
    outDir: "../public/3d",
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
  },
});
