import { useEffect, useState } from "react";
import type { z } from "zod";
import {
  AnalyticsDetailsResponseSchema,
  type AnalyticsQuery,
  AnalyticsResponseSchema,
  type DetailQuery,
} from "../../shared/analytics.js";
import {
  ApiError,
  errorFrom,
  type RemoteState,
  readBody,
  request,
} from "../api.js";
export function queryString(query: object): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query))
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  return p.toString();
}
interface ResourceState<T> {
  key: string | null;
  status: "loading" | "ready" | "error";
  data: T | null;
  error: ApiError | null;
}
/** A resource that may still show its previous result while refetching. */
export type RefreshableState<T> = RemoteState<T> & { refreshing: boolean };
type ResourceView<T> = Omit<RefreshableState<T>, "reload">;
const BLANK = {
  status: "loading",
  data: null,
  error: null,
  refreshing: false,
} as const;
/** State for a request that just started: the last good result stays. */
export function startRequest<T>(
  previous: ResourceState<T>,
  key: string,
): ResourceState<T> {
  return { key, status: "loading", data: previous.data, error: null };
}
/**
 * What a caller should render for `key`. Earlier data stays visible (flagged
 * `refreshing`) until the new request settles; the blank loading state is
 * only for a first load or a retry after an error. Errors are never masked
 * by earlier data.
 */
export function resourceView<T>(
  state: ResourceState<T>,
  key: string | null,
): ResourceView<T> {
  if (key === null) return BLANK;
  if (state.key === key && state.status !== "loading")
    return {
      status: state.status,
      data: state.data,
      error: state.error,
      refreshing: false,
    };
  return state.data === null
    ? BLANK
    : { status: "ready", data: state.data, error: null, refreshing: true };
}
function toApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError(
        "INVALID_RESPONSE",
        error instanceof Error ? error.message : "Unable to load analytics.",
        0,
      );
}
export function useResource<T>(
  path: string | null,
  schema: z.ZodType<T>,
): RefreshableState<T> {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<ResourceState<T>>({
    key: null,
    status: "loading",
    data: null,
    error: null,
  });
  const key = path === null ? null : `${path}|${nonce}`;
  useEffect(() => {
    if (!path || key === null) return;
    const controller = new AbortController();
    setState((previous) => startRequest(previous, key));
    request(path, schema, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ key, status: "ready", data, error: null });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            key,
            status: "error",
            data: null,
            error: toApiError(error),
          });
      });
    return () => controller.abort();
  }, [path, key, schema]);
  return {
    ...resourceView(state, key),
    reload: () => setNonce((n) => n + 1),
  };
}
export function useAnalytics(query: AnalyticsQuery, enabled = true) {
  return useResource(
    enabled ? `/api/analytics?${queryString(query)}` : null,
    AnalyticsResponseSchema,
  );
}
export function useAnalyticsDetails(query: DetailQuery) {
  return useResource(
    `/api/analytics/details?${queryString(query)}`,
    AnalyticsDetailsResponseSchema,
  );
}
export async function downloadAnalyticsCsv(
  query: import("../../shared/analytics.js").ExportQuery,
): Promise<void> {
  const response = await fetch(`/api/analytics/export?${queryString(query)}`);
  if (!response.ok) throw errorFrom(response, await readBody(response));
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  const suggested = /filename="([a-zA-Z0-9_.-]+)"/.exec(
    response.headers.get("content-disposition") ?? "",
  )?.[1];
  link.download = suggested ?? `trade-ledger-${query.dataset}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
