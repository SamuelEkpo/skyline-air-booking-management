// Phase 9 — performance measurement (spec §10, roadmap §5 Phase 9
// item 3). Measures key endpoints against a RUNNING backend backed
// by a seeded PostgreSQL database. No thresholds are asserted here —
// the script reports measured numbers; interpretation lives in
// docs/performance-notes.md.
//
// Usage:
//   PERF_API_URL=http://127.0.0.1:4200 PERF_ADMIN_KEY=<key> node scripts/perf-check.cjs
const API = process.env.PERF_API_URL ?? "http://127.0.0.1:4200";
const ADMIN_KEY = process.env.PERF_ADMIN_KEY ?? "";

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  return { n: samples.length, mean: +mean.toFixed(1), p95: +p95.toFixed(1), max: +sorted[sorted.length - 1].toFixed(1) };
}

async function timed(fn) {
  const t0 = performance.now();
  const res = await fn();
  return { ms: performance.now() - t0, res };
}

async function measure(label, fn, n = 20) {
  const samples = [];
  let status = 0;
  for (let i = 0; i < n; i++) {
    const { ms, res } = await timed(fn);
    samples.push(ms);
    status = res.status;
  }
  console.log(`${label.padEnd(46)} status ${status}  ${JSON.stringify(stats(samples))} ms`);
  return samples;
}

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

(async () => {
  const headers = { "x-admin-key": ADMIN_KEY };
  const searchUrl = `${API}/api/flights/search?origin=LOS&destination=ABV&date=${tomorrow()}&passengers=1`;

  console.log(`Performance check against ${API}`);
  await measure("GET /health", () => fetch(`${API}/health`), 30);
  await measure("GET /api/airports", () => fetch(`${API}/api/airports`), 30);
  await measure("GET /api/flights/search (LOS->ABV, tomorrow)", () => fetch(searchUrl), 30);
  await measure("GET /api/admin/stats", () => fetch(`${API}/api/admin/stats`, { headers }), 20);
  await measure("GET /api/admin/reports/revenue", () => fetch(`${API}/api/admin/reports/revenue`, { headers }), 20);
  await measure("GET /api/admin/reports/bookings", () => fetch(`${API}/api/admin/reports/bookings`, { headers }), 20);
  await measure("GET /api/admin/reports/transactions", () => fetch(`${API}/api/admin/reports/transactions`, { headers }), 20);

  // One search to find a flight for booking measurements.
  const search = await (await fetch(searchUrl)).json();
  const flightId = search.outbound[0].id;
  let seq = 0;
  await measure(
    "POST /api/bookings (sequential)",
    () =>
      fetch(`${API}/api/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          flightId,
          fareClass: "ECONOMY",
          passenger: { firstName: "Perf", lastName: `Check${seq}`, email: `perf${seq}@example.com` },
          passengers: [{ firstName: "Perf", lastName: `Check${seq++}`, type: "ADULT" }],
        }),
      }),
    10,
  );

  // Concurrency: 20 parallel searches, 10 parallel bookings.
  const conc = async (label, make, n) => {
    const t0 = performance.now();
    const results = await Promise.all(Array.from({ length: n }, () => timed(make)));
    const wall = performance.now() - t0;
    const ok = results.filter((r) => r.res.status >= 200 && r.res.status < 300).length;
    console.log(
      `${label.padEnd(46)} ${ok}/${n} ok, wall ${wall.toFixed(0)} ms, per-request ${JSON.stringify(stats(results.map((r) => r.ms)))} ms`,
    );
  };
  await conc("GET search ×20 parallel", () => fetch(searchUrl), 20);
  await conc(
    "POST /api/bookings ×10 parallel (same flight)",
    () =>
      fetch(`${API}/api/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          flightId,
          fareClass: "ECONOMY",
          passenger: { firstName: "PerfPar", lastName: `N${seq}`, email: `perfpar${seq}@example.com` },
          passengers: [{ firstName: "PerfPar", lastName: `N${seq++}`, type: "ADULT" }],
        }),
      }),
    10,
  );
})().catch((e) => {
  console.error("PERF CHECK ERROR:", e);
  process.exit(1);
});
