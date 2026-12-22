#!/usr/bin/env node
// Generates all runtime icon assets from the committed logo sources in /brand.
// Uses @resvg/resvg-js so the SVG is the single source of truth on every OS.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..");
const brandDir = path.join(projectRoot, "brand");
const assetsDir = path.join(here, "assets");

function readBrand(name) {
  return fs.readFileSync(path.join(brandDir, name), "utf8");
}

function renderSvg(svg, size) {
  return new Resvg(svg, {
    fitTo: { mode: "width", value: size },
    font: { loadSystemFonts: false },
  })
    .render()
    .asPng();
}

function writeAsset(name, svg, sizes) {
  for (const size of sizes) {
    const suffix = size === sizes[0] ? "" : `@${size / sizes[0]}x`;
    fs.writeFileSync(path.join(assetsDir, `${name}${suffix}.png`), renderSvg(svg, size));
  }
}

fs.mkdirSync(assetsDir, { recursive: true });

const mark = readBrand("mark.svg");
const markMono = readBrand("mark-mono.svg");
const appIcon = readBrand("app-icon.svg");
const markIdle = markMono.replaceAll("#000000", "#8E8E93");

// Coloured tile for the legacy app and non-macOS trays.
writeAsset("tray-active", mark, [22, 44]);
writeAsset("tray-idle", markIdle, [22, 44]);
// macOS menu-bar template image: monochrome with alpha; the OS supplies the tint.
writeAsset("tray-template", markMono, [22, 44]);
// electron-builder reads this for macOS / Windows / Linux packaging.
fs.writeFileSync(path.join(assetsDir, "icon.png"), renderSvg(appIcon, 1024));

console.log(`Wrote branded icon assets to ${assetsDir}`);
