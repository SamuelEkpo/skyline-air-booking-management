import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app";

// The public flight information board (GET /api/flights/board) feeds
// the live status board on the public site. Seed flights depart 7 days
// after the seed ran (see the pretest script), so the board for that
// date must list them with their operational fields — the board is a
// read model over the same Flight rows search uses, never a sample.
function dateStr(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

describe("GET /api/flights/board", () => {
  it("lists the seeded day's departures with status fields and a snapshot time", async () => {
    const res = await request(app).get("/api/flights/board").query({ date: dateStr(7) });
    expect(res.status).toBe(200);
    expect(res.body.date).toBe(dateStr(7));
    expect(typeof res.body.generatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(res.body.generatedAt))).toBe(false);
    expect(Array.isArray(res.body.departures)).toBe(true);
    expect(Array.isArray(res.body.arrivals)).toBe(true);

    const losAbv = res.body.departures.filter(
      (f: { origin: string; destination: string }) => f.origin === "LOS" && f.destination === "ABV",
    );
    expect(losAbv.length).toBeGreaterThanOrEqual(3);
    for (const f of res.body.departures) {
      expect(typeof f.flightNumber).toBe("string");
      expect(typeof f.status).toBe("string");
      expect(f.departureAt.slice(0, 10)).toBe(dateStr(7));
    }
    // Departures are chronological.
    const times = res.body.departures.map((f: { departureAt: string }) => f.departureAt);
    expect([...times].sort()).toEqual(times);
  });

  it("returns empty lists for a day with no flights", async () => {
    const res = await request(app).get("/api/flights/board").query({ date: "2031-01-05" });
    expect(res.status).toBe(200);
    expect(res.body.departures).toEqual([]);
    expect(res.body.arrivals).toEqual([]);
  });

  it("rejects a malformed date with 400", async () => {
    const res = await request(app).get("/api/flights/board").query({ date: "next Friday" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_BOARD_PARAMS");
  });

  it("defaults to today when no date is given", async () => {
    const res = await request(app).get("/api/flights/board");
    expect(res.status).toBe(200);
    expect(res.body.date).toBe(new Date().toISOString().slice(0, 10));
  });
});
