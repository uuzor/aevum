import type { NextConfig } from "next";

const config: NextConfig = {
  // The shared config package ships TypeScript source.
  transpilePackages: ["@aevum-kit/aevum"],
  // Keep security upgrades on the agent-assisted path.
  experimental: {
    agentUpgrade: "security",
  },
};

export default config;
