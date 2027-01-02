# Frontend prompt: Purchase / Sale KPIs and totals footer

Implement KPI cards and a Grand Total footer in the existing AG-ERP Purchase and Sale register pages. Make Dashboard Purchase/Sale KPI navigation open registers with matching totals. Reuse the existing API client, filters, cards, table, currency formatting and loading/error patterns. Complete the implementation and verify both pages.

## Register response and cards

The existing endpoints now return a summary for **all matching invoices across all pages**:

- `GET /api/purchases/get-all`
- `GET /api/sales/get-all`

Example raw HTTP response (abbreviated rows and pagination):

```json
{
  "success": true,
  "data": {
    "data": [],
    "meta": { "total": 2, "page": 1, "limit": 10 },
    "summary": {
      "totalInvoices": 2,
      "subtotalAmount": 300,
      "gstAmount": 54,
      "grandTotal": 355,
      "cgstAmount": 27,
      "sgstAmount": 27,
      "igstAmount": 0,
      "roundOffAmount": 0,
      "tdsAmount": 0,
      "tcsAmount": 1,
      "adjustmentAmount": 1
    }
  }
}
```

Render four cards above each register:

| Card | Response field |
| --- | --- |
| Total Invoices | `data.summary.totalInvoices` |
| Total Purchases / Total Sales (Without GST) | `data.summary.subtotalAmount` |
| GST on Purchases / GST on Sales | `data.summary.gstAmount` |
| Grand Total (Including GST) | `data.summary.grandTotal` |

These are paths in the raw JSON response; account for any response unwrapping in the existing API client. Both registers deliberately use the same summary field names even though individual Sale rows use `subTotalAmount`.

Use the server summary directly. Do not calculate cards or footer totals by adding the current table page, `meta.total` times an average, or values from an unfiltered request. The backend already aggregates stored invoice amounts. `grandTotal` is authoritative and may include rounding, TCS or imported adjustments beyond subtotal + GST. If `adjustmentAmount` is nonzero, show a small "Other adjustments" line or tooltip: `subtotalAmount + gstAmount + adjustmentAmount = grandTotal`. The CGST, SGST, IGST, rounding, TDS and TCS fields may be shown in a breakdown. Do not automatically subtract TDS or add TCS a second time.

## Filters and default status

- Use `status=APPROVED` as the initial financial-report view unless the user explicitly chooses another status. Dashboard Purchase/Sale KPIs count APPROVED invoices. Keep the selected status visible.
- The API still supports existing status filters. Omitting status aggregates every status. If the user selects All, Pending or Rejected, show totals for that selection and do not imply that those values must equal the approved-only Dashboard KPI.
- Cards, table rows, invoice count, footer and exports must use the same active filters: `fromDate`, `toDate`, `branchId`, `status`, `search`, and Purchase-specific `voucherType` and `path`.
- Changing filters resets pagination to page 1 and fetches one coherent register response for rows, summary and pagination. Include all filters in query/cache keys and discard stale responses. On page/page-size changes retain the same full-filter summary rather than showing page totals.
- Date-only filters use YYYY-MM-DD and inclusive Asia/Kolkata day boundaries on `invoiceDate`. Dashboard purchase/sale metrics now use invoice dates too. Do not use `createdAt` for one screen or shift dates through UTC conversion. Omitted date bounds are open; keep a default financial-year range consistent across Dashboard and register if the frontend applies one.
- "All Branches" omits branchId. An individual branch sends its actual ID. Respect restricted-user branch access.
- Use the existing invalid-date validation. Do not issue requests for impossible dates or reversed date ranges.

## Dashboard navigation and reconciliation

`GET /api/dashboard/kpi` still returns the existing numeric amounts:

```text
data.summary.purchases   // approved Purchase grand total
data.summary.sales       // approved Sale grand total
```

It additionally returns:

```text
data.registerSummaries.purchases  // same summary shape as the Purchase register
data.registerSummaries.sales      // same summary shape as the Sale register
data.registerFilters = {
  branchId: "actual-ID-or-null",
  fromDate: "YYYY-MM-DD-or-null",
  toDate: "YYYY-MM-DD-or-null",
  status: "APPROVED",
  dateField: "invoiceDate"
}
```

The Dashboard endpoint accepts `startDate` / `endDate`, while the register endpoints accept `fromDate` / `toDate`. Use the returned `registerFilters` for navigation. Null means omit that filter; never serialize the literal string "null". The example above describes field types, not literal values to send.

When clicking Purchase or Sale on the Dashboard, navigate to the correct register, carry the returned branch and date filters and `status=APPROVED`, reset the page, and clear any stale register search, voucherType, path or conflicting saved filters. Preserve these filters in the URL so refresh/back navigation works. Do not let a previously saved register filter override the Dashboard drill-down.

With the same filters and unchanged invoice data:

```text
Dashboard data.summary.purchases === Purchase data.summary.grandTotal
Dashboard data.summary.sales     === Sale data.summary.grandTotal
```

Use consistent currency formatting on Dashboard, cards and footer. Match the Grand Total card to the Dashboard amount, rather than comparing the before-GST card. After create/edit/approve/reject/delete, invalidate or refetch the relevant Dashboard and register queries so both update.

## Table footer

Add a clearly labelled "Grand Total — All Filtered Invoices" footer, aligned with the amount columns. Show `summary.subtotalAmount`, `summary.gstAmount` and `summary.grandTotal` under their corresponding columns, with the invoice count where appropriate. Use the same summary as the cards. Keep totals independent of pagination and table column visibility/order; adjust footer alignment/colSpan when columns are hidden. A sticky footer may use the current table component's pattern.

Show zero cards and a zero footer for a successful empty result. Keep loading/error states distinct from zero: do not replace a failed request with fabricated zero totals or show old cards alongside new-filter rows. Do not mix footer totals from one request with rows from another.

## Verification

Check both registers with one page and multiple pages, branch changes, date changes, one-sided date ranges, same-day ranges, empty results, status changes, search and Purchase-specific filters. Verify late-entered invoices using an older invoice date, invoices at the first/last instant of an IST day, all-branch and restricted-user behavior, and rounding/TCS adjustments. Click both Dashboard KPIs and confirm the matching register grand total, cards and footer agree; confirm stale saved filters do not interfere. Test response races, empty/error/loading states, refresh/back navigation, post-approval updates and exports. Run frontend typecheck/lint and relevant tests; report changed files and any UI flows that could not be verified.
