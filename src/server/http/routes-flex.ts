import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import {
  FLEX_QUERY_ID_PATTERN,
  FLEX_TOKEN_PATTERN,
} from "../flex/endpoints.js";
import type { FlexSettingsPatch } from "../flex/repository.js";
import type { FlexService } from "../flex/service.js";

const MAX_RUNS = 50;
const DEFAULT_RUNS = 10;

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const SettingsBodySchema = z
  .object({
    enabled: z.boolean(),
    queryId: z.union([
      z.string().trim().regex(FLEX_QUERY_ID_PATTERN),
      z.null(),
    ]),
    intervalHours: z.number().int().min(0).max(168),
    timezone: z.union([z.string().min(1).max(64).refine(isTimeZone), z.null()]),
  })
  .partial()
  .strict();

const TokenBodySchema = z
  .object({ token: z.string().trim().regex(FLEX_TOKEN_PATTERN) })
  .strict();

const RunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_RUNS).default(DEFAULT_RUNS),
});

/**
 * Parses a body without ever echoing it: validation issues carry only the
 * failing field names, so a rejected token can never appear in a response.
 */
function parseBody<T>(schema: z.ZodType<T>, body: unknown, message: string): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const fields = [
    ...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? ""))),
  ].filter((field) => field !== "");
  throw new AppError(
    "INVALID_INPUT",
    fields.length === 0 ? message : `${message} (${fields.join(", ")})`,
    400,
  );
}

function toPatch(body: z.infer<typeof SettingsBodySchema>): FlexSettingsPatch {
  return {
    ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
    ...(body.queryId === undefined ? {} : { queryId: body.queryId }),
    ...(body.intervalHours === undefined
      ? {}
      : { intervalHours: body.intervalHours }),
    ...(body.timezone === undefined ? {} : { timezone: body.timezone }),
  };
}

/**
 * IBKR Flex fetch routes. Mutations pass the shared same-origin and Host
 * guards installed in `createApp`. The token is write-only: it is accepted by
 * `PUT /api/flex/token` and no route ever returns it, only `tokenConfigured`.
 */
export async function registerFlexRoutes(
  app: FastifyInstance,
  flex: FlexService,
): Promise<void> {
  app.get("/api/flex/settings", async () => ({ settings: flex.settings() }));

  app.put("/api/flex/settings", async (request) => {
    const patch = parseBody(
      SettingsBodySchema,
      request.body,
      "Flex settings are not valid. The query ID must be a number and the interval between 0 and 168 hours.",
    );
    return { settings: await flex.updateSettings(toPatch(patch)) };
  });

  app.put("/api/flex/token", async (request) => {
    const { token } = parseBody(
      TokenBodySchema,
      request.body,
      "Enter the Flex token exactly as Client Portal shows it.",
    );
    return { settings: await flex.setToken(token) };
  });

  app.delete("/api/flex/token", async () => ({
    settings: await flex.removeToken(),
  }));

  app.post("/api/flex/fetch", async (_request, reply) => {
    const started = await flex.fetchNow("manual");
    reply.code(202);
    return started;
  });

  app.get("/api/flex/runs", async (request) => {
    const { limit } = parseBody(
      RunsQuerySchema,
      request.query,
      "limit must be between 1 and 50.",
    );
    return { runs: flex.runs(limit) };
  });

  app.get("/api/flex/runs/:id/preview", async (request) => {
    const { id } = request.params as { id: string };
    return flex.runPreview(id);
  });
}
