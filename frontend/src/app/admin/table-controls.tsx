"use client";

// Client-side search / status filter / pagination over rows the admin
// API already returned (Phase 5). No extra requests, no invented
// data — the controls only narrow what was fetched, and the counts
// shown are counts of the fetched rows.

import { useMemo, useState } from "react";
import styles from "./admin.module.css";

export type TableState<T> = {
  query: string;
  setQuery: (q: string) => void;
  status: string;
  setStatus: (s: string) => void;
  statuses: string[];
  page: number;
  setPage: (p: number) => void;
  pageCount: number;
  total: number;
  filtered: T[];
  paged: T[];
  rangeStart: number;
  rangeEnd: number;
};

export function useTable<T>(
  rows: T[],
  searchText: (row: T) => string,
  statusOf?: (row: T) => string,
  pageSize = 10,
): TableState<T> {
  const [query, setQueryRaw] = useState("");
  const [status, setStatusRaw] = useState("");
  const [pageRaw, setPage] = useState(1);

  const statuses = useMemo(
    () => (statusOf ? Array.from(new Set(rows.map(statusOf).filter(Boolean))).sort() : []),
    [rows, statusOf],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusOf && status && statusOf(row) !== status) return false;
      if (q && !searchText(row).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, query, status, searchText, statusOf]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(pageRaw, pageCount);
  const paged = filtered.slice((page - 1) * pageSize, page * pageSize);

  return {
    query,
    setQuery: (q) => {
      setQueryRaw(q);
      setPage(1);
    },
    status,
    setStatus: (s) => {
      setStatusRaw(s);
      setPage(1);
    },
    statuses,
    page,
    setPage,
    pageCount,
    total: rows.length,
    filtered,
    paged,
    rangeStart: filtered.length === 0 ? 0 : (page - 1) * pageSize + 1,
    rangeEnd: (page - 1) * pageSize + paged.length,
  };
}

export function TableControls<T>({
  id,
  label,
  table,
  statusLabel = "Status",
}: {
  id: string;
  label: string;
  table: TableState<T>;
  statusLabel?: string;
}) {
  return (
    <div className={styles.controls}>
      <label className={styles.controlField} htmlFor={`${id}-search`}>
        Search {label}
        <input
          id={`${id}-search`}
          type="search"
          value={table.query}
          onChange={(e) => table.setQuery(e.target.value)}
          placeholder={`Filter ${label}…`}
        />
      </label>
      {table.statuses.length > 1 && (
        <label className={styles.controlField} htmlFor={`${id}-status`}>
          {statusLabel}
          <select id={`${id}-status`} value={table.status} onChange={(e) => table.setStatus(e.target.value)}>
            <option value="">All</option>
            {table.statuses.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className={styles.pager}>
        <span className={styles.pagerInfo} aria-live="polite">
          {table.filtered.length === 0
            ? `No ${label} match`
            : `Showing ${table.rangeStart}–${table.rangeEnd} of ${table.filtered.length}`}
          {table.filtered.length !== table.total ? ` (${table.total} loaded)` : ""}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={table.page <= 1}
          onClick={() => table.setPage(table.page - 1)}
          aria-label={`Previous page of ${label}`}
        >
          ← Prev
        </button>
        <span className={styles.pagerInfo}>
          Page {table.page} of {table.pageCount}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={table.page >= table.pageCount}
          onClick={() => table.setPage(table.page + 1)}
          aria-label={`Next page of ${label}`}
        >
          Next →
        </button>
      </div>
    </div>
  );
}
