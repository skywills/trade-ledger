import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { readConfig } from "../../src/server/config.js";

async function freePort() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  socket.close();
  if (!address || typeof address === "string") throw new Error("Missing port");
  return address.port;
}

it.skipIf(process.platform === "win32").each(["SIGTERM", "SIGKILL"] as const)(
  "recovers the backup receipt after %s during an admitted backup",
  async (signal) => {
    const port = await freePort();
    const root = mkdtempSync(join(tmpdir(), "backup-signal-"));
    const dataDir = join(root, "data");
    const origin = `http://127.0.0.1:${port}`;
    mkdirSync(join(dataDir, "transcripts"), { recursive: true });
    writeFileSync(
      join(dataDir, "transcripts", "large.jsonl"),
      Buffer.alloc(12 * 1024 * 1024),
    );
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/server/main.ts"],
      {
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(port),
          DATA_DIR: dataDir,
          TMPDIR: root,
          ALLOWED_ORIGIN: origin,
        },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    const exited = once(child, "exit");
    try {
      const deadline = Date.now() + 10000;
      while (true) {
        if (child.exitCode !== null || Date.now() > deadline)
          throw new Error("Child did not start");
        const ready = await fetch(`${origin}/health/ready`).catch(() => null);
        if (ready?.ok) break;
        await delay(50);
      }
      const response = await fetch(`${origin}/api/maintenance/backups`, {
        method: "POST",
        headers: { origin },
      });
      expect(response.status).toBe(202);
      const { jobId } = await response.json();
      child.kill(signal);
      expect(await exited).toEqual(
        signal === "SIGTERM" ? [0, null] : [null, "SIGKILL"],
      );
      const restarted = await createApp(readConfig({ DATA_DIR: dataDir }));
      try {
        const listing = (
          await restarted.inject({ url: "/api/maintenance/backups" })
        ).json();
        if (signal === "SIGTERM") {
          expect(listing.latest).toMatchObject({
            id: jobId,
            status: "complete",
          });
          expect(listing.archives).toMatchObject([{ id: jobId }]);
          expect(readdirSync(join(dataDir, "backups"))).toEqual([
            `${jobId}.tar`,
          ]);
        } else {
          expect(listing.latest).toMatchObject({
            id: jobId,
            status: "interrupted",
          });
          expect(listing.archives).toEqual([]);
        }
      } finally {
        await restarted.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
  20000,
);
