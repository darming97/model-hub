import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function pngSize(file: string): { width: number; height: number } {
  const data = readFileSync(file);
  expect(data.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

describe("模型坞 brand assets", () => {
  it("uses the 三轨入坞 palette and keeps the chosen centre track", () => {
    const mark = readFileSync(join(root, "brand/mark.svg"), "utf8");
    for (const color of ["#0E674E", "#F7F4E9", "#F0C477", "#8FC6B3"]) {
      expect(mark).toContain(color);
    }
    expect(mark).toContain('rx="23"');
    expect(mark.match(/<rect/g)).toHaveLength(5); // tile + dock + 3 tracks
  });

  it("generates branded app and tray assets from the SVG sources", () => {
    execFileSync(process.execPath, [join(root, "app/make-icons.mjs")], { cwd: root });
    expect(pngSize(join(root, "app/assets/icon.png"))).toEqual({ width: 1024, height: 1024 });
    expect(pngSize(join(root, "app/assets/tray-template.png"))).toEqual({ width: 22, height: 22 });
    expect(pngSize(join(root, "app/assets/tray-template@2x.png"))).toEqual({ width: 44, height: 44 });
    const template = readFileSync(join(root, "brand/mark-mono.svg"), "utf8");
    expect(template).not.toContain("#0E674E");
    expect(template).toContain("#000000");
  });
});
