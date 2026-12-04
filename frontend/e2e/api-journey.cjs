// Phase 9 — HTTP-level end-to-end journey against the running stack.
//
// Why this exists alongside the Playwright suite: the development
// VM's sandboxed Chromium is network-isolated from localhost (an
// environment policy), so browser journeys cannot reach a locally
// hosted stack there. This script drives the EXACT API calls the
// frontend makes, in the same order, against the real running
// backend + stub Paystack gateway, and also checks the frontend
// server serves its pages. In an environment where a browser can
// reach the stack, journeys.spec.ts covers the same flows through
// the DOM. Run by e2e/run.sh before the Playwright suite.
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:4100";
const FRONTEND = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";
const ADMIN_KEY = process.env.E2E_ADMIN_KEY ?? "";

let failures = 0;
function check(name, cond, extra = "") {
  if (cond) console.log(`  PASS ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name} ${extra}`);
  }
}

async function call(method, url, { body, headers } = {}) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...(headers ?? {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* binary / HTML */
  }
  return { status: res.status, json, text, headers: res.headers };
}

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

(async () => {
  console.log("API journey against", API, "frontend", FRONTEND);

  // Frontend serves its pages.
  for (const path of ["/", "/manage", "/admin", "/account"]) {
    const r = await call("GET", `${FRONTEND}${path}`);
    check(`frontend serves ${path}`, r.status === 200, `got ${r.status}`);
  }

  // Search → book.
  const search = await call(
    "GET",
    `${API}/api/flights/search?origin=LOS&destination=ABV&date=${tomorrow()}&passengers=1`,
  );
  check("search returns flights", search.status === 200 && search.json.outbound.length > 0);
  const flightId = search.json.outbound[0].id;

  const booked = await call("POST", `${API}/api/bookings`, {
    body: {
      flightId,
      fareClass: "ECONOMY",
      passenger: { firstName: "Journey", lastName: "Tester", email: "api.journey@example.com" },
      passengers: [{ firstName: "Journey", lastName: "Tester", type: "ADULT" }],
    },
  });
  check("booking created", booked.status === 201, `got ${booked.status} ${booked.text.slice(0, 200)}`);
  const reference = booked.json.reference;
  check("ticket starts NOT valid for travel", booked.json.tickets?.[0]?.validForTravel === false);

  // Pay via stub gateway: initialize → visit hosted checkout → verify.
  const pay = await call("POST", `${API}/api/bookings/${reference}/pay`);
  check("pay initialize returns a checkout URL", pay.status === 200 && typeof pay.json.authorizationUrl === "string", `got ${pay.status}`);
  const checkout = await call("GET", pay.json.authorizationUrl);
  check("stub checkout page loads (marks the txn paid)", checkout.status === 200);
  const verify = await call("POST", `${API}/api/bookings/${reference}/pay/verify`);
  check("server-side verify marks the payment PAID", verify.status === 200 && verify.json.payment?.status === "PAID", `got ${verify.status} ${verify.text.slice(0, 200)}`);
  const afterPay = await call("GET", `${API}/api/bookings/${reference}`);
  check("ticket becomes valid for travel", afterPay.json.tickets?.[0]?.validForTravel === true);

  // Check-in → boarding pass → staff validation (once only).
  const passengerId = afterPay.json.passengers[0].id;
  const checkin = await call("POST", `${API}/api/bookings/${reference}/passengers/${passengerId}/check-in`);
  check("per-passenger check-in issues a boarding pass", checkin.status === 201 && !!checkin.json.boardingPass, `got ${checkin.status} ${checkin.text.slice(0, 200)}`);
  const withPass = await call("GET", `${API}/api/bookings/${reference}`);
  const payload = withPass.json.boardingPasses?.[0]?.qrPayload;
  check("boarding pass carries a signed QR payload", typeof payload === "string" && payload.length > 20);

  const v1 = await call("POST", `${API}/api/admin/boarding/validate`, {
    headers: { "x-admin-key": ADMIN_KEY },
    body: { payload },
  });
  check("boarding validation succeeds first time", v1.status === 200 && v1.json.validated === true, `got ${v1.status}`);
  const v2 = await call("POST", `${API}/api/admin/boarding/validate`, {
    headers: { "x-admin-key": ADMIN_KEY },
    body: { payload },
  });
  check("second validation refused (ALREADY_BOARDED)", v2.status === 409 && v2.json.error?.code === "ALREADY_BOARDED", `got ${v2.status}`);

  // Support ticket → admin queue; analytics export; authz smoke.
  const email = `api.journey.${Date.now()}@example.com`;
  const reg = await call("POST", `${API}/api/auth/register`, {
    body: { firstName: "Journey", lastName: "Support", email, password: "api-journey-123" },
  });
  check("passenger registers", reg.status === 201 || reg.status === 200, `got ${reg.status}`);
  const token = reg.json.token;
  const subject = `API journey support ${Date.now()}`;
  const ticket = await call("POST", `${API}/api/support/tickets`, {
    headers: { Authorization: `Bearer ${token}` },
    body: { type: "ENQUIRY", subject, message: "Created by the Phase 9 API journey." },
  });
  check("support ticket created", ticket.status === 201, `got ${ticket.status} ${ticket.text.slice(0, 160)}`);
  const queue = await call("GET", `${API}/api/admin/support/tickets?limit=50`, {
    headers: { "x-admin-key": ADMIN_KEY },
  });
  check("admin support queue lists the ticket", queue.status === 200 && JSON.stringify(queue.json).includes(subject));

  const pdf = await fetch(`${API}/api/admin/reports/revenue/export?format=pdf`, {
    headers: { "x-admin-key": ADMIN_KEY },
  });
  const pdfBytes = Buffer.from(await pdf.arrayBuffer());
  check("revenue PDF export is a real PDF", pdf.status === 200 && pdfBytes.subarray(0, 5).toString("latin1") === "%PDF-", `got ${pdf.status}`);

  const anon = await call("GET", `${API}/api/admin/stats`);
  check("admin stats: 401 without a credential", anon.status === 401, `got ${anon.status}`);
  const asPassenger = await call("GET", `${API}/api/admin/stats`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  check("admin stats: 403 for a passenger token", asPassenger.status === 403, `got ${asPassenger.status}`);

  console.log(failures === 0 ? "API JOURNEY: ALL CHECKS PASSED" : `API JOURNEY: ${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error("API JOURNEY ERROR:", e);
  process.exit(1);
});
