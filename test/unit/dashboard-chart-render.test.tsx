import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AnalyticsChart } from "../../src/web/dashboard/Charts.js";

const daily = [
  { key: "2026-09-01", label: "2026-09-01", value: "100", dailyChange: "100" },
  { key: "2026-09-02", label: "2026-09-02", value: "120", dailyChange: "20" },
];

it("draws at real pixels with ticks, a derived legend and a keyboard reader", () => {
  const html = renderToStaticMarkup(
    <AnalyticsChart title="Cumulative P&L" currency="USD" points={daily} />,
  );
  expect(html).toContain('width="640" height="240" viewBox="0 0 640 240"');
  expect(html).toMatch(
    /class="chart-scale"[^>]*>(<text[^>]*>[^<]+<\/text>){4}/,
  );
  expect(html).toContain(">Running total<");
  expect(html).not.toContain("zero baseline");
  expect(html).toContain('role="slider"');
  expect(html).toContain('aria-valuenow="1"');
  expect(html).toContain(
    'aria-valuetext="2026-09-02: running total 120.00 USD, daily change +20.00 USD"',
  );
});
it("starts the stepper on the latest point", () => {
  const html = renderToStaticMarkup(
    <AnalyticsChart title="Cumulative P&L" currency="USD" points={daily} />,
  );
  expect(html).toMatch(/<output[^>]*>2026-09-02/);
  expect(html).toMatch(/aria-label="Next point in [^"]+" disabled=""/);
});
it("labels bar signs from the data and keeps the empty state", () => {
  const bars = renderToStaticMarkup(
    <AnalyticsChart
      title="Monthly P&L"
      currency="USD"
      variant="bar"
      signLabels={["Profit month", "Loss month"]}
      points={[
        { key: "a", label: "2026-08", value: "-5" },
        { key: "b", label: "2026-09", value: "7" },
      ]}
    />,
  );
  expect(bars).toContain(">Profit month<");
  expect(bars).toContain(">Loss month<");
  expect(bars).toContain("chart-bar-negative");
  const empty = renderToStaticMarkup(
    <AnalyticsChart title="Monthly P&L" currency="USD" points={[]} />,
  );
  expect(empty).toContain("No data for this period.");
  expect(empty).not.toContain('role="slider"');
});
