import { readFileSync } from "node:fs";
import deckyPlugin from "@decky/rollup";
import { transform } from "esbuild";
import licenseNotices from "./scripts/license-notices.mjs";

const PROD_DEV_PREVIEW_STUB = `
const AUTO_SPEC = {
  id: "auto",
  shortLabel: "Auto",
  board: null,
  batteryWh: null,
  chargeDesignMah: null,
  nullBatteryTemp: false,
  nonDeckFan: false,
  fallbackFanRpm: 0,
};
const DISABLED_STATE = { enabled: false, preset: "auto", spec: AUTO_SPEC };
export const DEV_DEVICE_PRESETS = [];
export const isDevPreviewEnabled = () => false;
export const getDevDevicePreview = () => "auto";
export const getDevDevicePresetSpec = () => AUTO_SPEC;
export const setDevDevicePreview = () => {};
export const cycleDevDevicePreview = () => "auto";
export const notifyDevPreviewEnvironmentChanged = () => {};
export const useDevDevicePreview = () => DISABLED_STATE;
export const applyDevDevicePreview = (_preset, snapshot, powerInfo, topology) => ({ snapshot, powerInfo, topology });
export const applyDevTimelinePreview = (_preset, timeline) => timeline;
export const applyDevGamepadListPreview = (_preset, devices) => devices;
export const applyDevBatteryHealthPreview = (_preset, history) => history;
`;

function devPreviewGate() {
  const enabled = process.env.PT_DEV_PREVIEW === "1";
  return {
    name: "dev-preview-gate",
    transform(code, id) {
      const cleanId = id.split("?")[0].replaceAll("\\", "/");
      if (!cleanId.endsWith("/src/devPreview.ts")) return null;
      if (!enabled) {
        return { code: PROD_DEV_PREVIEW_STUB, map: null };
      }
      if (!/BUILD_DEV_PREVIEW\s*=\s*null/.test(code)) {
        throw new Error("Expected BUILD_DEV_PREVIEW = null in compiled src/devPreview.ts");
      }
      return {
        code: code.replace(/BUILD_DEV_PREVIEW\s*=\s*null/, "BUILD_DEV_PREVIEW = true"),
        map: null,
      };
    },
  };
}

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

const config = deckyPlugin({ plugins: [devPreviewGate(), frontAssets(), licenseNotices(), minifyBundle()] });
config.output = { ...config.output, sourcemap: false };
export default config;
