# Frontend prompt: Journal register KPIs and date handling

Update the Journal register to display filter-aware KPI cards using `GET /api/journal/all`. Keep the existing API client, auth, filter controls, table, currency/date formatting, loading/error patterns and Excel export.

## KPI response

The endpoint returns `data.data` for the current page, `data.meta.total` for all matching rows, and `data.summary` aggregated across all rows matching the current filters, not just the visible page:

```json
{
  "summary": {
    "totalJournals": 18,
    "totalAmount": 275000,
    "totalDebitAmount": 230000,
    "totalCreditAmount": 45000,
    "cgstAmount": 1000,
    "sgstAmount": 1000,
    "igstAmount": 0,
    "gstAmount": 2000,
    "amountIncludingGST": 277000
  }
}
```

Show cards for **Total Journals**, **Total Amount**, **Debit Movement**, **Credit Movement**, and **GST**. `OUTWARD` contributes to debit movement and `INWARD` contributes to credit movement. `totalAmount` is the sum of journal `amount`; `gstAmount` is the sum of CGST, SGST and IGST. `amountIncludingGST` is the journal amount plus those stored GST amounts. Keep those meanings visible in labels/tooltips and do not calculate them from the current page.

## Filter behavior

Summary and rows use the same `branchId`, `status`, `journalHeadId`, `agencyId`, `categoryId`, `search`, `fromDate`, and `toDate` filters. Date-only bounds are `YYYY-MM-DD`, inclusive Asia/Kolkata days, applied to `journalDate`. Changing a filter resets pagination to page 1. Page changes preserve the filter-wide KPIs. All Branches omits `branchId`; an individual branch sends the actual ID. Respect restricted branch access.

Include all filters in query/cache keys and discard stale responses. Do not show old KPIs beside rows loaded with new filters. A successful empty result shows zero KPIs; loading and error states remain distinct from zero. Export sends the same active filters plus `export=true` and downloads all matching rows.

## Journal date display

Use the API's `journalDate` as the financial date. Do not substitute `createdAt` or increment the year in the browser. For a date-only user selection, send its `YYYY-MM-DD` value unchanged and let the backend apply inclusive IST boundaries. If a row shows an unexpected year, surface its stored `journalDate` for investigation; do not silently rewrite it in the UI.

## Acceptance checks

Check All Branches and individual branch, each status, category/head/agency filters, search, date ranges, same-day dates, pagination, empty/error/loading states, response races, refresh/back navigation and export. Reconcile KPI values against all rows returned by the same filter set, not only the current page. Run frontend typecheck/lint and relevant tests and report any flow that could not be verified.
