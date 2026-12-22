import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

export async function atomicWriteFile(
  filePath: string,
  contents: string | Buffer,
  options: { mode?: number; backupSuffix?: (stamp: string) => string } = {},
): Promise<void> {
  const mode = options.mode ?? 0o600;
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tmp, "wx", mode);
    await handle.writeFile(contents);
    await handle.sync().catch(() => undefined);
    await handle.close();
    handle = undefined;
    await chmod(tmp, mode).catch(() => undefined);
    await rename(tmp, filePath);
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function backupFile(
  filePath: string,
  suffix: string,
  contents?: string,
): Promise<string | undefined> {
  try {
    const text = contents ?? (await readFile(filePath, "utf8"));
    const backup = `${filePath}${suffix}`;
    await atomicWriteFile(backup, text);
    return backup;
  } catch {
    return undefined;
  }
}
