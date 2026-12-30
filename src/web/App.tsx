import { useEffect, useRef, useState } from "react";
import { ChatPage } from "./chat/ChatPage.js";
import { ErrorBoundary } from "./components.js";
import { DashboardPage } from "./dashboard/DashboardPage.js";
import { ImportsPage, importRowNumber } from "./imports/ImportsPage.js";
import { JournalPage } from "./journal/JournalPage.js";
import { StrategyDetail } from "./journal/StrategyDetail.js";
import { CampaignDetail } from "./lifecycles/CampaignDetail.js";
import { LifecycleDetail } from "./lifecycles/LifecycleDetail.js";
import { LifecyclesPage } from "./lifecycles/LifecyclesPage.js";
import { MaintenancePage } from "./maintenance/MaintenancePage.js";
import {
  currentNavigation,
  Link,
  savedScrollPosition,
  useLocation,
} from "./navigation.js";
import { ReviewPage } from "./review/ReviewPage.js";
import { restoreWindowScroll } from "./scroll.js";
import { TransactionsPage } from "./transactions/TransactionsPage.js";

function NotFound() {
  return (
    <section>
      <h2>Not found</h2>
      <p>No page matches this address.</p>
      <Link to="/dashboard">Return to dashboard</Link>
    </section>
  );
}

/**
 * Detail routes are keyed by their id so navigating from one entity to another
 * remounts the view instead of carrying over its local form state.
 */
function resolveRoute(
  pathname: string,
  search: string,
  reportDrafts: Map<string, string>,
) {
  const segments = pathname.split("/").filter(Boolean);
  const [area, segment] = segments;
  const missing = { title: "Not found", page: <NotFound /> };
  let id = segment;
  if (
    segment &&
    ["strategies", "lifecycles", "campaigns", "chat"].includes(area ?? "")
  ) {
    try {
      id = decodeURIComponent(segment);
    } catch {
      return missing;
    }
  }
  switch (area) {
    case undefined:
      return { title: "Home", page: <ChatPage threadId={undefined} /> };
    case "dashboard": {
      if (
        segments.length > 2 ||
        (segment !== undefined &&
          segment !== "analysis" &&
          segment !== "insights" &&
          segment !== "income" &&
          segment !== "open-positions" &&
          segment !== "reports")
      )
        return missing;
      const titles = {
        overview: "Dashboard",
        analysis: "Analysis",
        insights: "Insights",
        income: "Income",
        "open-positions": "Open positions",
        reports: "Reports",
      };
      return {
        title: titles[segment ?? "overview"],
        page: (
          <DashboardPage
            reportDrafts={reportDrafts}
            view={segment ?? "overview"}
          />
        ),
      };
    }
    case "lifecycles":
      return id
        ? {
            title: "Lifecycle details",
            page: <LifecycleDetail key={id} id={id} />,
          }
        : { title: "Lifecycles", page: <LifecyclesPage /> };
    case "campaigns":
      return id
        ? {
            title: "Campaign details",
            page: <CampaignDetail key={id} id={id} />,
          }
        : missing;
    case "strategies":
      return id
        ? {
            title: "Strategy details",
            page: <StrategyDetail key={id} id={id} />,
          }
        : missing;
    case "journal":
      return { title: "Journal", page: <JournalPage /> };
    case "imports": {
      const query = new URLSearchParams(search);
      const row = importRowNumber(query);
      return {
        title: row === null ? "Imports" : `Import row ${row}`,
        page: <ImportsPage />,
      };
    }
    case "transactions":
      return { title: "Transactions", page: <TransactionsPage /> };
    case "review":
      return { title: "Review", page: <ReviewPage /> };
    case "chat":
      return {
        title: id ? "Conversation" : "Agent",
        page: <ChatPage threadId={id} />,
      };
    case "maintenance":
      return { title: "Maintenance", page: <MaintenancePage /> };
    default:
      return missing;
  }
}

const NAV_ITEMS = [
  { to: "/dashboard", label: "Dashboard", match: ["dashboard"] },
  { to: "/chat", label: "Agent", match: ["chat"] },
  {
    to: "/lifecycles",
    label: "Lifecycles",
    match: ["lifecycles", "campaigns"],
  },
  { to: "/journal", label: "Journal", match: ["journal", "strategies"] },
  { to: "/transactions", label: "Transactions", match: ["transactions"] },
  { to: "/imports", label: "Imports", match: ["imports"] },
  { to: "/review", label: "Review", match: ["review"] },
] as const;

/** Settings live apart from the work areas, at the far end of the bar. */
const SETTINGS_ITEM = {
  to: "/maintenance",
  label: "Maintenance",
  match: ["maintenance"],
} as const;

function NavLink({
  item,
  section,
  onNavigate,
}: {
  item: { to: string; label: string; match: readonly string[] };
  section: string;
  onNavigate: () => void;
}) {
  return (
    <Link
      to={item.to}
      onClick={onNavigate}
      aria-current={item.match.includes(section) ? "page" : undefined}
    >
      {item.label}
    </Link>
  );
}

/**
 * A new navigation starts at the top of the page; Back/Forward returns to
 * where that history entry was left. Restoring retries briefly because the
 * page's data, and so its height, arrives after the first render.
 */
function useScrollRestoration(pathname: string, search: string) {
  const previousPath = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: search changes are navigations too
  useEffect(() => {
    const cameFrom = previousPath.current;
    previousPath.current = pathname;
    if (cameFrom === null) return;
    const { type, key } = currentNavigation();
    if (type === "pop")
      return restoreWindowScroll(savedScrollPosition(key) ?? 0);
    if (cameFrom !== pathname) window.scrollTo({ top: 0 });
    return undefined;
  }, [pathname, search]);
}

/** Application shell with the history-driven navigation and route switch. */
export function App() {
  const { pathname, search } = useLocation();
  const [reportDrafts] = useState(() => new Map<string, string>());
  const { title, page } = resolveRoute(pathname, search, reportDrafts);
  useEffect(() => {
    document.title = `${title} · TradeLedger`;
  }, [title]);
  useEffect(() => {
    if (!/^\/(dashboard\/reports|chat(?:\/.*)?)\/?$/.test(pathname))
      reportDrafts.clear();
  }, [pathname, reportDrafts]);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  const section =
    pathname.split("/").filter((part) => part !== "")[0] ?? "chat";

  useEffect(() => {
    if (!menuOpen) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuRef.current?.focus();
      }
    }
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [menuOpen]);

  // Move focus to the main region after client-side navigation so keyboard
  // and screen-reader users land on the new page content.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname is the trigger
  useEffect(() => {
    setMenuOpen(false);
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
  }, [pathname]);
  useScrollRestoration(pathname, search);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="app-header">
        <h1>TradeLedger</h1>
        <button
          type="button"
          className="nav-toggle"
          ref={menuRef}
          aria-expanded={menuOpen}
          aria-controls="primary-nav"
          onClick={() => setMenuOpen(!menuOpen)}
        >
          Menu
        </button>
        <nav id="primary-nav" aria-label="Primary" data-open={menuOpen}>
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              item={item}
              section={section}
              onNavigate={() => setMenuOpen(false)}
            />
          ))}
          <span className="nav-spacer" aria-hidden="true" />
          <NavLink
            item={SETTINGS_ITEM}
            section={section}
            onNavigate={() => setMenuOpen(false)}
          />
        </nav>
      </header>
      <main id="main-content" className="app-main" ref={mainRef} tabIndex={-1}>
        <ErrorBoundary resetKey={`${pathname}${search}`}>{page}</ErrorBoundary>
      </main>
    </div>
  );
}
