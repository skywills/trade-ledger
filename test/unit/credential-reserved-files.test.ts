import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSecretResolver } from "../../src/server/ai/credentials.js";
import { FLEX_TOKEN_FILENAME } from "../../src/server/flex/token-store.js";

const dirs: string[] = [];
function secretsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ibkr-reserved-secret-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

describe("model credentials cannot read the Flex token", () => {
  it("refuses a file: reference to the mounted Flex token", async () => {
    const dir = secretsDir();
    const tokenPath = join(dir, FLEX_TOKEN_FILENAME);
    writeFileSync(tokenPath, "123456789012345678901234");
    const resolver = createSecretResolver({ env: {}, allowedFileRoots: [dir] });

    await expect(
      resolver.resolve(`file:${tokenPath}`, "cloud"),
    ).rejects.toMatchObject({ code: "CREDENTIAL_REF_NOT_ALLOWED" });
    expect(
      (await resolver.status(`file:${tokenPath}`, "cloud")).configured,
    ).toBe(false);
  });

  it("refuses a symlink that points at the Flex token", async () => {
    const dir = secretsDir();
    const tokenPath = join(dir, FLEX_TOKEN_FILENAME);
    writeFileSync(tokenPath, "123456789012345678901234");
    const alias = join(dir, "openai-key");
    symlinkSync(tokenPath, alias);
    const resolver = createSecretResolver({ env: {}, allowedFileRoots: [dir] });

    await expect(
      resolver.resolve(`file:${alias}`, "cloud"),
    ).rejects.toMatchObject({ code: "CREDENTIAL_REF_NOT_ALLOWED" });
    expect((await resolver.status(`file:${alias}`, "cloud")).configured).toBe(
      false,
    );
  });

  it("still resolves an ordinary model key in the same directory", async () => {
    const dir = secretsDir();
    const keyPath = join(dir, "openai-key");
    writeFileSync(keyPath, "sk-test\n");
    const resolver = createSecretResolver({ env: {}, allowedFileRoots: [dir] });

    expect(await resolver.resolve(`file:${keyPath}`, "cloud")).toBe("sk-test");
    expect((await resolver.status(`file:${keyPath}`, "cloud")).configured).toBe(
      true,
    );
  });
});
