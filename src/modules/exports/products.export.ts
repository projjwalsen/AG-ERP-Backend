import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { ExportColumn } from "../../core/utils/export.service";
import { money, MONEY_FMT } from "./export-meta";

export const productColumns: ExportColumn<any>[] = [
  { header: "Product Name", key: "name", width: 36 },
  { header: "Category", value: (row) => row.category || "ALL", width: 14 },
  { header: "Product Type", value: (row) => row.productType || "-", width: 16 },
  { header: "Usage", value: (row) => row.usageType || "NORMAL", width: 14 },
  { header: "HSN", value: (row) => row.hsnNo || "-", width: 14 },
  { header: "GST %", value: (row) => money(row.applicableGST), width: 10, numFmt: "0.00" },
  { header: "Base Unit", key: "baseUnit", width: 12 },
  { header: "Operational Unit", key: "operationalUnit", width: 16 },
  { header: "Density (kg/L)", value: (row) => row.density == null ? "-" : money(row.density), width: 14 },
  { header: "Sell Price", value: (row) => money(row.sellPricePerUnit), width: 14, numFmt: MONEY_FMT },
  { header: "Min Stock (KG)", value: (row) => row.minimumStockKG == null ? "-" : money(row.minimumStockKG), width: 16, numFmt: MONEY_FMT },
  { header: "Status", value: (row) => row.isActive ? "Active" : "Inactive", width: 12 },
  { header: "Created On", value: (row) => formatISTDateOnly(row.createdAt), width: 16 },
];
