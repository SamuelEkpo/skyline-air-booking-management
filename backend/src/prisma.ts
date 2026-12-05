import { PrismaClient } from "@prisma/client";

export const prisma = new PrismaClient();

// Interactive-transaction bounds, shared by every $transaction call.
//
// Prisma's defaults (maxWait 2s, timeout 5s) are too tight for the
// production database (PostgreSQL on Neon, reached through its pooler
// from Render): on 2026-12-05 a booking transaction expired at
// 5000 ms (Prisma error P2028, "Transaction already closed") because
// its sequential round trips over that pooled connection took longer.
// These bounds give a transaction room to finish over a high-latency
// pooled connection while still failing in bounded time.
//
// A generous timeout is only half of the fix: callers must also HANDLE
// a failed transaction and turn it into an error response. An uncaught
// rejection in an Express 4 async handler crashes the whole process —
// that, not the timeout alone, is what took the service down.
export const TX_OPTIONS: { maxWait: number; timeout: number } = {
  maxWait: 10_000,
  timeout: 30_000,
};
