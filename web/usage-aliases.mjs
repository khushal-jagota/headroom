import { fileURLToPath } from "node:url";

/** One resolver map keeps literal T3 imports identical in every browser host. */
export const usageAliases = {
  "@t3tools/contracts": fileURLToPath(new URL("./src/lib/usage/contracts/index.ts", import.meta.url)),
  "vite-plus/test": "vitest",
};
