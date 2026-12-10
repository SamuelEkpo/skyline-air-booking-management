import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app";

// Phase 2 — OpenAPI (spec §9). The document is built in src/openapi.ts
// and served at /openapi.json; this suite pins the full route inventory
// so a route cannot ship undocumented, and checks the document carries
// no secret values.

const EXPECTED_PATHS: Record<string, string[]> = {
  "/health": ["get"],
  "/openapi.json": ["get"],
  "/api/docs": ["get"],
  "/api/airports": ["get"],
  "/api/auth/register": ["post"],
  "/api/auth/login": ["post"],
  "/api/auth/providers": ["get"],
  "/api/auth/oauth/{provider}/start": ["get"],
  "/api/auth/oauth/{provider}/callback": ["get"],
  "/api/auth/me": ["get", "patch"],
  "/api/auth/bookings": ["get"],
  "/api/flights/search": ["get"],
  "/api/flights/board": ["get"],
  "/api/flights/{id}": ["get"],
  "/api/flights/{id}/seats": ["get"],
  "/api/bookings": ["post"],
  "/api/bookings/{reference}": ["get"],
  "/api/bookings/{reference}/cancel": ["post"],
  "/api/bookings/{reference}/check-in": ["post"],
  "/api/bookings/{reference}/modify": ["post"],
  "/api/bookings/{reference}/tickets": ["get"],
  "/api/bookings/lookup": ["post"],
  "/api/bookings/{reference}/tickets/pdf": ["get"],
  "/api/bookings/{reference}/tickets/resend": ["post"],
  "/api/bookings/{reference}/passengers/{passengerId}/boarding-pass/pdf": ["get"],
  "/api/admin/tickets/verify": ["post"],
  "/api/admin/bookings/{reference}/tickets/resend": ["post"],
  "/api/bookings/{reference}/pay": ["post"],
  "/api/bookings/{reference}/pay/verify": ["post"],
  "/api/bookings/{reference}/payment": ["get"],
  "/api/payments/webhook/paystack": ["post"],
  "/api/payments/webhook/flutterwave": ["post"],
  "/api/bookings/{reference}/passengers/{passengerId}/check-in": ["post"],
  "/api/bookings/{reference}/passengers/{passengerId}/boarding-pass": ["get"],
  "/api/tickets/{ticketNumber}": ["get"],
  "/api/tickets/{ticketNumber}/pdf": ["get"],
  "/api/admin/boarding/validate": ["post"],
  "/api/admin/flights/{id}/boarding": ["get"],
  "/api/admin/tickets": ["get"],
  "/api/admin/stats": ["get"],
  "/api/admin/bookings": ["get"],
  "/api/admin/passengers": ["get"],
  "/api/admin/passengers/{id}/bookings": ["get"],
  "/api/admin/audit-logs": ["get"],
  "/api/admin/employees": ["get", "post"],
  "/api/admin/employees/{id}": ["get", "patch"],
  "/api/admin/airports": ["get", "post"],
  "/api/admin/airports/{id}": ["patch", "delete"],
  "/api/admin/routes": ["get", "post"],
  "/api/admin/routes/{id}": ["patch", "delete"],
  "/api/admin/aircraft": ["get", "post"],
  "/api/admin/aircraft/{id}": ["get", "patch"],
  "/api/admin/aircraft/{id}/maintenance": ["get", "post"],
  "/api/admin/maintenance/{id}": ["patch"],
  "/api/admin/flights": ["get", "post"],
  "/api/admin/flights/{id}": ["patch"],
  "/api/admin/flights/{id}/status": ["post"],
  "/api/admin/flights/{id}/crew": ["get", "post"],
  "/api/admin/flights/{id}/crew/{assignmentId}": ["delete"],
  "/api/admin/payments": ["get"],
  "/api/admin/finance/summary": ["get"],
  "/api/admin/finance/revenue": ["get"],
  "/api/admin/finance/expenses": ["get", "post"],
  "/api/admin/refunds": ["get", "post"],
  "/api/admin/refunds/{id}/approve": ["post"],
  "/api/admin/refunds/{id}/reject": ["post"],
  // Phase 7 — notifications (Module L), support + CRM (Module K).
  "/api/auth/notifications": ["get"],
  "/api/auth/notifications/{id}/read": ["patch"],
  "/api/support/tickets": ["get", "post"],
  "/api/support/tickets/{id}": ["get"],
  "/api/support/tickets/{id}/messages": ["post"],
  "/api/admin/support/tickets": ["get"],
  "/api/admin/support/tickets/{id}": ["get", "patch"],
  "/api/admin/notifications": ["get"],
  "/api/admin/notifications/dispatch-check-in-opened": ["post"],
  "/api/admin/passengers/{id}/profile": ["get"],
  "/api/admin/passengers/{id}/notes": ["get", "post"],
  "/api/admin/passengers/{id}/crm": ["patch"],
  // Phase 8 — reports & analytics (Module M) + PDF/Excel exports.
  "/api/admin/reports/revenue": ["get"],
  "/api/admin/reports/revenue/export": ["get"],
  "/api/admin/reports/bookings": ["get"],
  "/api/admin/reports/bookings/export": ["get"],
  "/api/admin/reports/passengers": ["get"],
  "/api/admin/reports/passengers/export": ["get"],
  "/api/admin/reports/flights": ["get"],
  "/api/admin/reports/flights/export": ["get"],
  "/api/admin/reports/routes": ["get"],
  "/api/admin/reports/routes/export": ["get"],
  "/api/admin/reports/aircraft-utilization": ["get"],
  "/api/admin/reports/aircraft-utilization/export": ["get"],
  "/api/admin/reports/employees": ["get"],
  "/api/admin/reports/employees/export": ["get"],
  "/api/admin/reports/refunds": ["get"],
  "/api/admin/reports/refunds/export": ["get"],
  "/api/admin/reports/transactions": ["get"],
  "/api/admin/reports/transactions/export": ["get"],
};

describe("GET /openapi.json", () => {
  it("serves a valid OpenAPI 3 document covering every route in the inventory", async () => {
    const res = await request(app).get("/openapi.json");
    expect(res.status).toBe(200);
    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.info.title).toBe("Skyline Air API");

    for (const [path, methods] of Object.entries(EXPECTED_PATHS)) {
      expect(res.body.paths[path], path).toBeDefined();
      for (const method of methods) {
        expect(res.body.paths[path][method], `${method.toUpperCase()} ${path}`).toBeDefined();
        expect(res.body.paths[path][method].summary).toBeTruthy();
        expect(res.body.paths[path][method].responses).toBeDefined();
      }
    }
    // No undocumented extras either: the served paths are exactly the inventory.
    expect(Object.keys(res.body.paths).sort()).toEqual(Object.keys(EXPECTED_PATHS).sort());
  });

  it("documents both admin security schemes and never contains secret values", async () => {
    const res = await request(app).get("/openapi.json");
    expect(res.body.components.securitySchemes.bearerAuth.scheme).toBe("bearer");
    expect(res.body.components.securitySchemes.adminKey.name).toBe("x-admin-key");
    const text = JSON.stringify(res.body);
    expect(text).not.toContain("skyline-admin-dev-key");
    expect(text).not.toContain("skyline-dev-jwt-secret");
  });
});

describe("GET /api/docs", () => {
  it("serves an HTML landing page that links the JSON spec and lists operations", async () => {
    const res = await request(app).get("/api/docs");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.text).toContain("/openapi.json");
    expect(res.text).toContain("/api/admin/employees");
  });
});
