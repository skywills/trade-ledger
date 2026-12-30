import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { AppError } from "../../shared/errors.js";
import { FLEX_TOKEN_PATTERN } from "./endpoints.js";

/**
 * Where the Flex token lives. Secrets never enter SQLite or a backup, so the
 * token is a file:
 *
 * - `mounted`: `<JOURNAL_SECRETS_DIR>/ibkr-flex-token`, the existing mounted
 *   secrets mechanism. It is operator-managed and normally read-only, so the
 *   API only reports it and refuses to replace or remove it.
 * - `stored`: `<DATA_DIR>/secrets/ibkr-flex-token`, written by the API with
 *   mode 0600 inside a 0700 directory. `secrets/` is not one of the backup's
 *   allowlisted roots, so an archive can never contain it.
 */
export const FLEX_SECRETS_DIRNAME = "secrets";
export const FLEX_TOKEN_FILENAME = "ibkr-flex-token";

export type FlexTokenSource = "none" | "stored" | "mounted";

export interface FlexTokenStatus {
  readonly configured: boolean;
  readonly source: FlexTokenSource;
}

export interface FlexTokenStore {
  status(): FlexTokenStatus;
  /** The token for an outbound request; never return this to a client. */
  read(): string | null;
  write(token: string): void;
  remove(): void;
}

export interface FlexTokenStoreOptions {
  readonly dataDir: string;
  readonly secretsDir?: string | undefined;
}

function readToken(path: string): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
  return FLEX_TOKEN_PATTERN.test(text) ? text : null;
}

function mountedError(): AppError {
  return new AppError(
    "FLEX_TOKEN_MOUNTED",
    "The Flex token is provided by a mounted secret file and cannot be changed here. Update or remove that file instead.",
    409,
  );
}

export function createFlexTokenStore(
  options: FlexTokenStoreOptions,
): FlexTokenStore {
  const storedDir = join(options.dataDir, FLEX_SECRETS_DIRNAME);
  const storedPath = join(storedDir, FLEX_TOKEN_FILENAME);
  const mountedPath =
    options.secretsDir === undefined
      ? null
      : join(options.secretsDir, FLEX_TOKEN_FILENAME);
  const mounted = (): boolean =>
    mountedPath !== null && existsSync(mountedPath);

  function read(): string | null {
    return readToken(mounted() ? (mountedPath as string) : storedPath);
  }

  return {
    read,
    status() {
      const configured = read() !== null;
      if (mounted()) return { configured, source: "mounted" };
      return { configured, source: configured ? "stored" : "none" };
    },
    write(token) {
      if (mounted()) throw mountedError();
      if (!FLEX_TOKEN_PATTERN.test(token)) {
        throw new AppError(
          "INVALID_INPUT",
          "The Flex token is not valid.",
          400,
        );
      }
      mkdirSync(storedDir, { recursive: true, mode: 0o700 });
      chmodSync(storedDir, 0o700);
      const pending = `${storedPath}.${process.pid}.tmp`;
      try {
        writeFileSync(pending, `${token}\n`, { mode: 0o600, flag: "w" });
        // An explicit chmod makes the mode independent of the process umask.
        chmodSync(pending, 0o600);
        renameSync(pending, storedPath);
      } finally {
        rmSync(pending, { force: true });
      }
    },
    remove() {
      if (mounted()) throw mountedError();
      rmSync(storedPath, { force: true });
    },
  };
}
