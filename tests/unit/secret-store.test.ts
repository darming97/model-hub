import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SecretStore, type SecretCrypto } from "../../src/main/services/secret-store.js";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-hub-secret-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeCrypto(available = true): SecretCrypto {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain).toString("hex")}`),
    decryptString: (cipher) => {
      const text = cipher.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("bad ciphertext");
      return Buffer.from(text.slice(4), "hex").toString("utf8");
    },
  };
}

describe("SecretStore", () => {
  it("stores only encrypted ciphertext in a 0600 file and round-trips a key", async () => {
    const dir = await tempDir();
    const store = new SecretStore(dir, fakeCrypto());
    expect(await store.get("p1")).toEqual({ ok: true, value: undefined });
    expect(await store.set("p1", "sk-very-secret")).toEqual({ ok: true, value: undefined });
    expect(await store.has("p1")).toBe(true);
    expect(await store.get("p1")).toEqual({ ok: true, value: "sk-very-secret" });
    const raw = await readFile(store.secretPath, "utf8");
    expect(raw).not.toContain("sk-very-secret");
    expect(raw).not.toContain("656e633a");
    expect((await stat(store.secretPath)).mode & 0o777).toBe(0o600);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("updates and deletes individual keys without touching other providers", async () => {
    const dir = await tempDir();
    const store = new SecretStore(dir, fakeCrypto());
    await store.set("p1", "one");
    await store.set("p2", "two");
    await store.set("p1", "updated");
    expect(await store.get("p1")).toEqual({ ok: true, value: "updated" });
    expect(await store.get("p2")).toEqual({ ok: true, value: "two" });
    expect(await store.delete("p1")).toEqual({ ok: true, value: undefined });
    expect(await store.has("p1")).toBe(false);
    expect(await store.get("p1")).toEqual({ ok: true, value: undefined });
    expect(await store.get("p2")).toEqual({ ok: true, value: "two" });
    const raw = await readFile(store.secretPath, "utf8");
    expect(raw).not.toContain("updated");
    expect(raw).not.toContain("two");
  });

  it("refuses to save when safeStorage is unavailable and never writes plaintext", async () => {
    const dir = await tempDir();
    const store = new SecretStore(dir, fakeCrypto(false));
    const result = await store.set("p1", "sk-very-secret");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("secret_unavailable");
    await expect(stat(store.secretPath)).rejects.toThrow();
    expect((await store.get("p1")).ok).toBe(false);
  });

  it("rejects empty keys and reports corrupt secret files cleanly", async () => {
    const dir = await tempDir();
    const store = new SecretStore(dir, fakeCrypto());
    expect((await store.set("p1", "   ")).ok).toBe(false);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(store.secretPath, "{oops", "utf8");
    const result = await store.get("p1");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("secret_unavailable");
  });
});
