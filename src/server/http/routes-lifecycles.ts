import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageSlice, parsePageParams } from "../../shared/api.js";
import { AppError } from "../../shared/errors.js";
import { previewProposal } from "../ai/proposal-preview.js";
import { ProposalSchema } from "../ai/proposals.js";
import { checkBuild } from "../analytics/details.js";
import { campaignDividends } from "../analytics/income.js";
import { readAnalyticsSnapshot } from "../analytics/snapshot.js";
import { decisionWatermark } from "../decisions/service.js";
import { connectionExecutionKeys } from "../lifecycles/connection-executions.js";
import {
  lifecycleContext,
  readQueue,
  readSimplePage,
} from "../lifecycles/list.js";
import {
  selectCampaignDetail,
  selectLifecycleDetail,
} from "../lifecycles/queries.js";
import type { Store } from "../storage/database.js";
export async function registerLifecycleRoutes(
  app: FastifyInstance,
  store: Store,
): Promise<void> {
  const snapshot = (request: FastifyRequest) =>
    store.db.transaction(() => {
      const snapshot = readAnalyticsSnapshot(store);
      const query = request.query as Record<string, unknown>;
      if (
        query.expectedBuildId !== undefined &&
        typeof query.expectedBuildId !== "string"
      )
        throw new AppError(
          "INVALID_INPUT",
          "expectedBuildId must be a string.",
          400,
        );
      checkBuild(snapshot, query.expectedBuildId as string | undefined);
      return {
        snapshot,
        meta: {
          buildId: snapshot.buildId,
          ledgerId: snapshot.ledgerId,
          stale: snapshot.stale,
          generatedAt: snapshot.generatedAt,
          watermark: decisionWatermark(store),
          rebuildRequired:
            !!snapshot.projection && !snapshot.projection.lifecycles,
        },
      };
    })();
  app.post("/api/lifecycles/connection-preview", async (request) => {
    const input = z
      .object({
        proposal: ProposalSchema,
        expectedBuildId: z.string().min(1),
        expectedWatermark: z.number().int().nonnegative(),
      })
      .safeParse(request.body);
    if (
      !input.success ||
      ![
        "lifecycle_attachment",
        "lifecycle_membership",
        "lifecycle_attachment_rejection",
      ].includes(input.data.proposal.kind)
    )
      throw new AppError(
        "INVALID_INPUT",
        "Choose a current call connection to review.",
        400,
      );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    timer.unref();
    try {
      return await previewProposal(
        store,
        input.data.proposal,
        {
          buildId: input.data.expectedBuildId,
          watermark: input.data.expectedWatermark,
        },
        { signal: controller.signal },
      );
    } finally {
      clearTimeout(timer);
    }
  });
  app.get("/api/lifecycles", (request) => {
    const query = request.query as Record<string, unknown>;
    const page =
      query.page !== undefined || query.pageSize !== undefined
        ? parsePageParams(query)
        : null;
    const options = z
      .object({
        scope: z.enum(["connections", "review"]).optional(),
        strategyId: z.string().min(1).optional(),
        relatedId: z.string().min(1).optional(),
      })
      .safeParse(query);
    if (!options.success)
      throw new AppError("INVALID_INPUT", "Invalid lifecycle scope.", 400);
    const { scope, relatedId, strategyId } = options.data;
    if ([page, scope, strategyId, relatedId].filter(Boolean).length > 1)
      throw new AppError("INVALID_INPUT", "Choose one lifecycle scope.", 400);
    if (
      (query.reviewPage !== undefined && scope !== "review") ||
      (query.issuePage !== undefined && !page)
    )
      throw new AppError("INVALID_INPUT", "Invalid review page scope.", 400);
    const number = (value: unknown) =>
      value === undefined ? undefined : parsePageParams({ page: value }).page;
    const reviewPage = number(query.reviewPage),
      issuePage = number(query.issuePage);
    if (
      (page || scope) &&
      (query.expectedBuildId === undefined ||
        typeof query.expectedBuildId === "string")
    ) {
      const result =
        (page
          ? readSimplePage(store, page, query.expectedBuildId)
          : undefined) ??
        readQueue(
          store,
          query.expectedBuildId,
          page,
          scope,
          reviewPage,
          issuePage,
        );
      if (result) return result;
    }
    const { snapshot: s, meta } = snapshot(request);
    const projection = s.projection?.lifecycles;
    const keys = projection
      ? connectionExecutionKeys(projection)
      : new Set<string>();
    const list = projection?.lifecycles ?? [];
    const issues =
      scope === "review"
        ? s.projection?.issues
        : page
          ? projection?.issues
          : [];
    const context =
      projection && (page || scope || relatedId || strategyId)
        ? lifecycleContext(
            projection,
            keys,
            issues ?? [],
            relatedId,
            strategyId,
          )
        : projection;
    return {
      ...meta,
      ...(page
        ? {
            ...page,
            total: list.length,
            items: pageSlice(list, page),
          }
        : {}),
      lifecycles: context ?? null,
      connectionExecutions:
        strategyId || !keys.size
          ? []
          : (s.ledger?.executions.filter((e) => keys.has(e.key)) ?? []),
    };
  });
  app.get("/api/lifecycles/:id", (request) => {
    const { snapshot: s, meta } = snapshot(request);
    const { id } = request.params as { id: string };
    const detail = selectLifecycleDetail(s, id);
    const projection = s.projection?.lifecycles;
    const { account, currency, underlyingKey } = detail.lifecycle;
    const related = new Set(
      projection?.lifecycles
        .filter(
          (l) =>
            l.account === account &&
            l.currency === currency &&
            l.underlyingKey === underlyingKey,
        )
        .map((l) => l.id),
    );
    const memberKeys = new Set(
      projection?.members
        .filter((m) => related.has(m.lifecycleId))
        .map((m) => m.allocation.executionKey),
    );
    const membershipExecutions =
      s.ledger?.executions
        .filter((e) => memberKeys.has(e.key))
        .map((e) => ({
          key: e.key,
          date: e.date,
          instrument: e.instrument,
        })) ?? [];
    return { ...meta, ...detail, membershipExecutions };
  });
  app.get("/api/campaigns/:id", (request) => {
    const { snapshot: s, meta } = snapshot(request);
    const { id } = request.params as { id: string };
    const detail = selectCampaignDetail(s, id);
    return {
      ...meta,
      ...detail,
      // Income beside realized P&L, never folded into it.
      dividends: campaignDividends(s, detail.campaign, detail.cycles),
    };
  });
}
