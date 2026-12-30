import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Money } from "../../src/web/components.js";

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe("Money", () => {
  it("renders a plain grouped amount when nothing is hidden", () => {
    expect(html(<Money value="31060.88" currency="USD" />)).toBe("31,060.88");
  });

  it("keeps the exact source amount in a title when rounding hides digits", () => {
    expect(html(<Money value="389.02644" currency="USD" />)).toBe(
      '<span title="Exact: 389.02644">389.03</span>',
    );
  });

  it("shows the exact amount once, as a secondary line, on request", () => {
    const out = html(<Money value="-1389.02644" currency="USD" showExact />);
    expect(out).toContain('<span title="Exact: -1389.02644">-1,389.03</span>');
    expect(out).toContain(
      '<small class="money-exact" data-testid="money-exact">Exact -1389.02644</small>',
    );
  });

  it("signs increases in delta mode", () => {
    expect(html(<Money value="12.5" currency="USD" delta />)).toBe("+12.50");
    expect(html(<Money value="-12.5" currency="USD" delta />)).toBe("-12.50");
  });

  it("renders a missing amount as Unavailable, never zero", () => {
    expect(html(<Money value={null} currency="USD" showExact />)).toBe(
      "Unavailable",
    );
  });
});
