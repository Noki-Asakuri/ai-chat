import { defineConfig } from "vite";

import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";

import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(
      process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.VERCEL_DEPLOYMENT_ID ?? "dev",
    ),
  },
  server: { port: 3000 },
  resolve: { tsconfigPaths: true },
  // Load Highlights' self-contained Wasm module directly instead of prebundling it.
  optimizeDeps: { exclude: ["@pierre/highlights"] },
  environments: {
    client: {
      build: {
        rolldownOptions: {
          // Inlining needs this set explicitly; nothing outside the bundle uses the entry's exports.
          preserveEntrySignatures: false,
          output: {
            // Copy small common chunks into the chunks that use them to save JS requests.
            codeSplitting: { inlineChunks: { maxSize: 64 * 1024, maxDuplicatedSize: 32 * 1024 } },
          },
        },
      },
    },
  },
  plugins: [
    devtools({ consolePiping: { levels: ["log"] } }),
    tanstackStart({ srcDirectory: "src", router: { routesDirectory: "app" } }),
    nitro({ compatibilityDate: "latest" }),
    tailwindcss(),

    viteReact({ compiler: true }),
  ],
});
