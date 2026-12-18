import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  // The shared config package ships TypeScript source.
  transpilePackages: ["@aevum-kit/aevum"],
  // `@stellar/stellar-sdk` is installed by the repo root (npm), while this
  // package's own tree is pnpm-managed. Without this root, Turbopack refuses to
  // resolve anything above `web/`.
  turbopack: {
    root: path.join(import.meta.dirname, ".."),
  },
  // Next 16 will not serve dev assets to an origin it was not told about, and
  // the preview runs behind the runtime's proxy host rather than localhost.
  allowedDevOrigins: ["work-1-ygiyypkrnyrzyzzt.prod-runtime.all-hands.dev"],
  // Keep security upgrades on the agent-assisted path.
  experimental: {
    agentUpgrade: "security",
  },
};

export default config;
