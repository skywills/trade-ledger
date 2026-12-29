import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { create, extract } from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { readConfig } from "../../src/server/config.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import {
  createBackup,
  listBackupEntries,
} from "../../src/server/maintenance/backup.js";
import {
  acquireDataDirLock,
  isDataDirLocked,
  OWNER_DB_FILENAME,
  RESTORE_MARKER_FILENAME,
} from "../../src/server/maintenance/lock.js";
import {
  restoreBackup,
  verifyBackup,
} from "../../src/server/maintenance/restore.js";
import { closeStore, openStore } from "../../src/server/storage/database.js";
import { CURRENT_SCHEMA_VERSION } from "../../src/server/storage/migrations.js";
import { fixtures } from "../fixtures/scenarios.js";
import { createTestStore } from "../helpers/store.js";

const tempRoots: string[] = [];
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

function trackTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    chmodRecursive(root);
    rmSync(root, { recursive: true, force: true });
  }
});

/** Restores write access so temp roots made read-only by a test can be removed. */
function chmodRecursive(dir: string): void {
  if (!existsSync(dir)) return;
  chmodSync(dir, 0o755);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) chmodRecursive(join(dir, entry.name));
  }
}

async function makeArchive(): Promise<string> {
  const { store, dispose } = await createTestStore();
  const archive = join(trackTemp("ibkr-hardening-out-"), "backup.tar");
  try {
    const preview = await previewImport(store, {
      filename: "spread.csv",
      bytes: fixtures.spread,
      timezone: "UTC",
    });
    await commitImport(store, preview.id);
    await createBackup(store, archive);
  } finally {
    await dispose();
  }
  return archive;
}

interface ManifestShape {
  schemaVersion: number;
  database: { path: string; sha256: string; size: number };
  files: Array<{ path: string; sha256: string; size: number }>;
}

/** Extracts an archive, lets the test mutate it, and repacks it. */
async function repack(
  archive: string,
  mutate: (staging: string) => void,
): Promise<string> {
  const staging = trackTemp("ibkr-hardening-stage-");
  await extract({ file: archive, cwd: staging });
  mutate(staging);
  const output = join(dirname(archive), `repacked-${Date.now()}.tar`);
  await create({ file: output, cwd: staging }, ["."]);
  return output;
}

/** Rewrites the manifest checksum of the staged database to match its bytes. */
function rehashDatabase(staging: string): void {
  const manifestPath = join(staging, "manifest.json");
  const manifest = JSON.parse(
    readFileSync(manifestPath, "utf8"),
  ) as ManifestShape;
  const dbPath = join(staging, "journal.sqlite");
  const entry = {
    path: "journal.sqlite",
    sha256: createHash("sha256").update(readFileSync(dbPath)).digest("hex"),
    size: statSync(dbPath).size,
  };
  manifest.database = entry;
  manifest.files = manifest.files.map((file) =>
    file.path === "journal.sqlite" ? entry : file,
  );
  writeFileSync(manifestPath, JSON.stringify(manifest));
}

function makeExistingTarget(): string {
  const targetDir = join(trackTemp("ibkr-hardening-target-"), "data");
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(join(targetDir, "keep-marker.txt"), "keep");
  return targetDir;
}

describe("restore hardening (R03)", () => {
  it.skipIf(isRoot || process.platform === "win32")(
    "requires write access to the owner database before publishing ownership",
    () => {
      const dir = trackTemp("ibkr-readonly-owner-");
      const ownerPath = join(dir, OWNER_DB_FILENAME);
      writeFileSync(ownerPath, "");
      chmodSync(ownerPath, 0o444);
      try {
        expect(() => acquireDataDirLock(dir)).toThrow(
          expect.objectContaining({ code: "DATA_DIR_LOCK_UNWRITABLE" }),
        );
        expect(existsSync(join(dir, "journal.lock"))).toBe(false);
      } finally {
        chmodSync(ownerPath, 0o644);
      }
    },
  );

  it.each([
    "",
    JSON.stringify({ pid: 2 ** 30, pidStart: "old" }),
    JSON.stringify({ guarded: true, pid: 2 ** 30 }),
  ])(
    "preserves an unverified legacy lock until offline recovery",
    (contents) => {
      const dir = trackTemp("ibkr-legacy-lock-");
      const path = join(dir, "journal.lock");
      writeFileSync(path, contents);
      expect(isDataDirLocked(dir)).toBe(true);
      expect(() => acquireDataDirLock(dir)).toThrow(
        expect.objectContaining({ code: "DATA_DIR_LOCKED" }),
      );
      expect(readFileSync(path, "utf8")).toBe(contents);
      rmSync(path);
      const lock = acquireDataDirLock(dir);
      try {
        expect(statSync(lock.path).isDirectory()).toBe(true);
      } finally {
        lock.release();
      }
    },
  );

  it("recovers a directory marker left during interrupted ownership publication", () => {
    const dir = trackTemp("ibkr-interrupted-lock-");
    const path = join(dir, "journal.lock");
    mkdirSync(path);
    const lock = acquireDataDirLock(dir);
    try {
      expect(isDataDirLocked(dir)).toBe(true);
    } finally {
      lock.release();
    }
    expect(existsSync(path)).toBe(false);
  });

  it("restores a new directory without moving the open SQLite rollback journal", async () => {
    const archive = await makeArchive();
    const dir = trackTemp("ibkr-empty-restore-");
    await restoreBackup(archive, dir);
    expect(
      readdirSync(dir).some((entry) => entry.startsWith(".pre-restore-")),
    ).toBe(false);
  });

  it("retains exclusive ownership through publication and process death", async () => {
    const dir = trackTemp("ibkr-lock-contention-");
    // Hold the same underlying transaction as a process that has acquired
    // ownership but has not yet published its diagnostic PID record.
    const child = spawn(
      process.execPath,
      [
        "-e",
        `const Database = require("better-sqlite3");
       const db = new Database(process.argv[1]);
       db.exec("BEGIN EXCLUSIVE");
       process.send("locked");
       process.on("message", () => {});`,
        join(dir, OWNER_DB_FILENAME),
      ],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    const exit = once(child, "exit");
    try {
      await once(child, "message");
      expect(() => acquireDataDirLock(dir)).toThrow(
        expect.objectContaining({ code: "DATA_DIR_LOCKED" }),
      );
    } finally {
      child.kill("SIGKILL");
      await exit;
    }
    const first = acquireDataDirLock(dir);
    first.release();
    const next = acquireDataDirLock(dir);
    try {
      first.release();
      expect(() => acquireDataDirLock(dir)).toThrow(
        expect.objectContaining({ code: "DATA_DIR_LOCKED" }),
      );
    } finally {
      next.release();
    }
  });

  it("holds the data-dir lock for the whole restore and releases it after", async () => {
    const archive = await makeArchive();
    const targetDir = makeExistingTarget();

    const pending = restoreBackup(archive, targetDir);
    expect(isDataDirLocked(targetDir)).toBe(true);
    expect(() => acquireDataDirLock(targetDir)).toThrow(
      expect.objectContaining({ code: "DATA_DIR_LOCKED" }),
    );
    await pending;
    expect(isDataDirLocked(targetDir)).toBe(false);
    expect(existsSync(join(targetDir, "journal.lock"))).toBe(false);
  });

  it("releases the lock when the restore is rejected", async () => {
    const archive = await makeArchive();
    const tampered = await repack(archive, (staging) => {
      writeFileSync(join(staging, "journal.sqlite"), "not a database");
    });
    const targetDir = makeExistingTarget();
    await expect(restoreBackup(tampered, targetDir)).rejects.toMatchObject({
      code: "BACKUP_INVALID",
    });
    expect(isDataDirLocked(targetDir)).toBe(false);
  });

  it("rejects an archive entry that the manifest does not list", async () => {
    const archive = await makeArchive();
    const withWal = await repack(archive, (staging) => {
      writeFileSync(join(staging, "journal.sqlite-wal"), "replayed pages");
    });
    const targetDir = makeExistingTarget();

    await expect(restoreBackup(withWal, targetDir)).rejects.toMatchObject({
      code: "BACKUP_INVALID",
      message: expect.stringContaining("journal.sqlite-wal"),
    });
    expect(existsSync(join(targetDir, "journal.sqlite-wal"))).toBe(false);
    expect(readFileSync(join(targetDir, "keep-marker.txt"), "utf8")).toBe(
      "keep",
    );
  });

  it("rejects a database snapshot that is not a valid SQLite file", async () => {
    const archive = await makeArchive();
    const garbage = await repack(archive, (staging) => {
      writeFileSync(join(staging, "journal.sqlite"), "x".repeat(8192));
      rehashDatabase(staging);
    });
    const targetDir = makeExistingTarget();

    await expect(restoreBackup(garbage, targetDir)).rejects.toMatchObject({
      code: "BACKUP_INVALID",
    });
    expect(readFileSync(join(targetDir, "keep-marker.txt"), "utf8")).toBe(
      "keep",
    );
  });

  it("reads the schema version from the database file, not the manifest", async () => {
    const archive = await makeArchive();
    const newer = await repack(archive, (staging) => {
      const db = new Database(join(staging, "journal.sqlite"));
      db.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      ).run(CURRENT_SCHEMA_VERSION + 1, new Date().toISOString());
      db.pragma("journal_mode = DELETE");
      db.close();
      rehashDatabase(staging);
    });
    const targetDir = makeExistingTarget();

    await expect(restoreBackup(newer, targetDir)).rejects.toMatchObject({
      code: "BACKUP_INVALID",
      message: expect.stringContaining("schema version"),
    });
    expect(readFileSync(join(targetDir, "keep-marker.txt"), "utf8")).toBe(
      "keep",
    );
  });

  it.skipIf(isRoot)(
    "restores into a mount-point style data dir whose parent is read-only",
    async () => {
      const archive = await makeArchive();
      const parent = trackTemp("ibkr-hardening-mount-");
      const targetDir = join(parent, "data");
      const existing = openStore(targetDir);
      await closeStore(existing);
      writeFileSync(join(targetDir, "keep-marker.txt"), "keep");
      chmodSync(parent, 0o555);

      try {
        await restoreBackup(archive, targetDir);
      } finally {
        chmodSync(parent, 0o755);
      }

      expect(readdirSync(parent)).toEqual(["data"]);
      const entries = readdirSync(targetDir);
      expect(entries).toContain("journal.sqlite");
      expect(entries).not.toContain("keep-marker.txt");
      expect(entries.some((name) => name.startsWith(".restore-staging"))).toBe(
        false,
      );
      const preRestore = entries.filter((name) =>
        name.startsWith(".pre-restore-"),
      );
      expect(preRestore).toHaveLength(1);
      const preRestoreDir = join(targetDir, preRestore[0] as string);
      expect(readFileSync(join(preRestoreDir, "keep-marker.txt"), "utf8")).toBe(
        "keep",
      );
      expect(existsSync(join(preRestoreDir, "journal.sqlite"))).toBe(true);
      expect(existsSync(join(preRestoreDir, "journal.lock"))).toBe(false);
      expect(existsSync(join(preRestoreDir, OWNER_DB_FILENAME))).toBe(false);

      const restored = openStore(targetDir);
      try {
        const count = restored.db
          .prepare("SELECT COUNT(*) AS count FROM imports")
          .get() as { count: number };
        expect(count.count).toBe(1);
        const next = join(trackTemp("ibkr-hardening-next-"), "next.tar");
        await createBackup(restored, next);
        const archived = await listBackupEntries(next);
        expect(
          archived.some(
            (entry) =>
              entry.includes(".pre-restore-") ||
              entry.includes(".restore-staging-"),
          ),
        ).toBe(false);
      } finally {
        await closeStore(restored);
      }
    },
  );

  it("does not move earlier pre-restore backups into a later one", async () => {
    const archive = await makeArchive();
    const targetDir = makeExistingTarget();
    await restoreBackup(archive, targetDir);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await restoreBackup(archive, targetDir);

    const preRestore = readdirSync(targetDir).filter((name) =>
      name.startsWith(".pre-restore-"),
    );
    expect(preRestore).toHaveLength(2);
    for (const name of preRestore) {
      const inner = readdirSync(join(targetDir, name));
      expect(inner.some((entry) => entry.startsWith(".pre-restore-"))).toBe(
        false,
      );
    }
  });

  it.skipIf(isRoot)(
    "reports a filesystem failure as RESTORE_FAILED and rolls back the swap",
    async () => {
      const archive = await makeArchive();
      const targetDir = makeExistingTarget();
      // A directory without write permission cannot be re-parented, so moving
      // it aside fails mid-swap with EACCES.
      const stuck = join(targetDir, "zz-stuck");
      mkdirSync(stuck);
      writeFileSync(join(stuck, "inner.txt"), "inner");
      chmodSync(stuck, 0o555);

      let caught: unknown;
      try {
        await restoreBackup(archive, targetDir);
      } catch (error) {
        caught = error;
      } finally {
        chmodSync(stuck, 0o755);
      }
      expect(caught).toMatchObject({
        code: "RESTORE_FAILED",
        statusCode: 500,
        message: expect.stringContaining("EACCES"),
      });
      expect(readdirSync(targetDir).sort()).toEqual([
        OWNER_DB_FILENAME,
        "keep-marker.txt",
        "zz-stuck",
      ]);
      expect(isDataDirLocked(targetDir)).toBe(false);
    },
  );

  it("refuses to start on a data dir whose restore swap never finished", async () => {
    const dataDir = trackTemp("ibkr-hardening-marker-");
    writeFileSync(
      join(dataDir, RESTORE_MARKER_FILENAME),
      ".pre-restore-123-abc\n",
    );
    await expect(
      createApp(
        readConfig({
          DATA_DIR: dataDir,
          ALLOWED_ORIGIN: "http://localhost:3000",
        }),
      ),
    ).rejects.toMatchObject({ code: "RESTORE_INCOMPLETE" });
    expect(existsSync(join(dataDir, "journal.sqlite"))).toBe(false);
    expect(isDataDirLocked(dataDir)).toBe(false);
  });

  it("leaves no in-progress marker after a completed restore", async () => {
    const archive = await makeArchive();
    const target = makeExistingTarget();
    await restoreBackup(archive, target);
    expect(existsSync(join(target, RESTORE_MARKER_FILENAME))).toBe(false);
  });
});

it("rejects a checksummed archive inconsistent with its committed import", async () => {
  const archive = await makeArchive();
  let id = "";
  const altered = await repack(archive, (dir) => {
    const db = new Database(join(dir, "journal.sqlite"));
    try {
      id = db.prepare("SELECT id FROM imports").pluck().get() as string;
    } finally {
      db.close();
    }
    const path = join(dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as ManifestShape;
    const original = manifest.files.find((file) =>
      file.path.startsWith("originals/"),
    );
    if (!original) throw new Error("Missing fixture original");
    const bytes = Buffer.from("altered");
    writeFileSync(join(dir, original.path), bytes);
    original.sha256 = createHash("sha256").update(bytes).digest("hex");
    original.size = bytes.length;
    writeFileSync(path, JSON.stringify({ ...manifest, originals: [original] }));
  });
  const target = makeExistingTarget();
  const mismatch = {
    code: "BACKUP_INVALID",
    message: expect.stringContaining(id),
  };
  await expect(verifyBackup(altered)).rejects.toMatchObject(mismatch);
  await expect(restoreBackup(altered, target)).rejects.toMatchObject(mismatch);
  expect(readFileSync(join(target, "keep-marker.txt"), "utf8")).toBe("keep");
});

it("blocks CLI backup until an interrupted restore is recovered", () => {
  const dir = trackTemp("interrupted-");
  const marker = join(dir, RESTORE_MARKER_FILENAME);
  const archive = join(dir, "backup.tar");
  writeFileSync(marker, ".pre-restore-example");
  const run = () =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/server/maintenance/cli.ts",
        "backup",
        "--data-dir",
        dir,
        "--output",
        archive,
      ],
      { encoding: "utf8" },
    );
  const blocked = run();
  expect(blocked.status).toBe(1);
  expect(blocked.stderr).toMatch(/interrupted/);
  expect(existsSync(join(dir, "journal.sqlite"))).toBe(false);
  expect(existsSync(archive)).toBe(false);
  expect(readFileSync(marker, "utf8")).toBe(".pre-restore-example");
  rmSync(marker);
  expect(run().status).toBe(0);
  const verified = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/server/maintenance/cli.ts",
      "verify",
      "--archive",
      archive,
    ],
    { encoding: "utf8" },
  );
  expect(verified.status).toBe(0);
  expect(JSON.parse(verified.stdout)).toMatchObject({
    importCount: 0,
    decisionWatermark: 0,
  });
});
