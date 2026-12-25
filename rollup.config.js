import { readFileSync } from "node:fs";
import deckyPlugin from "@decky/rollup";
import { transform } from "esbuild";
import licenseNotices from "./scripts/license-notices.mjs";

function frontAssets() {
  return {
    name: "front-assets",
    generateBundle() {
      for (const name of ["front-hardware.webp", "front-hardware-lcd.webp", "front-rotor.webp", "front-fan-front.webp"]) {
        this.emitFile({
          type: "asset",
          fileName: name,
          source: readFileSync(new URL(`./src/assets/${name}`, import.meta.url)),
        });
      }
    },
  };
}

function minifyBundle() {
  return {
    name: "esbuild-minify",
    async renderChunk(code) {
      const result = await transform(code, {
        loader: "js",
        minify: true,
        legalComments: "none",
        target: "es2020",
      });
      return { code: result.code, map: null };
    },
  };
}

const config = deckyPlugin({ plugins: [frontAssets(), licenseNotices(), minifyBundle()] });
config.output = { ...config.output, sourcemap: false };
export default config;
