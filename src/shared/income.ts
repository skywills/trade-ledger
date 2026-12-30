import { z } from "zod";
import { validDay } from "./analytics.js";

/** Categories a Statement of Funds row can fall into. Order is display order. */
export const CASH_CATEGORIES = [
  "dividend",
  "payment_in_lieu",
  "withholding_tax",
  "interest",
  "fee",
  "deposit_withdrawal",
  "other",
] as const;
export type CashCategory = (typeof CASH_CATEGORIES)[number];

/**
 * Categories that make up net income. Deposits and withdrawals move capital
 * and `other` is unclassified, so neither is ever counted as income.
 */
export const INCOME_CATEGORIES = [
  "dividend",
  "payment_in_lieu",
  "withholding_tax",
  "interest",
  "fee",
] as const satisfies readonly CashCategory[];

/**
 * `ok` entries count toward totals. `ambiguous` rows repeat without a
 * corroborating TransactionID, `invalid` rows lack a usable amount, account,
 * currency or date, and `restated` rows repeat a payment in base currency.
 */
export const CASH_ENTRY_STATES = [
  "ok",
  "ambiguous",
  "invalid",
  "restated",
] as const;
export type CashEntryState = (typeof CASH_ENTRY_STATES)[number];

/** One retained Statement of Funds cash movement of a ledger generation. */
export interface CashEntry {
  source: { importId: string; rowNumber: number };
  account: string;
  currency: string;
  date: string | null;
  settleDate: string | null;
  category: CashCategory;
  activityCode: string;
  /** Signed: credits positive, debits negative. Null when unusable. */
  amount: string | null;
  underlying: string | null;
  conid: string | null;
  transactionId: string | null;
  description: string;
  state: CashEntryState;
  /** Number of import rows corroborating this entry. */
  evidence: number;
}

const Day = z.string().refine(validDay, "Use a valid YYYY-MM-DD date.");
export const IncomeQuerySchema = z
  .object({
    account: z.string().min(1).optional(),
    currency: z.string().min(1).optional(),
    from: Day.optional(),
    to: Day.optional(),
  })
  .strict()
  .refine(
    (q) => !q.from || !q.to || q.from <= q.to,
    "Start date must be on or before end date.",
  );
export type IncomeQuery = z.infer<typeof IncomeQuerySchema>;

const Amount = z.string().nullable();
const Count = z.number().int().nonnegative();
const Category = z.enum(CASH_CATEGORIES);

export const CategoryTotalSchema = z.object({
  category: Category,
  /** Null when no entry of this category is in scope. */
  total: Amount,
  credits: Amount,
  debits: Amount,
  count: Count,
});
export type CategoryTotal = z.infer<typeof CategoryTotalSchema>;

export const IncomeMonthSchema = z.object({
  month: z.string(),
  netIncome: Amount,
  dividend: Amount,
  payment_in_lieu: Amount,
  withholding_tax: Amount,
  interest: Amount,
  fee: Amount,
  deposit_withdrawal: Amount,
  other: Amount,
  count: Count,
});
export type IncomeMonth = z.infer<typeof IncomeMonthSchema>;

export const IncomeUnderlyingSchema = z.object({
  /** Null groups dividend rows that name no instrument. */
  underlying: z.string().nullable(),
  /** Dividends plus payments in lieu, before withholding. */
  dividends: Amount,
  withholdingTax: Amount,
  net: Amount,
  count: Count,
});
export type IncomeUnderlying = z.infer<typeof IncomeUnderlyingSchema>;

export const CurrencyIncomeSchema = z.object({
  currency: z.string(),
  /** Sum of the income categories; null when none is in scope. */
  netIncome: Amount,
  categories: z.array(CategoryTotalSchema),
  byMonth: z.array(IncomeMonthSchema),
  byUnderlying: z.array(IncomeUnderlyingSchema),
});
export type CurrencyIncome = z.infer<typeof CurrencyIncomeSchema>;

export const IncomeCoverageSchema = z.object({
  total: Count,
  classified: Count,
  other: Count,
  ambiguous: Count,
  invalid: Count,
  restated: Count,
  /** Activity codes that fell into `other`, with how often. */
  otherCodes: z.array(
    z.object({
      code: z.string(),
      count: Count,
      /** True when IBKR documents the code but it is not income. */
      documented: z.boolean(),
      meaning: z.string().nullable(),
    }),
  ),
});
export type IncomeCoverage = z.infer<typeof IncomeCoverageSchema>;

export const IncomeResponseSchema = z.object({
  buildId: z.string().nullable(),
  ledgerId: z.string().nullable(),
  stale: z.boolean(),
  generatedAt: z.string(),
  filters: z.object({
    account: z.string().nullable(),
    currency: z.string().nullable(),
    from: z.string().nullable(),
    to: z.string().nullable(),
  }),
  options: z.object({
    accounts: z.array(z.string()),
    currencies: z.array(z.string()),
  }),
  currencies: z.array(CurrencyIncomeSchema),
  coverage: IncomeCoverageSchema,
});
export type IncomeResponse = z.infer<typeof IncomeResponseSchema>;

/**
 * Dividend income matched to a campaign by account, currency and underlying
 * within its date span. Reported beside realized P&L, never inside it.
 */
export const CampaignDividendsSchema = z.object({
  currency: z.string(),
  from: z.string(),
  /** Null while any cycle of the campaign is still open. */
  to: z.string().nullable(),
  dividends: Amount,
  withholdingTax: Amount,
  net: Amount,
  count: Count,
  /** Matching rows left out because they are ambiguous or invalid. */
  excluded: Count,
});
export type CampaignDividends = z.infer<typeof CampaignDividendsSchema>;
