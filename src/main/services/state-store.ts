import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createDefaultState,
  type AppState,
  type Result,
} from "../../shared/contracts.js";
import { appStateSchema } from "../../shared/schemas.js";
import { atomicWriteFile, backupFile } from "./fs-utils.js";

export class StateStore {
  readonly statePath: string;
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    this.statePath = join(dir, "state.json");
  }

  async load(): Promise<Result<AppState>> {
    let text: string;
    try {
      text = await readFile(this.statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return { ok: true, value: createDefaultState() };
      }
      return {
        ok: false,
        error: { code: "invalid_state", message: "读取本地状态文件失败。" },
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      await backupFile(this.statePath, `.corrupt-${Date.now()}`, text);
      return {
        ok: false,
        error: { code: "invalid_state", message: "本地状态文件不是有效 JSON，已备份原文件。" },
      };
    }

    const validated = appStateSchema.safeParse(parsed);
    if (!validated.success) {
      await backupFile(this.statePath, `.corrupt-${Date.now()}`, text);
      return {
        ok: false,
        error: { code: "invalid_state", message: "本地状态文件版本或字段不受支持，已备份原文件。" },
      };
    }
    return { ok: true, value: validated.data as AppState };
  }

  async save(state: AppState): Promise<Result<void>> {
    const validated = appStateSchema.safeParse(state);
    if (!validated.success) {
      return {
        ok: false,
        error: { code: "invalid_state", message: "拒绝写入不符合结构的状态。" },
      };
    }
    try {
      await atomicWriteFile(this.statePath, `${JSON.stringify(state, null, 2)}\n`, {
        mode: 0o600,
      });
      return { ok: true, value: undefined };
    } catch {
      return {
        ok: false,
        error: { code: "state_write_failed", message: "写入本地状态文件失败。" },
      };
    }
  }
}
