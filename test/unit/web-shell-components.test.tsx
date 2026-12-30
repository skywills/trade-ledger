import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BuildBadge,
  ErrorBoundary,
  ErrorFallback,
  Timestamp,
} from "../../src/web/components.js";

describe("ErrorBoundary", () => {
  it("renders its children while nothing has failed", () => {
    expect(
      renderToStaticMarkup(
        <ErrorBoundary resetKey="/a">
          <p>page</p>
        </ErrorBoundary>,
      ),
    ).toBe("<p>page</p>");
  });

  it("captures a render error, including non-Error throws", () => {
    const failure = new Error("boom");
    expect(ErrorBoundary.getDerivedStateFromError(failure)).toEqual({
      error: failure,
    });
    expect(
      ErrorBoundary.getDerivedStateFromError("plain text").error.message,
    ).toBe("plain text");
  });

  it("keeps the error on the same page and clears it on navigation", () => {
    const state = { error: new Error("boom"), resetKey: "/a" };
    expect(
      ErrorBoundary.getDerivedStateFromProps({ resetKey: "/a" }, state),
    ).toBeNull();
    expect(
      ErrorBoundary.getDerivedStateFromProps({ resetKey: "/b" }, state),
    ).toEqual({ error: null, resetKey: "/b" });
  });

  it("explains the failure in plain words with the error text and both ways out", () => {
    const html = renderToStaticMarkup(
      <ErrorFallback error={new Error("Cannot read <x>")} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Cannot read &lt;x&gt;");
    expect(html).toContain(">Reload</button>");
    expect(html).toContain('<a href="/">Go to home</a>');
  });
});

describe("Timestamp", () => {
  it("shows a readable time and keeps the exact value machine-readable", () => {
    const iso = "2026-12-30T04:05:06.789Z";
    const html = renderToStaticMarkup(<Timestamp value={iso} />);
    expect(html).toContain(`<time dateTime="${iso}"`);
    expect(html).toContain(`title="${iso}"`);
    expect(html).toContain("2026");
    expect(html).not.toContain(`>${iso}<`);
  });
});

describe("BuildBadge", () => {
  it("keeps the build id as explained secondary metadata", () => {
    const html = renderToStaticMarkup(
      <BuildBadge buildId="1234567890abcdef" stale={false} />,
    );
    expect(html).toContain('data-testid="build-id"');
    expect(html).toContain("Build 12345678");
    expect(html).toMatch(/title="Build 1234567890abcdef: [^"]*snapshot/);
  });

  it("says what stale means and how to fix it", () => {
    const html = renderToStaticMarkup(<BuildBadge buildId="b" stale />);
    expect(html).toContain("stale: inputs changed since this build");
    expect(html).toContain("/maintenance#rebuild");
  });
});
