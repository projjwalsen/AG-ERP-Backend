# Dashboard period and branch filters: frontend implementation script

Implement this in the AG-ERP frontend. A copy-ready React/Tailwind control is provided in [frontend/DashboardFilters.tsx](frontend/DashboardFilters.tsx). Copy it into the frontend's components folder and wire it to the Dashboard as described below. This component is a UI control; the page's existing API/Redux flow supplies data.

The current frontend uses `app/dashboard/page.tsx`, `app/services/dashboard.service.ts`, `app/store/dashboardSlice.ts` and `app/types/dashboard.ts`. Its branch dropdown currently lives inside the earning chart header. Move that control to the Dashboard header and make it apply to the whole Dashboard.

## API and period rules

Use `GET /api/dashboard/kpi` with these query parameters:

| Visible option | `period` | Meaning in Asia/Kolkata |
| --- | --- | --- |
| All | `ALL` | No date restriction |
| Last FYear | `LAST_FINANCIAL_YEAR` | Previous completed 1 April–31 March financial year |
| Last 3 Months | `LAST_3_MONTHS` | Rolling three calendar months ending on the current IST date (clamp the start day when that month is shorter) |
| Last Quarter (3 months) | `LAST_QUARTER` | Previous completed calendar quarter |
| Last Month | `LAST_MONTH` | Previous complete calendar month |
| Today | `TODAY` | Current IST calendar day |
| Custom | `CUSTOM` | Both `startDate` and `endDate` required as YYYY-MM-DD |

Presets are resolved on the backend. Do not calculate them using the browser's timezone. For example, on 31 December 2026, Last FYear is 1 April 2025–31 March 2026, Last Quarter is 1 July–30 September 2026, and Last Month is 1–30 November 2026. Date boundaries are inclusive IST days.

For `CUSTOM`, send both valid dates and block impossible dates or start > end. For every other explicit preset, omit both date parameters. The backend rejects conflicting preset/date inputs. Existing callers that omit `period` may still send legacy date filters.

## Revenue KPI behavior

The Dashboard Revenue KPI is the sum of `amount` for every transaction that is both `APPROVED` and `INWARD`. Include Cash, Bank, and every other `paymentThrough` value; do not add a payment-type filter in the API request or client. Apply the selected period's inclusive Asia/Kolkata date range to `transactionDate`, plus the same selected branch scope. `ALL` includes all history; `LAST_3_MONTHS` is a rolling three-month range ending on the current IST date; `LAST_FINANCIAL_YEAR` is the previous completed April–March year; `CUSTOM` uses the selected inclusive dates. Display this backend KPI value directly rather than recalculating from visible rows or a subset of payment types.

## Revenue, Purchase and Sale overview trends

For `TODAY`, `LAST_MONTH`, `LAST_3_MONTHS`, `LAST_QUARTER`, and Custom ranges of 93 days or fewer, the backend returns `trendGranularity: "DAY"` and fills `dailyTrends` with one point per inclusive IST calendar day, including zero-value days:

```ts
dailyTrends: {
  revenue: Array<{ date: string; amount: number }>;
  purchases: Array<{ date: string; amount: number }>;
  sales: Array<{ date: string; amount: number }>;
}
```

Render the Revenue, Purchase and Sale Overview charts day by day using `dailyTrends` whenever `trendGranularity` is `DAY`. Revenue groups approved inward transaction amounts by `transactionDate`; Purchase and Sale group approved invoice `grandTotal` by `invoiceDate`. Keep the IST date labels stable and show zero for days without matching records. For longer ranges, `trendGranularity` is `MONTH`; continue to use `monthlyTrends` (`{ month, amount }` points). The response keeps `monthlyTrends` populated for compatibility and monthly branch charts. Use the same granularity across the three overview series and do not infer it in the browser from the machine's timezone.

Send an actual `branchId` for an individual branch. Omit `branchId` for All Branches. Never send the text "all", "ALL", "null" or "undefined" as a branch ID. Restricted users are always scoped to their assigned branch by the backend.

Examples:

```text
api/dashboard/kpi?period=ALL
api/dashboard/kpi?period=LAST_FINANCIAL_YEAR&branchId=<actual-branch-ID>
api/dashboard/kpi?period=CUSTOM&startDate=2026-04-01&endDate=2026-06-30
```

## 1. Extend frontend types and API serialization

Add `period?: "ALL" | "LAST_FINANCIAL_YEAR" | "LAST_3_MONTHS" | "LAST_QUARTER" | "LAST_MONTH" | "TODAY" | "CUSTOM"` to `DashboardKPIParams` in `app/types/dashboard.ts`.

Add these fields to `DashboardKPI`, preserving the existing summary/charts/register fields:

```ts
filters: {
  period: NonNullable<DashboardKPIParams["period"]>;
  branchId: string | null;
  startDate: string | null;
  endDate: string | null;
  timeZone: "Asia/Kolkata";
};
filterOptions: {
  periods: { id: NonNullable<DashboardKPIParams["period"]>; label: string }[];
  branches: { id: string; name: string; code: string }[];
  allowAllBranches: boolean;
};
metricScopes: Record<string, "PERIOD" | "CURRENT">;
```

Recent transactions also include `transactionDate`; use it as their displayed financial date. Keep `createdAt` available separately if the UI needs an audit timestamp.

In `app/services/dashboard.service.ts`, continue using the existing `apiFetch` authentication/error handling. Serialize the new period alongside the branch and dates:

```ts
if (params?.period) queryParams.set("period", params.period);
if (params?.branchId) queryParams.set("branchId", params.branchId);
if (!params?.period || params.period === "CUSTOM") {
  if (params?.startDate) queryParams.set("startDate", params.startDate);
  if (params?.endDate) queryParams.set("endDate", params.endDate);
}
```

Remove the old comment saying endDate defaults to today. All means all history.

## 2. Add controls to the right side of the Dashboard header

Copy `DashboardFilters.tsx` to `components/dashboard/DashboardFilters.tsx`. It uses React and the existing Tailwind setup, with no additional packages.

Replace the separate branch-only state with a single applied filter state:

```tsx
import {
  DashboardFilters,
  type DashboardFilterValue,
} from "@/components/dashboard/DashboardFilters";

const [filters, setFilters] = React.useState<DashboardFilterValue>({ period: "ALL" });

React.useEffect(() => {
  const request = dispatch(fetchDashboardKPI(filters));
  return () => { request.abort(); };
}, [dispatch, filters.period, filters.branchId, filters.startDate, filters.endDate]);

// Sync the server-enforced branch after the first response for restricted users.
React.useEffect(() => {
  if (kpi && !kpi.filterOptions.allowAllBranches && kpi.filters.branchId && !filters.branchId) {
    setFilters(current => ({ ...current, branchId: kpi.filters.branchId! }));
  }
}, [kpi, filters.branchId]);
```

Wrap the existing `PageHeader` and new controls in a responsive container:

```tsx
<div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
  <PageHeader title="Dashboard" description={/* existing welcome text */} />
  <DashboardFilters
    value={filters}
    onChange={setFilters}
    branches={kpi?.filterOptions.branches ?? []}
    allowAllBranches={kpi?.filterOptions.allowAllBranches ?? false}
    loading={isLoading}
  />
</div>
```

Keep the controls on the right on desktop and allow wrapping on mobile. The component enables From/To inputs only for Custom, applies non-custom presets immediately, and offers Apply Range for a valid custom range. Changing the branch reuses the selected period. Invalid/incomplete custom ranges never reach the API.

Use the returned `filterOptions.branches` for the dropdown; they already respect access. For users with ALL access, show All Branches plus every returned branch even after selecting an individual branch. For restricted users, show only their assigned branch and disable the branch control if there is one choice. Keep the controls available on request errors so users can retry or change filters.

Remove the old chart-only dropdown, its `branchApi.getActive()` effect, the `Branch` import and unused branch state/imports. Retain chart logic as needed with `const selectedBranch = filters.branchId ?? "all"`; this "all" value is internal UI state only and must not enter API parameters. Charts, cards and recent transactions must all consume the same Dashboard response.

Show the applied dates from `kpi.filters`, with "All history" when both are null. While a custom range is being edited, keep an applied-range caption so users can distinguish draft controls from the currently displayed results.

## 3. Ignore stale Redux responses

The existing Dashboard slice accepts every response. Add `currentRequestId: string | null` to its state (initially null), then guard the reducers:

```ts
.addCase(fetchDashboardKPI.pending, (state, action) => {
  state.currentRequestId = action.meta.requestId;
  state.isLoading = true;
  state.error = null;
})
.addCase(fetchDashboardKPI.fulfilled, (state, action) => {
  if (state.currentRequestId !== action.meta.requestId) return;
  state.currentRequestId = null;
  state.isLoading = false;
  state.kpi = action.payload;
})
.addCase(fetchDashboardKPI.rejected, (state, action) => {
  if (state.currentRequestId !== action.meta.requestId) return;
  state.currentRequestId = null;
  state.isLoading = false;
  state.error = action.meta.aborted ? null : action.payload || "Failed to fetch dashboard KPIs";
})
```

Also clear currentRequestId in resetDashboardState so late responses cannot restore old user data. Do not display old cards/charts under a newly selected filter while loading; use the existing skeletons or loading states. Keep the last branch option list available while replacing metric data. Failed requests must show an error/retry action, not fabricated zeros.

## 4. Metric labels and register navigation

Purchase/Sale totals use APPROVED invoices and `invoiceDate`. Revenue, recent transactions and the earning chart use `transactionDate` within the same selected range. Monthly chart grouping uses IST. Use the existing `data.registerFilters` when clicking Purchase/Sale cards; presets now return their resolved dates there, so register grand totals continue matching Dashboard KPIs.

Inventory Value, Stock Distribution and Active Users remain current branch snapshots. Outstanding is now based on the ledger AP/AR report closing balances. Render the existing Outstanding card as two equal side-by-side sections: **Receivable (AR)** and **Payable (AP)**. Read `data.summary.outstanding.receivable` and `data.summary.outstanding.payable`, respectively. Do not collapse these into a net or combined figure. For a bounded Dashboard period, the backend calls the same AP/AR report calculation with the same branch, start date and end date, so each value matches that report's **Closing Balance** summary. The Dashboard still displays the report's Debit and Credit movement totals on the AP/AR detail page; those movement columns are not the KPI value. All history uses current as-of balances. The backend marks `metricScopes.outstanding` as `PERIOD`. Keep the Outstanding card visible while other current snapshot cards may carry a "Current" label.

The response shape for Outstanding is:

```ts
summary: {
  outstanding: {
    receivable: number; // AP/AR report's Receivable Closing Balance for the same filters
    payable: number;    // AP/AR report's Payable Closing Balance for the same filters
  };
}
```

Format both values with the same currency formatter as the other Dashboard KPIs. Label each half clearly so a user can tell what customers owe the business from what the business owes vendors. If a balance is zero, show a formatted zero; keep loading and failed requests distinct from zero.

Make each half keyboard-accessible and clickable. The Receivable half opens the existing AR report; the Payable half opens the AP report. Carry the exact applied branch and resolved `startDate`/`endDate` as the AP/AR route's filters, reset report pagination/search, and make the report show the matching Closing Balance summary. Do not compare the Dashboard KPI to `transactionDebit` or `transactionCredit` alone.

## Acceptance checks

Verify every preset and Custom, April financial-year rollover, January/month/quarter rollover, leap February, IST midnight boundaries, invalid/reversed custom dates, All Branches, individual branches and restricted users. Switch filters rapidly and ensure the latest selection wins. Confirm charts and recent transactions follow the filters, Inventory Value/Stock Distribution/Active Users remain labelled Current, Outstanding shows separate AR and AP halves and changes with the selected period's end date, Purchase/Sale drill-down retains the resolved dates, branch options stay complete for ALL-access users, and reset restores All history with the permitted branch scope. Run frontend typecheck/lint/tests and manually check desktop/mobile layout. Report changed files and any unverified flows.
