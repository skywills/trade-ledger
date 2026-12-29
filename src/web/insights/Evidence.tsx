import type { SourceRef } from "../../shared/domain.js";
import { Link } from "../navigation.js";
export function Sources({
  rows,
  newTab = false,
}: {
  rows: SourceRef[];
  newTab?: boolean;
}) {
  return (
    <>
      {rows.map((r) =>
        newTab ? (
          <a
            key={`${r.importId}:${r.rowNumber}`}
            target="_blank"
            rel="noopener noreferrer"
            href={`/imports?import=${encodeURIComponent(r.importId)}&row=${r.rowNumber}`}
          >
            {r.importId.slice(0, 8)} · row {r.rowNumber} (new tab){" "}
          </a>
        ) : (
          <Link
            key={`${r.importId}:${r.rowNumber}`}
            to={`/imports?import=${encodeURIComponent(r.importId)}&row=${r.rowNumber}`}
          >
            {" "}
            {r.importId.slice(0, 8)} · row {r.rowNumber}{" "}
          </Link>
        ),
      )}
    </>
  );
}
