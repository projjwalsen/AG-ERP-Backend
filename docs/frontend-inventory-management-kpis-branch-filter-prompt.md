# Frontend prompt: Inventory Management KPIs and Product-wise branch filter

Update the Inventory Management Product-wise and Batch-wise stock pages to show inventory KPIs and a branch filter. Use the existing API client, authentication, table, search, pagination, export, currency formatting, branch selector, and loading/error patterns. Product-wise uses `GET /api/inventory/summary`; Batch-wise uses `GET /api/inventory/batches/all`.

## API filters and response

Supported query parameters:

| Parameter | Behavior |
| --- | --- |
| `page`, `limit` | Product-wise table pagination |
| `productId` | Optional product filter |
| `search` | Product name search |
| `branchId` | Optional actual branch ID; omit for all branches the user can access |
| `export=true` | Exports the currently filtered Product-wise rows |

Example response (abbreviated):

```json
{
  "success": true,
  "data": {
    "data": [{
      "productId": "product-id",
      "name": "Product A",
      "totalStockKG": 125,
      "totalStockLTR": 148.81,
      "branchCount": 1,
      "status": "IN_STOCK"
    }],
    "summary": {
      "totalProducts": 120,
      "inventoryValue": 87500.5,
      "activeInStockProducts": 73
    },
    "filters": { "branchId": "branch-id-or-null" },
    "meta": { "total": 120, "page": 1, "limit": 20, "totalPages": 6 }
  }
}
```

Account for the existing API client's response unwrapping. `summary.totalProducts` is the total number of Product-wise results matching the product/search filters, independent of pagination. `summary.inventoryValue` is the value of positive stock in active batches belonging to active products, calculated as `availableQtyKG × purchasePrice`. `summary.activeInStockProducts` counts unique active products with positive active-batch stock. These inventory KPIs are across all matching products, not only the visible table page, and respect the selected branch.

The Batch-wise endpoint supports `page`, `limit`, `branchId`, `productId`, `search`, `isActive`, and `export=true`. Its rows include batch, product, branch, quantities, cost, and status. The response includes `filters.branchId` with the effective branch. Restricted users are always forced to their assigned branch, including on exports.

## UI changes

Add KPI cards above the Product-wise table:

1. **Inventory Value** — show `summary.inventoryValue` using the existing currency formatter. Add a short explanation or tooltip that the value includes active products with positive stock and is based on active inventory batches.
2. **Total Products** — show `summary.totalProducts`, representing all Product-wise rows matching the active product/search filters across every page.
3. Optionally show **Active In-stock Products** using `summary.activeInStockProducts` so the first two cards are clearly distinguished from the subset used in inventory valuation.

Add a Branch dropdown next to the Inventory Management filters and apply it to both Product-wise and Batch-wise views. Use the existing active branch source. For users with All-branch access, offer **All Branches** and each individual branch. Omit `branchId` for All Branches, and send the selected branch's actual ID otherwise. For restricted users, show only permitted branch options and keep honoring the server-enforced scope. Never send `all`, `ALL`, `null`, or `undefined` as a branch ID.

When the branch changes, reset both tables to page 1 and refetch Product-wise rows, KPIs, and pagination plus Batch-wise rows using the same applicable branch/search/product filters. Include every filter in query/cache keys and discard stale responses. Keep KPI totals independent of page changes. Empty success responses show zero values; loading and errors remain distinct from zero.

The Product-wise table's stock quantities and status must use the selected branch's Inventory rows. Batch-wise rows must also be restricted to that branch. Search, total product count, and inventory value should stay coherent with the active filters. Keep both exports branch-aware by sending the same `branchId`, `productId`, and `search` filters with `export=true` (also include `isActive` for Batch-wise export).

## Acceptance checks

Verify All Branches and each individual branch in both views, restricted-user access, products with zero stock, inactive products/batches, positive stock in multiple branches, different batch purchase prices, search, page changes, empty results, exports, and rapid filter changes. Confirm Inventory Value equals the sum of active in-stock batch quantity times purchase price for the selected branch and matching product/search filters, while Total Products matches the Product-wise result count across all pages. Run frontend typecheck/lint and relevant tests, and report any UI flow that could not be verified.
