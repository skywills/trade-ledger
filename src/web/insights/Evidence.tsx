import type { SourceRef } from "../../shared/domain.js";
import { Link } from "../navigation.js";
export function Sources({ rows }: { rows: SourceRef[] }) {
  return (
    <>
      {rows.map((r) => (
        <Link
          key={`${r.importId}:${r.rowNumber}`}
          to={`/imports?import=${encodeURIComponent(r.importId)}&row=${r.rowNumber}`}
        >
          {" "}
          {r.importId.slice(0, 8)} · row {r.rowNumber}{" "}
        </Link>
      ))}
    </>
  );
}
