// Imported FIRST by tests/oauth.test.ts (ES module evaluation order):
// the OAuth suite makes many start/callback calls, so it raises the
// auth rate limit before src/app.ts reads it at import time (intEnv
// in src/app.ts). No other suite is affected — vitest gives each test
// file a fresh module registry.
process.env.AUTH_LOGIN_RATE_LIMIT_MAX = "500";
