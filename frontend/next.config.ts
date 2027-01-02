import type { NextConfig } from "next";

const backendOrigin = (process.env.PLANORA_API_ORIGIN ?? "http://localhost:3001").replace(/\/$/, "");

const nextConfig: NextConfig = {
  distDir: process.env.PLANORA_PLAYWRIGHT === "1" ? ".next-e2e" : ".next",
  devIndicators: { position: "bottom-right" },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${backendOrigin}/:path*` },
      // The backend's refresh and Google proof cookies use /auth paths.
      { source: "/auth/:path*", destination: `${backendOrigin}/auth/:path*` },
    ];
  },
  turbopack: {
    root: __dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
