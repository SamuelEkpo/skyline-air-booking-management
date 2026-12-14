// Small shared presentation primitives (Phase 1 design system).
// StatCard renders only values its caller passes from live data;
// StatusChip maps a flight/booking status to a labelled pill.
import { statusPill } from "./live";

export function StatCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: React.ReactNode;
  sub?: string;
}) {
  return (
    <div className="stat-card">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub ? <div className="stat-sub">{sub}</div> : null}
    </div>
  );
}

export function StatusChip({ status }: { status: string }) {
  const pill = statusPill(status);
  return <span className={`badge ${pill.cls}`}>{pill.label}</span>;
}
