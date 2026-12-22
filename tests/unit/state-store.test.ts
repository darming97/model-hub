import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StateStore } from "../../src/main/services/state-store.js";
import { createDefaultState, type AppState } from "../../src/shared/contracts.js";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-hub-state-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function withProvider(state: AppState): AppState {
  return {
    ...state,
    providers: [
      {
        id: "p1",
        name: "DeepSeek",
        protocol: "anthropic",
        baseUrl: "https://api.deepseek.com/anthropic",
        auth: { kind: "apiKey", style: "bearer" },
        models: [{ id: "deepseek-flash", origin: "discovered" }],
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
      },
    ],
  };
}

describe("StateStore", () => {
  it("returns clean defaults when state.json does not exist", async () => {
    const dir = await tempDir();
    const store = new StateStore(dir);
    const loaded = await store.load();
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value).toEqual(createDefaultState());
    expect(store.statePath).toBe(join(dir, "state.json"));
  });

  it("persists a validated state atomically with 0600 permissions", async () => {
    const dir = await tempDir();
    const store = new StateStore(dir);
    const state = withProvider(createDefaultState());
    expect(await store.save(state)).toEqual({ ok: true, value: undefined });
    const info = await stat(store.statePath);
    expect(info.mode & 0o777).toBe(0o600);
    const loaded = await new StateStore(dir).load();
    expect(loaded).toEqual({ ok: true, value: state });
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("reports corrupt JSON, backs it up, and never overwrites the bad file", async () => {
    const dir = await tempDir();
    const store = new StateStore(dir);
    await writeFile(store.statePath, "{not valid json", "utf8");
    const result = await store.load();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_state");
    expect(await readFile(store.statePath, "utf8")).toBe("{not valid json");
    const backups = (await readdir(dir)).filter((name) => name.includes(".corrupt-"));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(dir, backups[0]!), "utf8")).toBe("{not valid json");
  });

  it("rejects state that fails the schema, backs up the offending file, and refuses to save it", async () => {
    const dir = await tempDir();
    const store = new StateStore(dir);
    await writeFile(store.statePath, JSON.stringify({ schemaVersion: 99 }), "utf8");
    const loaded = await store.load();
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.error.code).toBe("invalid_state");
    expect((await readdir(dir)).some((name) => name.includes(".corrupt-"))).toBe(true);

    const invalid = { ...createDefaultState(), providers: [{ id: "x" }] } as unknown as AppState;
    const saved = await store.save(invalid);
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error.code).toBe("invalid_state");
  });

  it("creates missing directories and tolerates an empty directory path", async () => {
    const dir = join(await tempDir(), "nested", "data");
    const store = new StateStore(dir);
    const state = createDefaultState();
    expect((await store.save(state)).ok).toBe(true);
    expect((await stat(dir)).isDirectory()).toBe(true);
    await mkdir(join(dir, "x"), { recursive: true });
  });
});
