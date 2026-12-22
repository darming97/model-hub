import { utilityProcess, type UtilityProcess } from "electron";
import type {
  GatewayConfigureMessage,
  GatewayRoute,
  GatewayRuntimeStatus,
  GatewayToMainMessage,
  UsageSummary,
} from "../../shared/contracts.js";
import type { GatewayPort } from "./app-service.js";

export interface GatewaySupervisorOptions {
  entryPath: string;
  host?: string;
  port: number;
  log?: (message: string) => void;
  onStatus?: () => void;
}

export class GatewaySupervisor implements GatewayPort {
  private readonly entryPath: string;
  private readonly host: string;
  private readonly configuredPort: number;
  private readonly log: (message: string) => void;
  private readonly onStatus?: () => void;
  private child: UtilityProcess | undefined;
  private currentStatus: GatewayRuntimeStatus = { state: "stopped", revision: 0, routeCount: 0 };
  private pending = new Map<number, { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readyWaiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  private lastUsage: UsageSummary | undefined;
  private healthTimer: NodeJS.Timeout | undefined;

  constructor(options: GatewaySupervisorOptions) {
    this.entryPath = options.entryPath;
    this.host = options.host ?? "127.0.0.1";
    this.configuredPort = options.port;
    this.log = options.log ?? (() => {});
    this.onStatus = options.onStatus;
  }

  status(): GatewayRuntimeStatus {
    return { ...this.currentStatus };
  }

  usage(): UsageSummary | undefined {
    return this.lastUsage ? structuredClone(this.lastUsage) : undefined;
  }

  private updateStatus(next: GatewayRuntimeStatus): void {
    this.currentStatus = next;
    this.onStatus?.();
  }

  private rejectPending(error: Error): void {
    for (const [revision, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(revision);
    }
  }

  private handleMessage(message: GatewayToMainMessage): void {
    if (!message || typeof message !== "object") return;
    switch (message.type) {
      case "ready": {
        this.updateStatus({
          state: "running",
          revision: this.currentStatus.revision,
          routeCount: this.currentStatus.routeCount,
        });
        for (const waiter of this.readyWaiters.splice(0)) waiter.resolve();
        void this.pollHealth();
        break;
      }
      case "configured": {
        const pending = this.pending.get(message.revision);
        if (pending) {
          clearTimeout(pending.timer);
          pending.resolve();
          this.pending.delete(message.revision);
          this.updateStatus({
            state: "running",
            revision: message.revision,
            routeCount: this.currentStatus.routeCount,
          });
        }
        break;
      }
      case "fatal": {
        const error = new Error(message.message);
        this.updateStatus({
          ...this.currentStatus,
          state: "failed",
          error: { code: "gateway_config_failed", message: message.message },
        });
        this.rejectPending(error);
        for (const waiter of this.readyWaiters.splice(0)) waiter.reject(error);
        break;
      }
      case "log":
        this.log(message.message);
        break;
    }
  }

  async start(): Promise<void> {
    if (this.child) return;
    this.updateStatus({ state: "starting", revision: this.currentStatus.revision, routeCount: this.currentStatus.routeCount });
    const child = utilityProcess.fork(
      this.entryPath,
      ["--port", String(this.configuredPort), "--host", this.host],
      { serviceName: "model-hub-gateway", stdio: "pipe", env: { ...process.env } },
    );
    this.child = child;
    child.on("message", (message: unknown) => {
      this.handleMessage(message as GatewayToMainMessage);
    });
    child.on("exit", (code) => {
      if (this.child === child) {
        this.child = undefined;
        const exitError = new Error(`gateway exited (code ${code ?? "?"})`);
        this.rejectPending(exitError);
        for (const waiter of this.readyWaiters.splice(0)) waiter.reject(exitError);
        const wasStopping = this.currentStatus.state === "stopped";
        if (!wasStopping) {
          this.updateStatus({
            ...this.currentStatus,
            state: "failed",
            error: { code: "gateway_config_failed", message: `本地网关进程已退出（code ${code ?? "?"}）。` },
          });
        }
        this.stopHealthPolling();
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => this.log(chunk.toString().trim()));
    child.stdout?.on("data", (chunk: Buffer) => this.log(chunk.toString().trim()));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("gateway did not become ready in time"));
      }, 8000);
      this.readyWaiters.push({
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  async configure(routes: GatewayRoute[], revision: number): Promise<void> {
    if (!this.child) throw new Error("gateway is not running");
    const message: GatewayConfigureMessage = {
      type: "configure",
      revision,
      routes,
      host: "127.0.0.1",
      port: this.configuredPort,
    };
    const ack = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(revision);
        reject(new Error("gateway did not acknowledge the route configuration in time"));
      }, 3000);
      this.pending.set(revision, { resolve, reject, timer });
    });
    this.child.postMessage(message);
    await ack;
    this.updateStatus({
      state: "running",
      revision,
      routeCount: routes.length,
    });
  }

  private stopHealthPolling(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = undefined;
    }
  }

  private async pollHealth(): Promise<void> {
    if (this.healthTimer) return;
    const poll = async () => {
      if (!this.child) return;
      try {
        const response = await fetch(`http://${this.host}:${this.configuredPort}/health`, {
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok) {
          const body = (await response.json()) as { usage?: UsageSummary };
          const previousUsage = this.lastUsage ? JSON.stringify(this.lastUsage) : "";
          if (body.usage) this.lastUsage = body.usage;
          let changed = (this.lastUsage ? JSON.stringify(this.lastUsage) : "") !== previousUsage;
          if (this.currentStatus.state === "unhealthy") {
            this.updateStatus({ ...this.currentStatus, state: "running", error: undefined });
            changed = false;
          }
          if (changed) this.onStatus?.();
        }
      } catch {
        // Startup/transient errors are tolerated; the status stays whatever configure/ready set it to.
      }
    };
    await poll();
    this.healthTimer = setInterval(() => void poll(), 2000);
    this.healthTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopHealthPolling();
    const child = this.child;
    if (!child) {
      this.updateStatus({ state: "stopped", revision: this.currentStatus.revision, routeCount: 0 });
      return;
    }
    this.updateStatus({ state: "stopped", revision: this.currentStatus.revision, routeCount: 0 });
    this.rejectPending(new Error("gateway stopped"));
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once("exit", finish);
      setTimeout(() => {
        child.kill();
        finish();
      }, 2000).unref();
      child.kill();
    });
    this.child = undefined;
  }
}
