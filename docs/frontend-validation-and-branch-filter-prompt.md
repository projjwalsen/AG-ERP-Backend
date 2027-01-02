# Frontend implementation prompt

Implement these changes in the existing AG-ERP frontend. Inspect the current shared components, forms, API clients and user access state first. Preserve the existing styling and workflows. Complete the implementation and verify the affected screens.

## 1. Density validation everywhere

- Find every editable density field, including Product create/edit, blending composition rows, manufacturing previews and distillation output density. Apply the same shared validator to create, edit, modal, inline and bulk-entry forms.
- When supplied, density must be a finite number strictly greater than zero. Reject negative numbers, zero, NaN and Infinity, including typed, pasted and programmatically assigned values. Keep decimal precision supported by the backend (up to four decimal places).
- On Product create, initialize Density to `1` and applicable GST to `18%`. If either create field is cleared or omitted, the backend applies that same default. Never coerce an empty density to zero. Keep existing required-density rules for KG/MT to LTR conversion.
- Show an inline error: "Density must be greater than 0." Block save, submit, preview and approval actions while their relevant density fields are invalid. Use numeric input constraints as an aid, with form validation as the source of truth. Do not silently change negative values to positive or replace them with defaults.
- Display backend HTTP 400 validation messages near the relevant field when possible. Error responses have `{ success: false, message: string }`.

## 2. Strict manual date entry in every calendar control

- Audit all calendar/date inputs and date-range filters, including nested transport dates. Update or introduce one shared date input component so keyboard entry, paste and calendar selection use the same validation.
- Keep the current visible date format. If the UI uses DD/MM/YYYY, parse that format explicitly. Validate the entered year, month and day, including month length and leap years, before constructing a Date or formatting an API value. Do not rely only on `new Date(text)`, a date constructor, input masking or native input constraints.
- Reject 31/04/2025, 31/02/2025 and 29/02/2025. Accept 30/04/2025, 29/02/2024 and 29/02/2000; reject 29/02/1900. Reject incomplete dates on blur/submit without preventing normal typing while focused.
- Preserve the invalid text for correction and show "Enter a valid date." Never roll it forward into another month, substitute today's date, submit the previous valid value, or turn an invalid manual entry into an empty optional date. Required empty dates must retain their required-field errors.
- For filters, do not trigger a request while any entered date is invalid. Reject a start date later than its end date. Keep the user's last valid results visible until a valid filter is applied.
- Send valid calendar dates as YYYY-MM-DD. Use ISO timestamps only where the existing API requires timestamps. Avoid timezone conversion that shifts a calendar day.
- The backend rejects invalid calendar dates in request bodies and query filters with HTTP 400, including nested transport date fields.

## 3. Branch filter dropdowns

Add a shared Branch filter to the list/register pages for Purchase, Sale, Debit Notes (DR), Credit Notes (CR), Purchase Orders (PO), Sales Orders (SO), Journal and Transactions.

- For a user with `branchAccessType === "ALL"`, show "All Branches" first, followed by each individual branch. Default to "All Branches" unless a valid saved filter exists.
- Fetch branch options from `GET /api/branches/selection`; its JSON `data` is an array of `{ id, name, code, gstin, stateCode }`. This endpoint currently requires `BRANCH:VIEW`; reuse existing branch option state where available and handle permission failures visibly.
- "All Branches" is a UI-only option: omit `branchId` from API requests. For an individual branch, send `branchId=<actual branch UUID>`. Never send `all`, `ALL`, `All Branches`, `undefined` or a display name as the ID.
- For users restricted to a branch, show only their assigned branch, selected by default; hide or disable the dropdown when there is only one choice. Do not expose an unrestricted "All Branches" option. The backend scopes results to the assigned branch even if another ID is sent.
- Changing branch resets pagination to page 1, preserves other filters, refetches rows/counts/totals and updates the query/cache key. Prevent stale responses from overwriting the newly selected branch. Apply the selected branch to exports as well.
- Clear/reset filters restores "All Branches" for users with ALL access and the assigned branch for restricted users. Ensure the default filter does not accidentally inherit the current branch context for users with ALL access.
- This is a list filter. Create/edit transaction forms must still select one real branch; do not add "All Branches" to document ownership fields.

Use the existing API clients for these routes:

| Page | GET endpoint |
| --- | --- |
| Purchase | `/api/purchases/get-all` |
| Sale | `/api/sales/get-all` |
| Debit / Credit Notes | `/api/debit-credit-notes/` (preserve the existing type filter) |
| Purchase Orders | `/api/purchase-orders/list` |
| Sales Orders | `/api/sales-orders/list` |
| Journal | `/api/journal/all` |
| Transactions | `/api/transactions/all` |

## 4. Agency mobile number validation

- Audit Agency create/edit forms and any shared validation used when entering an Agency mobile number.
- A populated value is valid when it contains exactly 10 digits after trimming and removing spaces or hyphens. The first digit may be any digit from 0 to 9; do not require 6–9. For example, `1234567895` is valid.
- Empty optional values remain valid. Do not accept letters or a `+91` prefix as part of the 10-digit value.
- Use the same rule as backend `isValidIndianMobileNumber`. Clear stale inline errors as soon as the field has a valid value, and apply the rule to create, edit and other Agency mobile entry surfaces.

## Verification

Test negative and zero density via typing and paste, valid decimal density, optional blank density, impossible dates, leap dates, incomplete dates and nested transport dates. Confirm invalid dates never become another day or today's date in requests. Verify Agency mobile numbers `1234567895`, `9876543210`, blank, 9 digits, 11 digits, `+91` prefix and alphabetic input. On every listed page verify All Branches, each individual branch, restricted user behavior, pagination reset, totals/counts, preserved filters, reset, request races and export scope. Run the frontend's existing typecheck/lint and relevant tests. Report the files changed and any screens that could not be checked.
