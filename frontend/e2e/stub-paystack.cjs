// Phase 9 e2e — local stub of the Paystack API (no live calls, no real
// keys). Implements just the surface the backend's Paystack adapter
// uses: POST /transaction/initialize and GET /transaction/verify/:ref,
// plus a human-clickable checkout page the browser is redirected to.
// A reference becomes "paid" the moment its checkout page is visited,
// mirroring a customer completing hosted checkout; verify then reports
// success with the exact amount/currency that were initialized, so the
// backend's amount-mismatch protection is exercised for real.
const http = require("http");

const PORT = Number(process.env.STUB_PAYSTACK_PORT ?? 4500);
const FRONTEND = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";
const txns = new Map(); // reference -> { amount, currency, paid }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const send = (code, type, body) => {
    res.writeHead(code, { "Content-Type": type });
    res.end(body);
  };
  const json = (code, obj) => send(code, "application/json", JSON.stringify(obj));

  if (req.method === "POST" && url.pathname === "/transaction/initialize") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      txns.set(body.reference, {
        amount: body.amount,
        currency: body.currency,
        paid: false,
        bookingReference: body.metadata?.bookingReference ?? "",
      });
      json(200, {
        status: true,
        message: "Authorization URL created",
        data: {
          authorization_url: `http://127.0.0.1:${PORT}/checkout/${encodeURIComponent(body.reference)}`,
          access_code: "stub-access-code",
          reference: body.reference,
        },
      });
    });
    return;
  }

  const verifyMatch = url.pathname.match(/^\/transaction\/verify\/(.+)$/);
  if (req.method === "GET" && verifyMatch) {
    const ref = decodeURIComponent(verifyMatch[1]);
    const txn = txns.get(ref);
    if (!txn) return json(404, { status: false, message: "Transaction not found" });
    return json(200, {
      status: true,
      message: "Verification successful",
      data: {
        status: txn.paid ? "success" : "abandoned",
        amount: txn.amount,
        currency: txn.currency,
        reference: ref,
      },
    });
  }

  const checkoutMatch = url.pathname.match(/^\/checkout\/(.+)$/);
  if (req.method === "GET" && checkoutMatch) {
    const ref = decodeURIComponent(checkoutMatch[1]);
    const txn = txns.get(ref);
    if (!txn) return send(404, "text/html", "<h1>Unknown transaction</h1>");
    txn.paid = true;
    const manageUrl = `${FRONTEND}/manage?ref=${encodeURIComponent(txn.bookingReference)}`;
    return send(
      200,
      "text/html",
      `<!doctype html><title>Stub Paystack checkout</title>
       <h1>Stub checkout — no real money</h1>
       <p>Reference: ${ref}</p>
       <p>This stub has marked the payment as completed.</p>
       <a id="return" href="${manageUrl}">Return to Skyline Air</a>`,
    );
  }

  return json(404, { status: false, message: "Not implemented by the e2e stub" });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`stub-paystack listening on http://127.0.0.1:${PORT}`);
});
