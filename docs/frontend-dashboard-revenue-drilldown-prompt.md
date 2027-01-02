# Frontend prompt: Dashboard Revenue KPI drilldown

Implement a Revenue details page in the AG-ERP frontend and make the Dashboard Revenue KPI open it. The page lists the exact inward transactions counted by the Revenue KPI, includes summary cards, date and branch filters, search, pagination, and Excel export. Reuse the existing API client, auth handling, route patterns, tables, currency/date formatting, and loading/error states.

## Source of truth and endpoint

Use the authenticated endpoint:

```text
GET /api/transactions/revenue
```

It always returns **APPROVED + INWARD** transactions, includes Cash, Bank, and every other `paymentThrough` value, and applies branch/date/search filters consistently to rows and summary. Do not send or apply a payment-type filter. Dates filter `transactionDate` using inclusive Asia/Kolkata day boundaries.

Query parameters:

| Parameter | Meaning |
| --- | --- |
| `page`, `limit` | Page and page size; default 1 and 10 |
| `branchId` | Optional actual branch ID; omit for all branches allowed to the user |
| `fromDate`, `toDate` | Optional `YYYY-MM-DD` bounds; each may be omitted |
| `search` | Searches transaction number/references, remarks, agency, branch, and linked Purchase/Sale invoice numbers |
| `export=true` | Downloads every matching filtered transaction as XLSX, across all pages |

Example response (shortened):

```json
{
  "success": true,
  "data": {
    "data": [{
      "id": "transaction-id",
      "transactionNo": "TRX-12345678",
      "transactionDate": "2026-12-31T12:00:00.000Z",
      "direction": "INWARD",
      "status": "APPROVED",
      "amount": "1250.00",
      "paymentThrough": "UPI",
      "paymentMode": "ONLINE",
      "transactionRefNo": "UPI-123",
      "branch": { "id": "branch-id", "name": "Main" },
      "agency": { "id": "agency-id", "name": "Customer" },
      "sale": null,
      "purchase": null,
      "allocations": []
    }],
    "summary": {
      "totalTransactions": 1,
      "totalAmount": 1250,
      "paymentBreakdown": [{ "paymentThrough": "UPI", "transactionCount": 1, "amount": 1250 }]
    },
    "meta": { "total": 1, "page": 1, "limit": 10, "totalPages": 1, "hasNextPage": false, "hasPreviousPage": false }
  }
}
```

The API client may unwrap `success/data`; follow the existing response conventions. `summary.totalAmount` is authoritative and is calculated across all filtered matching records, not just the visible page. `paymentBreakdown` is informative and must sum to the same total. Treat missing/unspecified payment types as a valid breakdown row.

## Dashboard click behavior

- Make the Revenue KPI card and its label/amount keyboard accessible and clickable.
- Navigate to a dedicated route such as `/dashboard/revenue` (use the frontend's established route structure).
- Carry the currently applied Dashboard branch and resolved dates from `kpi.filters`: map `branchId` directly and `startDate`/`endDate` to `fromDate`/`toDate`.
- Omit null bounds and null branch IDs. Never send literal `null`, `undefined`, or `all` as IDs.
- If Dashboard period is `ALL`, omit both date bounds. For presets, use the resolved date values in `kpi.filters`, not browser-side date calculations. For Custom, use the applied range, not an unsubmitted draft.
- Reset the detail page to page 1 and clear stale saved detail search/filter values when entering from the KPI. Keep the applied filters in URL query parameters so refresh and browser back/forward restore the view.

## Revenue details page

At the top, show a clear heading such as “Inward Revenue Transactions” and the applied date range/branch. Add KPI cards using the server summary:

| Card | Value |
| --- | --- |
| Total Inward Transactions | `summary.totalTransactions` |
| Total Revenue Received | `summary.totalAmount` |
| Payment Method Breakdown | each `summary.paymentBreakdown` item |

Put date controls, branch selector, search, and export action near the heading. Support All History, Last 3 Months, Last FYear, and Custom consistently with Dashboard. The period presets should use dates resolved by Dashboard or the backend; Custom requires valid real dates in `YYYY-MM-DD`, and rejects impossible or reversed ranges. Branch selection must respect the branch options and restrictions returned by the Dashboard filter metadata; an individual branch sends its real ID, and All Branches omits it.

Display transaction rows with at least:

- Transaction date and transaction number
- Agency and branch
- Amount
- Payment through and payment mode
- Transaction/reference/advance reference number
- Settlement type
- Linked Sale/Purchase invoice number when present
- Remarks

Show linked allocations in an expandable row or a details panel if the existing transaction UI supports it. Use `transactionDate` as the financial date. Keep status visibly identified as Approved, even though this endpoint only returns approved rows.

Search should debounce modestly or apply on Enter, reset to page 1, and fetch rows, summary, and metadata with the same filter set. Page changes keep all filters and the summary. Include all filters in the query/cache key, cancel or discard stale requests, and do not mix summary/cards from one filter response with rows from another. Empty results show zero summary cards and an empty state. Loading and errors remain distinct from a successful zero result.

## Export

The Export button requests the same filters plus `export=true`. Include active branch, both date bounds, and search. The backend exports all matching rows across pages and applies the same fixed inward/approved scope; it does not export only the current page. Show the normal download/loading/error feedback and do not build the workbook from currently loaded page rows.

## Acceptance checks

Verify Cash, Bank, UPI, cheque and other payment types are all included; OUTWARD, PENDING and REJECTED transactions are excluded. Confirm Dashboard KPI amount equals the details summary for All, Last 3 Months, Last FYear, and Custom. Check branch changes, search, same-day and one-sided date ranges, pagination, no results, request races, refresh/back navigation, restricted users, and exports with multiple pages. Run the frontend typecheck/lint and relevant tests; report any UI flow that could not be verified.
