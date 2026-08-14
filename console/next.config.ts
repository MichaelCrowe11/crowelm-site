import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // The console is deployed on its own origin. The marketing site at the repo
  // root stays a static page served by GitHub Pages and is not part of this build.
  outputFileTracingRoot: __dirname,
};

export default config;
