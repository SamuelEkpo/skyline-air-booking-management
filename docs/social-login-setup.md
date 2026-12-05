# Social login setup (passenger OAuth)

Skyline Air offers "Continue with Google / Facebook / Microsoft" on the
passenger sign-in page. GitHub is **not** offered (Samuel's decision,
2026-12-05). The flow is the standard OAuth 2.0 authorization-code
grant, implemented in `backend/src/oauth.ts` with routes in
`backend/src/app.ts`:

| Route | Purpose |
| --- | --- |
| `GET /api/auth/providers` | Lists the providers that are actually configured (empty list when none are). The frontend renders one button per entry — a provider that is not configured never appears. |
| `GET /api/auth/oauth/:provider/start` | Redirects the browser to the provider, carrying a signed, 10-minute `state` and (Google/Microsoft) a PKCE S256 challenge. |
| `GET /api/auth/oauth/:provider/callback` | Verifies `state`, exchanges the code, loads the profile, finds-or-creates the passenger account by email, and redirects to the frontend with the session JWT in the URL fragment (`/account#token=…`). Every failure redirects with one generic `#auth_error=oauth_failed` — no provider or account details leak. |

Behaviour worth knowing:

- **Accounts are keyed by email.** A social sign-in whose provider
  email matches an existing account signs into that account (a
  password set earlier keeps working; a guest booking record is
  claimed with its bookings attached). Social accounts are created
  with no password, so password login for them fails as usual.
- **Passenger accounts only.** If the email belongs to a staff account
  (any non-`PASSENGER` role), social sign-in is refused; staff keep
  the password and admin-key paths.
- **Verified email.** Google's `email_verified` must be `true`.
  Facebook and Microsoft report no verification flag on the profile
  endpoints used here, so a present email is accepted for them.
- Sessions are the same JWT bearer tokens the password login issues
  (`issueToken`), stored by the frontend exactly like a password
  login.

## Redirect URIs (register these exactly)

Production backend: `https://skyline-air-backend.onrender.com`

- **Google:** `https://skyline-air-backend.onrender.com/api/auth/oauth/google/callback`
- **Facebook:** `https://skyline-air-backend.onrender.com/api/auth/oauth/facebook/callback`
- **Microsoft:** `https://skyline-air-backend.onrender.com/api/auth/oauth/microsoft/callback`

For local development the same paths apply on `http://localhost:4000`
(register both if you test locally).

## Environment variables

Set these on the **backend** service (Render dashboard → `skyline-air-backend`
→ Environment). Each provider is independent — set both values to
switch it on, leave them unset to keep it hidden.

| Variable | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | From the Google Cloud console (below) |
| `FACEBOOK_CLIENT_ID` / `FACEBOOK_CLIENT_SECRET` | The Facebook app's App ID / App Secret |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | The Azure app registration's Application (client) ID / client secret value |
| `FRONTEND_URL` | The deployed frontend origin, e.g. `https://skyline-air-frontend.onrender.com`. The callback redirects the browser to `$FRONTEND_URL/account#token=…`. If unset, the first `CORS_ORIGIN` entry is used, then `http://localhost:3000`. |

Changing env vars on Render redeploys the service automatically; no
code change is needed to enable or disable a provider.

## Console steps

### Google (Google Cloud Console)

1. <https://console.cloud.google.com/> → create or select a project.
2. **APIs & Services → OAuth consent screen**: External, app name
   "Skyline Air", support email; add the `openid`, `email`, `profile`
   scopes.
3. **APIs & Services → Credentials → Create credentials → OAuth client
   ID** → type **Web application**.
4. Add the Google redirect URI above under **Authorized redirect
   URIs**.
5. Copy the **Client ID** and **Client secret** into
   `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.

### Facebook (Meta for Developers)

1. <https://developers.facebook.com/> → **My Apps → Create App** →
   type **Consumer** (or "Authenticate and request data from users").
2. Add the **Facebook Login** product → **Settings**: paste the
   Facebook redirect URI above into **Valid OAuth Redirect URIs**.
3. **Settings → Basic**: copy **App ID** and **App Secret** into
   `FACEBOOK_CLIENT_ID` / `FACEBOOK_CLIENT_SECRET`.
4. The app requests the `email` and `public_profile` permissions; put
   the app **Live** when ready for real passengers (in Development
   mode only app testers can sign in). Note: a Facebook account whose
   profile has no email address cannot sign in — the flow needs an
   email to key the account.

### Microsoft (Azure Portal / Microsoft Entra ID)

1. <https://portal.azure.com/> → **Microsoft Entra ID → App
   registrations → New registration**. Name "Skyline Air". Supported
   account types: **Accounts in any organizational directory and
   personal Microsoft accounts** (needed for consumer passengers).
2. **Redirect URI**: platform **Web**, value = the Microsoft redirect
   URI above.
3. **Certificates & secrets → New client secret** — copy the secret
   **Value** (shown once) into `MICROSOFT_CLIENT_SECRET`.
4. Copy the **Application (client) ID** from the app Overview into
   `MICROSOFT_CLIENT_ID`.

## Verifying

After setting a provider's variables and letting the service redeploy:

```bash
curl https://skyline-air-backend.onrender.com/api/auth/providers
# → {"providers":[{"id":"google","label":"Google"}, …]}
```

Only configured providers are listed. The sign-in page at
`/account` on the frontend shows one "Continue with …" button per
listed provider, and clicking it runs the real flow end to end.
