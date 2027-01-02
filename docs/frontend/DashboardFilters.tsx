"use client";

import * as React from "react";

export type DashboardPeriod = "ALL" | "LAST_FINANCIAL_YEAR" | "LAST_3_MONTHS" | "LAST_QUARTER" | "LAST_MONTH" | "TODAY" | "CUSTOM";
export interface DashboardFilterValue {
  period: DashboardPeriod;
  branchId?: string;
  startDate?: string;
  endDate?: string;
}
export interface DashboardBranchOption { id: string; name: string; code?: string }
const periods: { id: DashboardPeriod; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "LAST_FINANCIAL_YEAR", label: "Last FYear" },
  { id: "LAST_3_MONTHS", label: "Last 3 Months" },
  { id: "LAST_QUARTER", label: "Last Quarter (3 months)" },
  { id: "LAST_MONTH", label: "Last Month" },
  { id: "TODAY", label: "Today" },
  { id: "CUSTOM", label: "Custom" },
];

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

/** Place in the Dashboard header's right-hand area. onChange receives valid API parameters only. */
export function DashboardFilters({ value, branches, allowAllBranches, loading = false, onChange }: {
  value: DashboardFilterValue;
  branches: DashboardBranchOption[];
  allowAllBranches: boolean;
  loading?: boolean;
  onChange: (value: DashboardFilterValue) => void;
}) {
  const id = React.useId();
  const [period, setPeriod] = React.useState(value.period);
  const [branchId, setBranchId] = React.useState(value.branchId ?? "");
  const [startDate, setStartDate] = React.useState(value.startDate ?? "");
  const [endDate, setEndDate] = React.useState(value.endDate ?? "");
  React.useEffect(() => {
    setPeriod(value.period);
    setBranchId(value.branchId ?? "");
    setStartDate(value.startDate ?? "");
    setEndDate(value.endDate ?? "");
  }, [value.period, value.branchId, value.startDate, value.endDate]);

  const custom = period === "CUSTOM";
  const error = !startDate || !endDate ? "Select both dates and apply the range."
    : !validDate(startDate) || !validDate(endDate) ? "Enter valid calendar dates."
    : startDate > endDate ? "Start date cannot be after end date." : "";
  const permittedBranch = allowAllBranches || (branchId !== "" && branches.some(branch => branch.id === branchId));
  const apply = (nextPeriod: DashboardPeriod, nextBranch = branchId) => {
    if (!allowAllBranches && !branches.some(branch => branch.id === nextBranch)) return;
    if (nextPeriod === "CUSTOM" && error) return;
    onChange({
      period: nextPeriod,
      ...(nextBranch ? { branchId: nextBranch } : {}),
      ...(nextPeriod === "CUSTOM" ? { startDate, endDate } : {}),
    });
  };
  const inputClass = "h-10 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-400";

  return (
    <form className="ml-auto flex w-full flex-wrap items-end justify-end gap-3 lg:w-auto" noValidate
      onSubmit={event => { event.preventDefault(); apply(period); }} aria-label="Dashboard filters">
      <label htmlFor={`${id}-period`} className="flex flex-col gap-1 text-xs font-medium text-gray-600">
        Period
        <select id={`${id}-period`} className={inputClass} value={period} onChange={event => {
          const next = event.target.value as DashboardPeriod;
          setPeriod(next);
          if (next !== "CUSTOM") apply(next);
        }}>
          {periods.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      <label htmlFor={`${id}-branch`} className="flex flex-col gap-1 text-xs font-medium text-gray-600">
        Branch
        <select id={`${id}-branch`} className={inputClass} value={branchId}
          disabled={!branches.length || (!allowAllBranches && branches.length <= 1)}
          onChange={event => { setBranchId(event.target.value); apply(period, event.target.value); }}>
          {allowAllBranches && <option value="">All Branches</option>}
          {!allowAllBranches && !branches.length && <option value="">Loading assigned branch...</option>}
          {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select>
      </label>
      <label htmlFor={`${id}-from`} className="flex flex-col gap-1 text-xs font-medium text-gray-600">
        From
        <input id={`${id}-from`} className={inputClass} type="date" disabled={!custom} value={startDate}
          aria-describedby={custom && error ? `${id}-error` : undefined}
          onChange={event => setStartDate(event.target.value)} />
      </label>
      <label htmlFor={`${id}-to`} className="flex flex-col gap-1 text-xs font-medium text-gray-600">
        To
        <input id={`${id}-to`} className={inputClass} type="date" disabled={!custom} value={endDate}
          aria-describedby={custom && error ? `${id}-error` : undefined}
          onChange={event => setEndDate(event.target.value)} />
      </label>
      {custom && <button className="h-10 rounded-lg bg-emerald-600 px-4 text-sm font-medium text-white disabled:opacity-50"
        type="submit" disabled={Boolean(error) || !permittedBranch || loading}>Apply Range</button>}
      {custom && error && <p id={`${id}-error`} role="status" className="w-full text-right text-xs text-amber-700">{error}</p>}
    </form>
  );
}
