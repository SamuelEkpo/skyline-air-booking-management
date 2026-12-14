import { test, expect, request as pwRequest } from "@playwright/test";

// Phase 9 e2e journeys (spec §10) against the full running stack:
// frontend (Next.js) + backend (Express/PostgreSQL) + stub Paystack
// gateway. Booted by e2e/run.sh; see docs/deployment.md.

const API = process.env.E2E_API_URL ?? "http://127.0.0.1:4100";
const ADMIN_KEY = process.env.E2E_ADMIN_KEY ?? "";

function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

test.describe("passenger journey", () => {
  test("search → book → pay (stub Paystack) → ticket valid → check-in → boarding validation", async ({ page }) => {
    // --- Search -------------------------------------------------------------
    await page.goto("/");
    await page.locator("label", { hasText: /^From/ }).locator("select").selectOption("LOS");
    await page.locator("label", { hasText: /^To/ }).locator("select").selectOption("ABV");
    await page.locator('input[type="date"]').first().fill(tomorrow());
    await page.getByRole("button", { name: "Search flights" }).click();

    // --- Select flight + cabin on /search, then stepped checkout --------------
    await expect(page).toHaveURL(/\/search\?/);
    const classBtn = page.locator("button", { hasText: "per adult" }).first();
    await expect(classBtn).toBeVisible();
    await classBtn.click();
    await page.getByRole("button", { name: /Continue to passengers/ }).click();
    await expect(page).toHaveURL(/\/booking\/passengers/);

    await page.locator("label", { hasText: "Contact email" }).locator("input").fill("e2e.passenger@example.com");
    await page.locator("label", { hasText: "Passenger 1 — first name" }).locator("input").fill("E2E");
    await page.locator("label", { hasText: "Passenger 1 — last name" }).locator("input").fill("Traveller");
    await page.getByRole("button", { name: /Continue to seats/ }).click();
    await expect(page).toHaveURL(/\/booking\/seats/);
    await page.getByRole("button", { name: /Skip — assign at check-in|Continue to baggage/ }).click();
    await expect(page).toHaveURL(/\/booking\/extras/);
    await page.getByRole("button", { name: /Continue to payment/ }).click();
    await expect(page).toHaveURL(/\/booking\/payment/);
    await page.getByRole("button", { name: /Confirm booking/ }).click();
    await page.getByRole("button", { name: /Continue to confirmation/ }).click();
    await expect(page).toHaveURL(/\/booking\/confirmation/);

    const refLocator = page.getByText(/SKY-[A-Z0-9]{6}/).first();
    await expect(refLocator).toBeVisible();
    const reference = ((await refLocator.textContent()) ?? "").match(/SKY-[A-Z0-9]+/)?.[0] ?? "";
    expect(reference).toMatch(/^SKY-[A-Z0-9]+$/);

    // --- Manage: ticket starts invalid ---------------------------------------
    await page.goto(`/manage?ref=${reference}`);
    await expect(page.getByText("Payment not collected yet")).toBeVisible();
    await expect(page.getByText("Valid for travel")).toHaveCount(0);

    // --- Pay via the stub gateway's hosted checkout ---------------------------
    await page.getByRole("button", { name: "Pay now" }).click();
    await expect(page).toHaveURL(/127\.0\.0\.1:4500\/checkout\//);
    await expect(page.getByRole("heading", { name: /Stub checkout/ })).toBeVisible();
    await page.getByRole("link", { name: "Return to Skyline Air" }).click();
    await expect(page).toHaveURL(new RegExp(`/manage\\?ref=${reference}`));

    // --- Server-side verify flips payment + ticket ----------------------------
    await page.getByRole("button", { name: "I have paid — check status" }).click();
    await expect(page.getByText("Payment confirmed by the provider")).toBeVisible();
    await expect(page.getByText("Valid for travel")).toBeVisible();

    // --- Check-in: boarding pass with a real QR --------------------------------
    await page.getByRole("button", { name: "Check in E2E" }).click();
    await expect(page.getByText("BOARDING PASS")).toBeVisible();
    await expect(page.getByAltText(/Boarding pass QR code/)).toBeVisible();

    // --- Boarding validation (staff API; there is no staff UI for this) --------
    const api = await pwRequest.newContext({ baseURL: API });
    const bookingRes = await api.get(`/api/bookings/${reference}`);
    expect(bookingRes.ok()).toBeTruthy();
    const booking = await bookingRes.json();
    const payload = booking.boardingPasses?.[0]?.qrPayload;
    expect(typeof payload).toBe("string");

    const first = await api.post("/api/admin/boarding/validate", {
      headers: { "x-admin-key": ADMIN_KEY },
      data: { payload },
    });
    expect(first.status()).toBe(200);
    expect((await first.json()).validated).toBe(true);

    const second = await api.post("/api/admin/boarding/validate", {
      headers: { "x-admin-key": ADMIN_KEY },
      data: { payload },
    });
    expect(second.status()).toBe(409);
    expect((await second.json()).error.code).toBe("ALREADY_BOARDED");
    await api.dispose();
  });
});

test.describe("admin journey", () => {
  test("unlock → dashboard → analytics PDF export → support queue shows a passenger ticket", async ({ page }) => {
    // Seed a support ticket through the API as a registered passenger.
    const api = await pwRequest.newContext({ baseURL: API });
    const email = `e2e.support.${Date.now()}@example.com`;
    const reg = await api.post("/api/auth/register", {
      data: { firstName: "Support", lastName: "Seeker", email, password: "e2e-password-123" },
    });
    expect(reg.ok()).toBeTruthy();
    const token = (await reg.json()).token;
    const subject = `E2E support question ${Date.now()}`;
    const created = await api.post("/api/support/tickets", {
      headers: { Authorization: `Bearer ${token}` },
      data: { type: "ENQUIRY", subject, message: "Created by the Phase 9 e2e suite." },
    });
    expect(created.ok()).toBeTruthy();
    await api.dispose();

    // Unlock the dashboard with the admin key.
    await page.goto("/admin");
    await page.locator("label", { hasText: "Admin key" }).locator("input").fill(ADMIN_KEY);
    await page.getByRole("button", { name: "Unlock dashboard" }).click();

    // Overview renders from the live stats endpoint.
    await expect(page.getByRole("heading", { name: /Operations overview/ })).toBeVisible();

    // Analytics is its own admin sub-route (Phase 5 shell); the admin
    // key stays in sessionStorage for the tab, so no re-unlock.
    await page.goto("/admin/reports");
    await expect(page.getByRole("heading", { name: /Analytics & reports/ })).toBeVisible();

    // PDF export downloads a real file.
    const revenueRow = page.locator("div", { hasText: /^Revenue/ }).filter({ has: page.getByRole("button", { name: "PDF" }) });
    const downloadPromise = page.waitForEvent("download");
    await revenueRow.getByRole("button", { name: "PDF" }).first().click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("skyline-revenue-report.pdf");

    // The support queue (its own sub-route) lists the passenger's ticket.
    await page.goto("/admin/support");
    await expect(page.getByRole("heading", { name: /Support queue/ })).toBeVisible();
    await expect(page.getByText(subject)).toBeVisible();
  });
});

test.describe("running-stack security smoke", () => {
  test("admin API: 401 without a credential, 403 for a passenger token", async () => {
    const api = await pwRequest.newContext({ baseURL: API });
    const anon = await api.get("/api/admin/stats");
    expect(anon.status()).toBe(401);

    const email = `e2e.sec.${Date.now()}@example.com`;
    const reg = await api.post("/api/auth/register", {
      data: { firstName: "Sec", lastName: "Smoke", email, password: "e2e-password-123" },
    });
    const token = (await reg.json()).token;
    const asPassenger = await api.get("/api/admin/stats", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(asPassenger.status()).toBe(403);
    await api.dispose();
  });
});
