// Phase 8 — report exports (spec Module M, roadmap §5 Phase 8 item 3).
//
// PDF and Excel downloads for the Module M reports, gated by
// reports:export. Both renderers consume the SAME report objects the
// JSON endpoints return (built by src/reports.ts) via the table
// extraction below, so an export can never show different numbers
// from the API response it was generated from. PDF is rendered with
// pdfkit (the Phase 5 ticket stack); XLSX with src/xlsx.ts.

import PDFDocument from "pdfkit";
import { buildXlsx, type CellValue, type SheetTable } from "./xlsx";
import type { ReportName } from "./reports";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyReport = any;

const num = (v: string | number | null | undefined): CellValue => {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : String(v);
};

const pct = (rate: number | null | undefined): string =>
  rate === null || rate === undefined ? "—" : `${(rate * 100).toFixed(2)}%`;

const moneyMapText = (m: Record<string, string> | undefined): string =>
  Object.entries(m ?? {}).map(([c, amt]) => `${c} ${amt}`).join(" · ") || "—";

// One column per currency present anywhere in the rows, for money maps.
function currencyColumns(maps: (Record<string, string> | undefined)[]): string[] {
  const set = new Set<string>();
  for (const m of maps) for (const c of Object.keys(m ?? {})) set.add(c);
  return [...set].sort();
}

function summarySection(pairs: [string, CellValue][]): SheetTable {
  return { name: "Summary", columns: ["Measure", "Value"], rows: pairs };
}

function countSection(name: string, label: string, counts: Record<string, number>): SheetTable {
  return {
    name,
    columns: [label, "Count"],
    rows: Object.entries(counts).map(([k, v]) => [k, v]),
  };
}

// Extract export tables from a built report. The shapes mirror
// src/reports.ts exactly — if a builder changes shape, change here too
// (tests/phase8.test.ts exports every report and checks content).
export function reportTables(name: ReportName, data: AnyReport): SheetTable[] {
  switch (name) {
    case "revenue": {
      const summary: [string, CellValue][] = [
        ["Granularity", data.granularity],
        ["Payments counted", data.paymentsCount],
      ];
      for (const [currency, t] of Object.entries(data.totals as Record<string, { collected: string; refunds: string; net: string }>)) {
        summary.push([`${currency} collected`, num(t.collected)], [`${currency} refunds processed`, num(t.refunds)], [`${currency} net`, num(t.net)]);
      }
      const seriesRows: CellValue[][] = [];
      for (const row of data.series as { period: string; payments: number; currencies: Record<string, { collected: string; refunds: string; net: string }> }[]) {
        for (const [currency, v] of Object.entries(row.currencies)) {
          seriesRows.push([row.period, currency, num(v.collected), num(v.refunds), num(v.net), row.payments]);
        }
      }
      return [
        summarySection(summary),
        { name: "Series", columns: ["Period", "Currency", "Collected", "Refunds", "Net", "Payments"], rows: seriesRows },
      ];
    }
    case "bookings": {
      return [
        summarySection([
          ["Bookings", data.totals.bookings],
          ["Seats sold (non-cancelled)", data.totals.seatsSold],
          ["Travellers", data.totals.travellers],
          ["Booked value (not collected revenue)", moneyMapText(data.totals.bookedValue)],
          ["Cancellation rate", pct(data.totals.cancellationRate)],
        ]),
        countSection("By status", "Status", data.byStatus),
        countSection("By fare class", "Fare class", data.byFareClass),
        countSection("By traveller type", "Traveller type", data.byTravellerType),
        {
          name: "Series",
          columns: ["Date", "Bookings", "Seats"],
          rows: (data.series as { date: string; bookings: number; seats: number }[]).map((r) => [r.date, r.bookings, r.seats]),
        },
      ];
    }
    case "passengers": {
      return [
        summarySection([
          ["Passenger records", data.totals.passengerRecords],
          ["Accounts (password set)", data.totals.accounts],
          ["Guest records", data.totals.guestRecords],
          ["New registrations in period", data.totals.newRegistrations],
        ]),
        countSection("By traveller type", "Traveller type", data.byTravellerType),
        {
          name: "Registrations",
          columns: ["Date", "Registrations"],
          rows: (data.series as { date: string; registrations: number }[]).map((r) => [r.date, r.registrations]),
        },
        {
          name: "Top passengers",
          columns: ["Name", "Email", "Bookings", "Seats"],
          rows: (data.topPassengers as { name: string; email: string | null; bookings: number; seats: number }[]).map(
            (r) => [r.name, r.email, r.bookings, r.seats],
          ),
        },
      ];
    }
    case "flights": {
      return [
        summarySection([
          ["Flights", data.totals.flights],
          ["Capacity (seats)", data.totals.capacity],
          ["Seats sold", data.totals.seatsSold],
          ["Occupancy", pct(data.totals.occupancyRate)],
        ]),
        countSection("By status", "Status", data.byStatus),
        {
          name: "By airline",
          columns: ["Airline", "Flights"],
          rows: (data.byAirline as { airline: string; flights: number }[]).map((r) => [r.airline, r.flights]),
        },
        {
          name: "Series",
          columns: ["Date", "Flights", "Seats sold", "Capacity"],
          rows: (data.series as { date: string; flights: number; seatsSold: number; capacity: number }[]).map(
            (r) => [r.date, r.flights, r.seatsSold, r.capacity],
          ),
        },
      ];
    }
    case "routes": {
      const rows = data.rows as {
        route: string; flights: number; bookings: number; seatsSold: number; capacity: number;
        occupancyRate: number | null; distanceKm: number | null; estimatedDurationMinutes: number | null;
        isInternational: boolean | null; collected: Record<string, string>;
      }[];
      const currencies = currencyColumns(rows.map((r) => r.collected));
      return [
        {
          name: "Routes",
          columns: [
            "Route", "Flights", "Bookings", "Seats sold", "Capacity", "Occupancy",
            "Distance (km)", "Duration (min)", "International",
            ...currencies.map((c) => `Collected (${c})`),
          ],
          rows: rows.map((r) => [
            r.route, r.flights, r.bookings, r.seatsSold, r.capacity, pct(r.occupancyRate),
            r.distanceKm, r.estimatedDurationMinutes,
            r.isInternational === null ? "—" : r.isInternational ? "Yes" : "No",
            ...currencies.map((c) => num(r.collected[c])),
          ]),
        },
      ];
    }
    case "aircraft-utilization": {
      const summary: [string, CellValue][] = [
        ["Aircraft", data.fleet.totalAircraft],
        ["Assigned flights in period", data.fleet.assignedFlights],
        ["Unassigned flights in period", data.fleet.unassignedFlights],
      ];
      for (const [status, count] of Object.entries(data.fleet.byStatus as Record<string, number>)) {
        summary.push([`Aircraft ${status}`, count]);
      }
      return [
        summarySection(summary),
        {
          name: "Aircraft",
          columns: ["Registration", "Model", "Manufacturer", "Status", "Flights", "Flight minutes", "Seats sold", "Capacity", "Occupancy", "Maintenance open", "Maintenance overdue"],
          rows: (data.rows as {
            registration: string; model: string; manufacturer: string; status: string;
            flights: number; flightMinutes: number; seatsSold: number; capacity: number;
            occupancyRate: number | null; maintenanceOpen: number; maintenanceOverdue: number;
          }[]).map((r) => [
            r.registration, r.model, r.manufacturer, r.status, r.flights, r.flightMinutes,
            r.seatsSold, r.capacity, pct(r.occupancyRate), r.maintenanceOpen, r.maintenanceOverdue,
          ]),
        },
      ];
    }
    case "employees": {
      return [
        summarySection([
          ["Employees", data.totals.employees],
          ["Crew assignments in period", data.totals.crewAssignments],
        ]),
        {
          name: "By department",
          columns: ["Department", "Employees"],
          rows: (data.byDepartment as { department: string; employees: number }[]).map((r) => [r.department, r.employees]),
        },
        countSection("By category", "Category", data.byCategory),
        countSection("By status", "Status", data.byStatus),
        countSection("Crew by role", "Role on flight", data.crew.byRoleOnFlight),
        {
          name: "Top assigned crew",
          columns: ["Employee ID", "Name", "Department", "Assignments"],
          rows: (data.crew.topAssigned as { employeeId: string; name: string; department: string | null; assignments: number }[]).map(
            (r) => [r.employeeId, r.name, r.department, r.assignments],
          ),
        },
      ];
    }
    case "refunds": {
      const summary: [string, CellValue][] = [
        ["Refunds (all time in scope)", data.totals.refunds],
        ["Created in period", data.totals.createdInPeriod],
        ["Processed in period", moneyMapText(data.totals.processedInPeriod)],
      ];
      for (const [currency, r] of Object.entries(data.totals.refundRate as Record<string, number | null>)) {
        summary.push([`Refund rate (${currency})`, pct(r)]);
      }
      const currencies = currencyColumns(Object.values(data.amountsByStatus as Record<string, Record<string, string>>));
      return [
        summarySection(summary),
        {
          name: "By status",
          columns: ["Status", "Count", ...currencies.map((c) => `Amount (${c})`)],
          rows: Object.entries(data.byStatus as Record<string, number>).map(([status, count]) => [
            status, count,
            ...currencies.map((c) => num((data.amountsByStatus as Record<string, Record<string, string>>)[status]?.[c])),
          ]),
        },
        {
          name: "Series",
          columns: ["Date", "Refunds created", "Amounts"],
          rows: (data.series as { date: string; refunds: number; amounts: Record<string, string> }[]).map(
            (r) => [r.date, r.refunds, moneyMapText(r.amounts)],
          ),
        },
      ];
    }
    case "transactions": {
      const summary: [string, CellValue][] = [["Transactions in period", data.count]];
      for (const [currency, t] of Object.entries(data.totals as Record<string, { inflow: string; outflow: string; net: string }>)) {
        summary.push([`${currency} inflow (PAID payments)`, num(t.inflow)], [`${currency} outflow (processed refunds + expenses)`, num(t.outflow)], [`${currency} net`, num(t.net)]);
      }
      return [
        summarySection(summary),
        {
          name: "Transactions",
          columns: ["Date", "Type", "Status", "Direction", "Currency", "Amount", "Signed amount", "Description"],
          rows: (data.rows as {
            date: string; type: string; status: string; direction: string; currency: string;
            amount: string; signedAmount: string; description: string;
          }[]).map((r) => [r.date.slice(0, 10), r.type, r.status, r.direction, r.currency, num(r.amount), num(r.signedAmount), r.description]),
        },
      ];
    }
  }
}

export function reportTitle(name: ReportName): string {
  const titles: Record<ReportName, string> = {
    revenue: "Revenue report",
    bookings: "Bookings report",
    passengers: "Passengers report",
    flights: "Flights report",
    routes: "Routes report",
    "aircraft-utilization": "Aircraft utilization report",
    employees: "Employees report",
    refunds: "Refunds report",
    transactions: "Transactions report",
  };
  return titles[name];
}

function formatCell(value: CellValue): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  return value;
}

// Render a report as a simple, legible PDF: a title block, then one
// table per section with proportional column widths. Generated from
// the same tables as the XLSX export.
export function renderReportPdf(name: ReportName, data: AnyReport): Promise<Buffer> {
  const tables = reportTables(name, data);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const period = data.period as { from: string | null; to: string | null };
    doc.font("Helvetica-Bold").fontSize(16).text(`Skyline Air — ${reportTitle(name)}`);
    doc.font("Helvetica").fontSize(9).fillColor("#555555");
    doc.text(`Generated ${new Date().toISOString()} · Period: ${period.from ?? "all time"} → ${period.to ?? "now"}`);
    doc.text("All figures computed from live records at generation time.");
    doc.fillColor("#000000");
    doc.moveDown(0.5);

    const pageWidth = doc.page.width - 80; // margins 40 + 40
    const bottomLimit = doc.page.height - 50;

    for (const table of tables) {
      doc.font("Helvetica-Bold").fontSize(12).text(table.name);
      doc.moveDown(0.2);
      if (table.rows.length === 0) {
        doc.font("Helvetica").fontSize(9).fillColor("#555555").text("No rows in scope.");
        doc.fillColor("#000000").moveDown(0.6);
        continue;
      }
      // Column widths proportional to the widest cell, capped so a
      // long description column cannot starve the others.
      const widths = table.columns.map((col, i) => {
        let max = col.length;
        for (const row of table.rows) max = Math.max(max, formatCell(row[i]).length);
        return Math.min(Math.max(max, 4), 42);
      });
      const total = widths.reduce((a, b) => a + b, 0);
      const colWidths = widths.map((w) => Math.max(28, (w / total) * pageWidth));

      const drawRow = (cells: CellValue[], bold: boolean) => {
        const rowHeight = 13;
        if (doc.y + rowHeight > bottomLimit) doc.addPage();
        let x = 40;
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8);
        cells.forEach((cell, i) => {
          doc.text(formatCell(cell), x, doc.y, { width: colWidths[i], ellipsis: true, lineBreak: false });
          x += colWidths[i];
        });
        doc.y += rowHeight;
      };
      drawRow(table.columns, true);
      for (const row of table.rows) drawRow(row, false);
      doc.moveDown(0.6);
    }
    doc.end();
  });
}

export function renderReportXlsx(name: ReportName, data: AnyReport): Buffer {
  return buildXlsx(reportTables(name, data));
}
