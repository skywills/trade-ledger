import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { BuildComparison } from "../../src/web/insights/Compare.js";

afterEach(() => vi.unstubAllGlobals());

function comparison(target: string) {
  vi.stubGlobal("window", { location: { search: `?compare=${target}` } });
  return renderToStaticMarkup(
    <BuildComparison
      builds={[
        { id: "C", createdAt: "2026-03-01", active: 1 },
        { id: "B", createdAt: "2026-02-01", active: 0 },
        { id: "A", createdAt: "2026-01-01", active: 0 },
      ]}
    />,
  );
}
it("selects the pre-import build after rollback from B to A", () => {
  expect(comparison("A")).toContain('value="A" selected=""');
});
it.each(["C", "missing"])(
  "explains an unavailable comparison with %s",
  (id) => {
    expect(comparison(id)).toContain("no longer available");
  },
);
