import { type IncomeQuery, IncomeResponseSchema } from "../../shared/income.js";
import { queryString, useResource } from "./api.js";

/** Income totals for the active build; keeps prior data while refetching. */
export function useIncome(query: IncomeQuery, enabled = true) {
  return useResource(
    enabled ? `/api/analytics/income?${queryString(query)}` : null,
    IncomeResponseSchema,
  );
}
