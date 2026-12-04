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

function payBadge(status: string) {
  const cls =
    status === "PAID" || status === "PROCESSED"
      ? "badge-green"
      : status === "FAILED" || status === "CANCELLED" || status === "REJECTED"
        ? "badge-red"
        : "badge-amber";
  return <span className={`badge ${cls}`}>{status}</span>;
}

const inputStyle = { width: "100%" } as const;

export default function FinanceSection() {
  const [visible, setVisible] = useState(false);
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
      return;
    }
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

  if (!visible || !summary) return null;

  const currencies = Object.entries(summary.currencies);

  return (
    <>
      <section className="table-wrap" style={{ paddingBottom: "1.1rem" }}>
        <h3>Finance (Phase 6)</h3>
        <div style={{ padding: "0.4rem 1.2rem 0" }}>
          {summary.provider.active === "STUB" ? (
            <p style={{ color: "var(--muted)" }}>
              <strong>No payment gateway is configured.</strong> Payments run on the stub provider: bookings are
              recorded as unpaid, no money is collected, and tickets stay invalid for travel. Configure{" "}
              <code>PAYSTACK_SECRET_KEY</code> on the backend to enable Paystack checkout.
            </p>
          ) : (
            <p style={{ color: "var(--muted)" }}>
              Active payment provider: <strong>{summary.provider.active}</strong>. A payment counts as collected
              revenue only after the provider confirms it (verified webhook or server-side verification).
            </p>
          )}
          {notice && <p className="notice">{notice}</p>}
          {error && <p className="error">{error}</p>}
        </div>
        {currencies.length === 0 && (
          <p style={{ padding: "0 1.2rem", color: "var(--muted)" }}>No payments, refunds or expenses recorded yet.</p>
        )}
        {currencies.map(([currency, c]) => (
          <div key={currency} className="stat-grid" style={{ padding: "0.6rem 1.2rem 0" }}>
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
          <p style={{ padding: "0 1.2rem 1rem", color: "var(--muted)" }}>No collected revenue yet — only verified PAID payments count.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Route</th><th>Currency</th><th>Payments</th><th>Collected</th></tr>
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
        {payments.length === 0 ? (
          <p style={{ padding: "0 1.2rem 1rem", color: "var(--muted)" }}>No payments recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Booking</th><th>Passenger</th><th>Flight</th><th>Amount</th><th>Status</th><th>Provider</th><th>Paid at</th></tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td>{p.bookingReference}</td>
                  <td>{p.passenger.name}<br /><span style={{ color: "var(--muted)" }}>{p.passenger.email}</span></td>
                  <td>{p.flight.flightNumber}<br /><span style={{ color: "var(--muted)" }}>{p.flight.route}</span></td>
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

      <section className="table-wrap" style={{ paddingBottom: "1.1rem" }}>
        <h3>Refunds</h3>
        <form onSubmit={requestRefund} style={{ display: "grid", gap: "0.6rem", padding: "0 1.2rem 1rem", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          <label>Booking reference
            <input style={inputStyle} required value={refundForm.bookingReference} onChange={(e) => setRefundForm({ ...refundForm, bookingReference: e.target.value })} placeholder="SKY-XXXXXX" />
          </label>
          <label>Reason
            <input style={inputStyle} required value={refundForm.reason} onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })} placeholder="Why is money going back?" />
          </label>
          <label>Amount (blank = full remainder)
            <input style={inputStyle} type="number" min="0" step="0.01" value={refundForm.amount} onChange={(e) => setRefundForm({ ...refundForm, amount: e.target.value })} />
          </label>
          <div style={{ alignSelf: "end" }}>
            <button type="submit" disabled={busy}>Request refund</button>
          </div>
        </form>
        {refunds.length === 0 ? (
          <p style={{ padding: "0 1.2rem", color: "var(--muted)" }}>No refunds recorded yet. Cancelling a paid booking requests one automatically.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Booking</th><th>Amount</th><th>Reason</th><th>Status</th><th>Requested by</th><th>Action</th></tr>
            </thead>
            <tbody>
              {refunds.map((r) => (
                <tr key={r.id}>
                  <td>{r.bookingReference ?? r.bookingId}</td>
                  <td>{formatMoney(r.amount, r.currency)}</td>
                  <td>{r.reason}</td>
                  <td>{payBadge(r.status)}</td>
                  <td>{r.requestedBy}</td>
                  <td>
                    {r.status === "REQUESTED" ? (
                      <span style={{ display: "inline-flex", gap: "0.4rem" }}>
                        <button type="button" disabled={busy} onClick={() => void approveRefund(r.id)}>Approve &amp; pay out</button>
                        <button type="button" disabled={busy} onClick={() => void rejectRefund(r.id)}>Reject</button>
                      </span>
                    ) : (
                      <span style={{ color: "var(--muted)" }}>{r.approvedBy ?? "—"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="table-wrap" style={{ paddingBottom: "1.1rem" }}>
        <h3>Operating expenses</h3>
        <form onSubmit={addExpense} style={{ display: "grid", gap: "0.6rem", padding: "0 1.2rem 1rem", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          <label>Category
            <input style={inputStyle} required value={expenseForm.category} onChange={(e) => setExpenseForm({ ...expenseForm, category: e.target.value })} placeholder="FUEL, MAINTENANCE, SALARIES…" />
          </label>
          <label>Amount (NGN)
            <input style={inputStyle} required type="number" min="0" step="0.01" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} />
          </label>
          <label>Note
            <input style={inputStyle} value={expenseForm.note} onChange={(e) => setExpenseForm({ ...expenseForm, note: e.target.value })} />
          </label>
          <div style={{ alignSelf: "end" }}>
            <button type="submit" disabled={busy}>Record expense</button>
          </div>
        </form>
        {expenses.length === 0 ? (
          <p style={{ padding: "0 1.2rem", color: "var(--muted)" }}>No expenses recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Date</th><th>Category</th><th>Amount</th><th>Note</th><th>Recorded by</th></tr>
            </thead>
            <tbody>
              {expenses.map((x) => (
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
