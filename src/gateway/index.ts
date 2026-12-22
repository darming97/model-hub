#!/usr/bin/env node
import { createGatewayServer } from "./server.js";
import type { GatewayConfigureMessage, GatewayToMainMessage } from "../shared/contracts.js";

const port = (process as unknown as { parentPort?: { on(type: "message", listener: (event: { data?: unknown } | unknown) => void): void; postMessage(message: unknown): void; start?(): void } }).parentPort;

if (!port) {
  console.error("model-hub gateway is started by the desktop app (Electron utilityProcess).");
  process.exitCode = 1;
} else {
  const args = process.argv.slice(2);
  const argValue = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const listenPort = Number(argValue("--port") ?? 8787);
  const listenHost = argValue("--host") ?? "127.0.0.1";
  const gateway = createGatewayServer({
    host: listenHost,
    port: Number.isInteger(listenPort) && listenPort >= 0 ? listenPort : 8787,
    log: (message) => send({ type: "log", level: "info", message }),
  });

  function send(message: GatewayToMainMessage): void {
    try {
      port!.postMessage(message);
    } catch {
      // Parent went away; the process will exit on its own.
    }
  }

  port.on("message", (event) => {
    const raw = (event as { data?: unknown })?.data ?? event;
    const message = raw as GatewayConfigureMessage;
    if (!message || typeof message !== "object" || message.type !== "configure") return;
    if (!listening) {
      send({ type: "fatal", message: "gateway is not listening; refusing route configuration" });
      return;
    }
    try {
      if (!Array.isArray(message.routes)) throw new Error("routes missing");
      if (typeof message.port === "number" && gateway.url()) {
        // Listening port is fixed for the lifetime of a supervisor-owned gateway.
      }
      gateway.configure(message.revision, message.routes);
      send({ type: "configured", revision: message.revision });
    } catch (error) {
      send({ type: "fatal", message: error instanceof Error ? error.message : String(error) });
    }
  });

  let listening = false;
  gateway
    .start()
    .then((address) => {
      listening = true;
      send({ type: "ready", host: address.host, port: address.port });
    })
    .catch((error) => {
      send({ type: "fatal", message: `gateway listen failed: ${error instanceof Error ? error.message : String(error)}` });
      // Do not stay alive accepting configure acknowledgements when no socket is listening.
      setTimeout(() => process.exit(1), 30).unref();
    });

  process.on("SIGTERM", () => {
    void gateway.close().finally(() => process.exit(0));
  });
  process.on("disconnect", () => {
    void gateway.close().finally(() => process.exit(0));
  });
}
