import { Component, type ReactNode } from "react";
import {
  formatMoney,
  formatMoneyDelta,
  hasHiddenPrecision,
} from "../shared/money.js";
import { Link } from "./navigation.js";
import { formatInstant } from "./timestamps.js";

/** Small shared presentational primitives driven by server buildId/stale. */

export function Loading({ label, testId }: { label: string; testId?: string }) {
  return (
    <p className="loading" role="status" data-testid={testId}>
      {label}
    </p>
  );
}

export function ErrorPanel({
  message,
  onRetry,
  children,
}: {
  message: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="error-panel" role="alert">
      <p>{message}</p>
      {children}
      {onRetry ? (
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}

/**
 * Shows which retained build a view was served from. A null buildId is the
 * explicit no-active-build state; `stale` is the server's own flag, never a
 * client guess.
 */
export function BuildBadge({
  buildId,
  stale,
}: {
  buildId: string | null;
  stale: boolean;
}) {
  if (buildId === null) {
    return (
      <p className="build-badge" data-testid="build-none">
        No active build yet. <Link to="/imports">Import an IBKR Flex CSV</Link>{" "}
        to create one.
      </p>
    );
  }
  return (
    <p className="build-badge">
      <span
        data-testid="build-id"
        title={`Build ${buildId}: the saved snapshot of your imports and decisions that this page was calculated from.`}
      >
        Build {buildId.slice(0, 8)}
      </span>
      {stale ? (
        <span data-testid="build-stale" role="status">
          {" "}
          · stale: inputs changed since this build.{" "}
          <a href="/maintenance#rebuild">Rebuild to refresh</a>
        </span>
      ) : null}
    </p>
  );
}

/** Horizontally scrollable, keyboard-focusable wrapper for wide tables. */
export function TableScroll({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard reachable
    <section className="table-scroll" aria-label={label} tabIndex={0}>
      {children}
    </section>
  );
}

/** Sign-aware class for a decimal string so gains/losses are not colour-only
 * (the formatted amount still carries its own sign). */
export function pnlClass(value: string | null): string | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (trimmed.startsWith("-")) return "pnl-loss";
  return /[1-9]/.test(trimmed) ? "pnl-gain" : undefined;
}

/** URL-backed paging keeps a ledger position when returning from a detail. */
export function pageNumber(raw: string | null) {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : 1;
}

export function PageLinks({
  label = "Result pages",
  page,
  pageSize,
  total,
  href,
}: {
  page: number;
  pageSize: number;
  total: number;
  label?: string;
  href: (page: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1 && page === 1) return null;
  return (
    <nav className="ledger-paging" aria-label={label}>
      {page > 1 && <Link to={href(Math.min(page - 1, pages))}>Previous</Link>}
      <span>
        Page {page} of {pages}
      </span>
      {page < pages && <Link to={href(page + 1)}>Next</Link>}
    </nav>
  );
}

/**
 * A display-rounded, grouped amount. When rounding hides source digits the
 * exact value stays available: always as a hover `title`, and with
 * `showExact` as a small secondary line for keyboard and touch users.
 * `delta` renders a change with an explicit `+` for increases.
 */
export function Money({
  value,
  currency,
  delta = false,
  showExact = false,
}: {
  value: string | null;
  currency: string;
  delta?: boolean;
  showExact?: boolean;
}) {
  const text = (delta ? formatMoneyDelta : formatMoney)(value, currency);
  if (value === null || !hasHiddenPrecision(value, currency)) return text;
  return (
    <>
      <span title={`Exact: ${value}`}>{text}</span>
      {showExact ? (
        <small className="money-exact" data-testid="money-exact">
          Exact {value}
        </small>
      ) : null}
    </>
  );
}

/** A readable local time; the exact value stays in `dateTime` and on hover. */
export function Timestamp({ value }: { value: string }) {
  return (
    <time dateTime={value} title={value}>
      {formatInstant(value)}
    </time>
  );
}

/** Plain-language replacement for a page that failed to render. */
export function ErrorFallback({ error }: { error: Error }) {
  return (
    <div className="error-panel error-fallback" role="alert">
      <h2>Something went wrong</h2>
      <p>
        This page could not be displayed because of an unexpected error. Your
        saved journal data is not affected.
      </p>
      <pre className="error-detail">{error.message || String(error)}</pre>
      <p className="action-row">
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>{" "}
        <a href="/">Go to home</a>
      </p>
    </div>
  );
}

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Changing this value (e.g. the current address) clears a caught error. */
  resetKey?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
  resetKey: string | undefined;
}

/**
 * Contains a render error to the wrapped subtree so the rest of the app stays
 * usable. Navigating away (a new `resetKey`) clears the error.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = {
    error: null,
    resetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(thrown: unknown): { error: Error } {
    return {
      error: thrown instanceof Error ? thrown : new Error(String(thrown)),
    };
  }

  static getDerivedStateFromProps(
    props: Pick<ErrorBoundaryProps, "resetKey">,
    state: ErrorBoundaryState,
  ): ErrorBoundaryState | null {
    return props.resetKey === state.resetKey
      ? null
      : { error: null, resetKey: props.resetKey };
  }

  override render(): ReactNode {
    const { error } = this.state;
    return error === null ? (
      this.props.children
    ) : (
      <ErrorFallback error={error} />
    );
  }
}
