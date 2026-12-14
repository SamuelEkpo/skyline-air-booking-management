"use client";

// Phase 6 (Module J) admin finance sections: finance summary,
// revenue by route, the payment ledger, the refund queue and
// operating expenses.
//
// Everything shown here is computed by the backend from the
// Payment / Refund / Expense rows at request time — nothing is
// hardcoded. The section loads under its own permission gate
// (finance:read): a credential that may not read finance simply
// doesn't see the section, exactly like the other admin sections.
// Refund approve/reject and the expense form call the API, which
// re-checks permissions on every write.

import { useCallback, useEffect, useState } from "react";
import {
  Expense,
  FinanceSummary,
  LedgerPayment,
  Refund,
  RevenueRow,
  api,
  formatDate,
  formatMoney,
} from "../../lib/api";
import styles from "./admin.module.css";
import { TableControls, useTable } from "./table-controls";

function payBadge(status: string) {
  const cls =
    status === "PAID" || status === "PROCESSED"
      ? "badge-green"
      : status === "FAILED" || status === "CANCELLED" || status === "REJECTED"
        ? "badge-red"
        : "badge-amber";
  return <span className={`badge ${cls}`}>{status}</span>;
}

export default function FinanceSection() {
  const [visible, setVisible] = useState(false);
  const [checked, setChecked] = useState(false);
  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [revenue, setRevenue] = useState<RevenueRow[]>([]);
  const [payments, setPayments] = useState<LedgerPayment[]>([]);
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [expenseForm, setExpenseForm] = useState({ category: "", amount: "", note: "" });
  const [refundForm, setRefundForm] = useState({ bookingReference: "", reason: "", amount: "" });

  const load = useCallback(async () => {
    try {
      const s = await api<FinanceSummary>("/api/admin/finance/summary");
      setSummary(s);
      setVisible(true);
    } catch {
      // No finance:read on this credential — the section stays hidden.
      setVisible(false);
      setChecked(true);
      return;
    }
    setChecked(true);
    // The remaining reads ride along; each failure just empties its
    // table (the summary gate above is what controls visibility).
    try {
      const r = await api<{ rows: RevenueRow[] }>("/api/admin/finance/revenue?groupBy=route");
      setRevenue(r.rows);
    } catch { setRevenue([]); }
    try {
      const p = await api<{ payments: LedgerPayment[] }>("/api/admin/payments?limit=50");
      setPayments(p.payments);
    } catch { setPayments([]); }
    try {
      const rf = await api<{ refunds: Refund[] }>("/api/admin/refunds?limit=50");
      setRefunds(rf.refunds);
    } catch { setRefunds([]); }
    try {
      const ex = await api<{ expenses: Expense[] }>("/api/admin/finance/expenses?limit=50");
      setExpenses(ex.expenses);
    } catch { setExpenses([]); }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action failed.");
    } finally {
      setBusy(false);
    }
  }

  async function approveRefund(id: string) {
    await act(async () => {
      const res = await api<{ refund: Refund }>(`/api/admin/refunds/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
      return res.refund.status === "PROCESSED"
        ? `Refund ${res.refund.id} processed — ${formatMoney(res.refund.amount, res.refund.currency)} returned.`
        : `Refund ${res.refund.id} is ${res.refund.status.toLowerCase()} (the provider is settling it; the webhook completes it).`;
    });
  }

  async function rejectRefund(id: string) {
    await act(async () => {
      const res = await api<{ refund: Refund }>(`/api/admin/refunds/${id}/reject`, { method: "POST", body: JSON.stringify({}) });
      return `Refund for booking ${res.refund.bookingReference ?? ""} rejected.`;
    });
  }

  async function requestRefund(e: React.FormEvent) {
    e.preventDefault();
    await act(async () => {
      const body: Record<string, unknown> = {
        bookingReference: refundForm.bookingReference.trim(),
        reason: refundForm.reason.trim(),
      };
      if (refundForm.amount.trim()) body.amount = Number(refundForm.amount);
      const res = await api<{ refund: Refund }>("/api/admin/refunds", { method: "POST", body: JSON.stringify(body) });
      setRefundForm({ bookingReference: "", reason: "", amount: "" });
      return `Refund requested for ${res.refund.bookingReference}: ${formatMoney(res.refund.amount, res.refund.currency)} — awaiting approval.`;
    });
  }

  async function addExpense(e: React.FormEvent) {
    e.preventDefault();
    await act(async () => {
      const res = await api<{ expense: Expense }>("/api/admin/finance/expenses", {
        method: "POST",
        body: JSON.stringify({
          category: expenseForm.category.trim(),
          amount: Number(expenseForm.amount),
          note: expenseForm.note.trim() || null,
        }),
      });
      setExpenseForm({ category: "", amount: "", note: "" });
      return `Expense recorded: ${res.expense.category} ${formatMoney(res.expense.amount, res.expense.currency)}.`;
    });
  }

  const paymentsTable = useTable(payments, (x) => `${x.bookingReference} ${x.passenger.name} ${x.passenger.email} ${x.flight.flightNumber} ${x.status} ${x.provider ?? ""}`, (x) => x.status);
  const refundsTable = useTable(refunds, (x) => `${x.bookingReference ?? x.bookingId} ${x.reason} ${x.status} ${x.requestedBy}`, (x) => x.status);
  const expensesTable = useTable(expenses, (x) => `${x.category} ${x.note ?? ""} ${x.createdBy}`);

  if (!visible || !summary) {
    return checked ? (
      <div className={styles.empty}>
        <b>Finance not available to this credential.</b> The finance:read permission is required;
        the API enforces it on every request.
      </div>
    ) : null;
  }

  const currencies = Object.entries(summary.currencies);

  return (
    <>
      <section className={`table-wrap ${styles.padB}`}>
        <h3>Finance summary (Module J)</h3>
        <div className={styles.padTop}>
          {summary.provider.active === "STUB" ? (
            <p className={styles.muted}>
              <strong>No payment gateway is configured.</strong> Payments run on the stub provider: bookings are
              recorded as unpaid and no money is collected. Where Flutterwave is configured it runs on
              TEST keys, so test payments are never collected revenue either.
            </p>
          ) : (
            <p className={styles.muted}>
              Active payment provider: <strong>{summary.provider.active}</strong>. A payment counts as collected
              revenue only after the provider confirms it (verified webhook or server-side verification).
            </p>
          )}
          {notice && <p className="notice">{notice}</p>}
          {error && <p className="error">{error}</p>}
        </div>
        {currencies.length === 0 && (
          <p className={styles.mutedPad}>No payments, refunds or expenses recorded yet.</p>
        )}
        {currencies.map(([currency, c]) => (
          <div key={currency} className={`stat-grid ${styles.padGrid}`}>
            {[
              { label: `Collected revenue (${currency})`, value: formatMoney(c.collectedRevenue, currency), sub: "payments verified PAID" },
              { label: `Refunds processed (${currency})`, value: formatMoney(c.refundsProcessed, currency), sub: "money returned to passengers" },
              { label: `Expenses (${currency})`, value: formatMoney(c.expenses, currency), sub: "operating costs recorded" },
              { label: `Net (${currency})`, value: formatMoney(c.net, currency), sub: "collected − refunds − expenses" },
              { label: `Outstanding (${currency})`, value: formatMoney(c.outstanding.amount, currency), sub: `${c.outstanding.count} unpaid payment${c.outstanding.count === 1 ? "" : "s"} on live bookings` },
            ].map((card) => (
              <div className="stat-card" key={card.label}>
                <div className="stat-label">{card.label}</div>
                <div className="stat-value">{card.value}</div>
                <div className="stat-sub">{card.sub}</div>
              </div>
            ))}
          </div>
        ))}
      </section>

      <section className="table-wrap">
        <h3>Revenue by route</h3>
        {revenue.length === 0 ? (
          <p className={styles.padXb}>No collected revenue yet — only verified PAID payments count.</p>
        ) : (
          <table className="data">
            <thead>
              <tr><th scope="col">Route</th><th scope="col">Currency</th><th scope="col">Payments</th><th scope="col">Collected</th></tr>
            </thead>
            <tbody>
              {revenue.map((r) => (
                <tr key={`${r.currency}-${r.key}`}>
                  <td>{r.label}</td>
                  <td>{r.currency}</td>
                  <td>{r.payments}</td>
                  <td>{formatMoney(r.amount, r.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="table-wrap">
        <h3>Payment ledger</h3>
        {payments.length > 0 && <TableControls id="payments" label="payments" table={paymentsTable} />}
        {payments.length === 0 ? (
          <p className={styles.padXb}>No payments recorded yet.</p>
        ) : (
          <table className="data">
            <thead>
              <tr><th scope="col">Booking</th><th scope="col">Passenger</th><th scope="col">Flight</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">Provider</th><th scope="col">Paid at</th></tr>
            </thead>
            <tbody>
              {paymentsTable.paged.map((p) => (
                <tr key={p.id}>
                  <td>{p.bookingReference}</td>
                  <td>{p.passenger.name}<br /><span className={styles.muted}>{p.passenger.email}</span></td>
                  <td>{p.flight.flightNumber}<br /><span className={styles.muted}>{p.flight.route}</span></td>
                  <td>{formatMoney(p.amount, p.currency)}</td>
                  <td>{payBadge(p.status)}</td>
                  <td>{p.provider ?? "—"}</td>
                  <td>{p.paidAt ? formatDate(p.paidAt) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className={`table-wrap ${styles.padB}`}>
        <h3>Refunds</h3>
        {refunds.length > 0 && <TableControls id="refunds" label="refunds" table={refundsTable} />}
        <form className={styles.formGrid180} onSubmit={requestRefund}>
          <label className="field">Booking reference
            <input required value={refundForm.bookingReference} onChange={(e) => setRefundForm({ ...refundForm, bookingReference: e.target.value })} placeholder="SKY-XXXXXX" />
          </label>
          <label className="field">Reason
            <input required value={refundForm.reason} onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })} placeholder="Why is money going back?" />
          </label>
          <label className="field">Amount (blank = full remainder)
            <input type="number" min="0" step="0.01" value={refundForm.amount} onChange={(e) => setRefundForm({ ...refundForm, amount: e.target.value })} />
          </label>
          <div className={styles.alignEnd}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Request refund</button>
          </div>
        </form>
        {refunds.length === 0 ? (
          <p className={styles.mutedPad}>No refunds recorded yet. Cancelling a paid booking requests one automatically.</p>
        ) : (
          <table className="data">
            <thead>
              <tr><th scope="col">Booking</th><th scope="col">Amount</th><th scope="col">Reason</th><th scope="col">Status</th><th scope="col">Requested by</th><th scope="col">Action</th></tr>
            </thead>
            <tbody>
              {refundsTable.paged.map((r) => (
                <tr key={r.id}>
                  <td>{r.bookingReference ?? r.bookingId}</td>
                  <td>{formatMoney(r.amount, r.currency)}</td>
                  <td>{r.reason}</td>
                  <td>{payBadge(r.status)}</td>
                  <td>{r.requestedBy}</td>
                  <td>
                    {r.status === "REQUESTED" ? (
                      <span className={styles.inlineFlex}>
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void approveRefund(r.id)}>Approve &amp; pay out</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void rejectRefund(r.id)}>Reject</button>
                      </span>
                    ) : (
                      <span className={styles.muted}>{r.approvedBy ?? "—"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className={`table-wrap ${styles.padB}`}>
        <h3>Operating expenses</h3>
        {expenses.length > 0 && <TableControls id="expenses" label="expenses" table={expensesTable} />}
        <form className={styles.formGrid180} onSubmit={addExpense}>
          <label className="field">Category
            <input required value={expenseForm.category} onChange={(e) => setExpenseForm({ ...expenseForm, category: e.target.value })} placeholder="FUEL, MAINTENANCE, SALARIES…" />
          </label>
          <label className="field">Amount (NGN)
            <input required type="number" min="0" step="0.01" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} />
          </label>
          <label className="field">Note
            <input value={expenseForm.note} onChange={(e) => setExpenseForm({ ...expenseForm, note: e.target.value })} />
          </label>
          <div className={styles.alignEnd}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Record expense</button>
          </div>
        </form>
        {expenses.length === 0 ? (
          <p className={styles.mutedPad}>No expenses recorded yet.</p>
        ) : (
          <table className="data">
            <thead>
              <tr><th scope="col">Date</th><th scope="col">Category</th><th scope="col">Amount</th><th scope="col">Note</th><th scope="col">Recorded by</th></tr>
            </thead>
            <tbody>
              {expensesTable.paged.map((x) => (
                <tr key={x.id}>
                  <td>{formatDate(x.date)}</td>
                  <td>{x.category}</td>
                  <td>{formatMoney(x.amount, x.currency)}</td>
                  <td>{x.note ?? "—"}</td>
                  <td>{x.createdBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
