import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Result } from "../../shared/contracts.js";
import { atomicWriteFile } from "./fs-utils.js";

export interface SecretCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
}

const secretFileSchema = z
  .object({
    version: z.literal(1),
    items: z.record(z.string(), z.string()),
  })
  .strict();

type SecretFile = z.infer<typeof secretFileSchema>;

function unavailable<T>(): Result<T> {
  return {
    ok: false,
    error: {
      code: "secret_unavailable",
      message: "系统安全存储不可用，模型坞不会把 API Key 以明文保存。",
    },
  };
}

export class SecretStore {
  readonly secretPath: string;

  constructor(
    dir: string,
    private readonly crypto: SecretCrypto,
  ) {
    this.secretPath = join(dir, "secrets.json");
  }

  private async loadFile(): Promise<Result<SecretFile>> {
    let text: string;
    try {
      text = await readFile(this.secretPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return { ok: true, value: { version: 1, items: {} } };
      }
      return unavailable();
    }
    try {
      return { ok: true, value: secretFileSchema.parse(JSON.parse(text)) };
    } catch {
      return unavailable();
    }
  }

  async has(providerId: string): Promise<boolean> {
    const result = await this.get(providerId);
    return result.ok && result.value !== undefined;
  }

  async get(providerId: string): Promise<Result<string | undefined>> {
    if (!this.crypto.isEncryptionAvailable()) return unavailable();
    const loaded = await this.loadFile();
    if (!loaded.ok) return loaded;
    const encoded = loaded.value.items[providerId];
    if (!encoded) return { ok: true, value: undefined };
    try {
      return {
        ok: true,
        value: this.crypto.decryptString(Buffer.from(encoded, "base64")),
      };
    } catch {
      return unavailable();
    }
  }

  async set(providerId: string, apiKey: string): Promise<Result<void>> {
    if (!this.crypto.isEncryptionAvailable()) return unavailable();
    const key = apiKey.trim();
    if (!key) {
      return {
        ok: false,
        error: { code: "invalid_state", message: "API Key 不能为空。" },
      };
    }
    const loaded = await this.loadFile();
    if (!loaded.ok) return loaded;
    let cipher: Buffer;
    try {
      cipher = this.crypto.encryptString(key);
    } catch {
      return unavailable();
    }
    const next: SecretFile = {
      version: 1,
      items: {
        ...loaded.value.items,
        [providerId]: cipher.toString("base64"),
      },
    };
    try {
      await atomicWriteFile(this.secretPath, `${JSON.stringify(next, null, 2)}\n`, {
        mode: 0o600,
      });
      return { ok: true, value: undefined };
    } catch {
      return unavailable();
    }
  }

  async delete(providerId: string): Promise<Result<void>> {
    const loaded = await this.loadFile();
    if (!loaded.ok) return loaded;
    if (!(providerId in loaded.value.items)) return { ok: true, value: undefined };
    const items = { ...loaded.value.items };
    delete items[providerId];
    try {
      await atomicWriteFile(this.secretPath, `${JSON.stringify({ version: 1, items }, null, 2)}\n`, {
        mode: 0o600,
      });
      return { ok: true, value: undefined };
    } catch {
      return unavailable();
    }
  }
}
