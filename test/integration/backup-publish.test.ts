import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createBackup } from "../../src/server/maintenance/backup.js";
import { createTestStore } from "../helpers/store.js";

vi.mock("tar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("tar")>()),
  async create({ file }: { file: string }) {
    writeFileSync(file, "partial tar");
    throw new Error("No space left on device");
  },
}));

it("preserves existing output when tar fails after writing bytes", async () => {
  const t = await createTestStore();
  try {
    const dir = join(t.dataDir, "archives");
    mkdirSync(dir);
    const output = join(dir, "latest.tar");
    writeFileSync(output, "last good backup");
    await expect(createBackup(t.store, output)).rejects.toThrow(
      "No space left",
    );
    expect(readFileSync(output, "utf8")).toBe("last good backup");
    expect(readdirSync(dir)).toEqual(["latest.tar"]);
  } finally {
    await t.dispose();
  }
});
