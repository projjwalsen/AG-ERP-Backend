# Frontend prompt: Customize Purchase and Sale Register exports

Implement dynamic export columns for the Purchase Register and Sale Register in the existing AG-ERP frontend. Inspect and reuse the current register pages, export/download utilities, API client, dialogs and styling. Complete the UI changes and verify both registers.

## User flow

1. Clicking Export opens a "Customize Export" dialog or drawer for that register.
2. Show a searchable checklist of available columns, selected count, Select All, Clear Selection and Reset to Default. Default to all columns in the backend's default order.
3. Show selected columns in their export order, with accessible move-up/move-down controls or the existing reorder component. Only the selected columns will appear in the XLSX, in this order.
4. Allow any non-empty selection, including a single column or amounts only. Disable Download and show "Select at least one column" when nothing is selected.
5. Provide Cancel and "Download Excel". Show progress and prevent duplicate downloads while exporting. Keep selections after validation/network errors so the user can retry.
6. Remember the selection and order separately for Purchase and Sale, scoped to the signed-in user. Intersect saved IDs with the current backend catalog and remove obsolete IDs. If nothing valid remains, restore the backend default selection. Reset to Default restores every default column in its original order.

## API contract

Use the existing authenticated API client and base URL. These endpoints require the same view permission as the corresponding register:

- `GET /api/purchases/export-columns` (`PURCHASE:VIEW`)
- `GET /api/sales/export-columns` (`SALE:VIEW`)

Both return:

```json
{
  "success": true,
  "data": {
    "columns": [
      { "id": "invoiceDate", "label": "Date" },
      { "id": "invoiceNo", "label": "Voucher No." },
      { "id": "grandTotal", "label": "Gross Total" }
    ],
    "defaultColumns": ["invoiceDate", "invoiceNo", "grandTotal"]
  }
}
```

This is an abbreviated example; render every returned column. Use `id` as the stable selection key and display `label`. Do not hardcode the column catalog or derive IDs from labels.

Download XLSX from the existing register endpoints with `export=true` and a comma-separated `columns` value in the chosen order:

```text
GET /api/purchases/get-all?export=true&columns=invoiceDate,invoiceNo,supplier,grandTotal
GET /api/sales/get-all?export=true&columns=invoiceDate,invoiceNo,buyer,grandTotal
```

Build the query using the existing query serializer or URLSearchParams. Send only stable IDs; never send display labels, raw field paths, serialized JSON arrays or duplicate/blank IDs. Omitting `columns` intentionally exports the full default register. To request a custom export, always send a non-empty selection explicitly.

The export must preserve the active search, status, fromDate, toDate and branchId filters. Preserve Purchase-specific voucherType and path filters as well. "All Branches" omits branchId; an individual branch sends its actual ID. The backend exports every matching record, independently of pagination. Do not export only the rows currently visible on screen or send a list of the visible row IDs.

Successful responses are XLSX downloads. Reuse the existing blob download handler and Content-Disposition filename. Invalid columns return HTTP 400 JSON `{ "success": false, "message": "..." }`; correctly decode and show the error even when the HTTP client requested a blob. Handle authentication, permission and network errors with the existing UI patterns. Catalog lookup failures must show an error and retry action rather than using a fabricated column list.

The backend retains formatting and calculates totals for selected amount columns, including when all selected columns are monetary. Keep the existing XLSX format; export settings must not change the register table's visible columns or its filters.

## Verification

Verify both registers with default/all columns, a small subset, reordered columns, a single column, amounts-only columns and zero matching records. Confirm downloaded headers exactly match selection/order, omitted columns are absent, amount cells remain numeric, totals are retained, filters and branch scope match the screen, and all matching rows are exported across pages. Check empty selection blocking, select-all/reset/search/reordering, per-user/per-register saved preferences, obsolete saved IDs, loading/retry states, and JSON errors returned as blobs. Run the frontend's typecheck/lint and relevant tests, and report changed files and any unverified UI flows.
