# HomeHunt by McOwino — Neon PostgreSQL edition

## December 2026 routing fix

This build adds explicit `api/listings.js` and `api/health.js` functions. The public property feed no longer depends on Vercel catch-all query parsing. The shared handler also derives nested route names from the request URL when the catch-all parameter is absent.

After deployment, test `https://YOUR-DOMAIN/api/health` first. Expected response: `{"status":"ok","backend":"neon-postgresql"}`. Then test `https://YOUR-DOMAIN/api/listings`. Expected response: `{"listings":[]}` when no approved properties exist, or a `listings` array when properties have been approved. If health returns a database configuration/connection error, check Vercel environment variables and the Neon connection string; if it returns a Vercel 404, check that the project root contains the `api` folder and that the latest deployment completed.


A Kenya-focused property marketplace for rentals and property sales. Frontend and API run on Vercel; PostgreSQL is hosted by Neon; Resend sends verification and password-reset emails. Google Sheets and Apps Script are no longer used by the live API in this edition.

## Included

- Responsive HomeHunt marketplace UI, rental/sale browsing, location/type/price filters and property detail modal.
- Seeker and agent registration; agents can submit properties for administrator moderation.
- Neon PostgreSQL persistence through the server-side `pg` driver.
- Scrypt password hashing (random salt), mandatory email verification, single-use hashed verification and password-reset tokens with expiry.
- Resend transactional email integration.
- Four-hour HS256 JWT sessions; password reset increments `token_version`, invalidating earlier sessions.
- Database-backed account rate limits, SQL parameterization, audit logs, security headers and a health endpoint.
- Public listings only show records with `status='approved'`; new listings start as `pending`.
- Core database tables for saved properties, subscriptions, payments and payment webhook event tracking.
- Optional CSV import utility for legacy Google Sheets data.

## Important scope and launch limitations

This is a deployable MVP foundation, not a formally audited or fully production-certified marketplace. Subscription checkout, recurring renewals, featured-listing purchases, IntaSend payment endpoints/webhooks, saved-property API/UI, admin dashboard, agent verification workflow, image upload/storage and scanning, MFA, bot protection/WAF and independent property ownership verification are not implemented. The corresponding database tables are provisioned but are not activated as customer-facing paid features. Do not collect payments or promise automatic renewals until the payment workflow is implemented, webhook signatures and idempotency are verified against IntaSend's current API, and end-to-end tests are complete.

Use a verified Resend sending domain. Keep database and provider credentials only in Vercel environment variables. Arrange backups, monitoring, privacy notices and an independent security review before a broad commercial launch. Follow Kenya's Data Protection Act and ODPC requirements. Admin approval in this application is a publication moderation step, not legal verification of property ownership.

## 1. Create the Neon schema

1. Sign in at https://console.neon.tech/ and open the `HomeHunt` project.
2. Open **SQL Editor** and select the `homehunt` database.
3. Open `database/schema.sql` from this package, copy its full contents and run it in Neon.
4. Confirm that these tables exist: `users`, `listings`, `listing_images`, `enquiries`, `saved_properties`, `subscription_plans`, `subscriptions`, `payments`, `payment_events`, `audit_logs`, and `rate_limits`.

The schema is designed to be re-runnable. If you already ran the earlier starter SQL, this script also upgrades the old epoch-millisecond verification/reset expiry columns to PostgreSQL timestamps and adds `token_version`.

## 2. Configure Vercel

Import or upload the **HomeHunt-by-McOwino** project folder to your existing Vercel project. Framework Preset: **Other**; Build Command: leave blank; Output Directory: `.` or project root. Vercel will install dependencies from `package.json`.

Set these Environment Variables for Production (and Preview/Development if needed):

| Variable | Value |
|---|---|
| `DATABASE_URL` | Neon pooled connection string (keep private; use the pooled string shown by Neon) |
| `JWT_SECRET` | New random secret, at least 32 characters |
| `RESEND_API_KEY` | Resend API key |
| `RESEND_FROM` | Sender on a domain verified in Resend, e.g. `HomeHunt <no-reply@yourdomain.co.ke>` |
| `APP_URL` | Your public HTTPS origin, no trailing slash, e.g. `https://your-homehunt-domain.vercel.app` |

Remove the old `APPS_SCRIPT_URL` and `APPS_SCRIPT_API_KEY` variables after you have confirmed this version is deployed and the new API is working. They are not read by this release. Never add `DATABASE_URL`, `JWT_SECRET` or `RESEND_API_KEY` to frontend files or variables prefixed with `NEXT_PUBLIC_`/`VITE_`.

Generate a JWT secret locally, for example `openssl rand -hex 32`. Do not reuse the Neon database password as the JWT secret.

## 3. Deploy

1. Commit/push the updated project or upload the folder to Vercel.
2. Confirm the environment variables are saved for the deployment environment.
3. Deploy/redeploy the project.
4. Visit `https://YOUR-DOMAIN/api/health`. Expected response: `{"status":"ok","backend":"neon-postgresql"}`.
5. If health fails, inspect Vercel → Project → Deployments → latest deployment → Functions/Runtime Logs. Check `DATABASE_URL` is assigned to the same environment you deployed and that the connection string is the Neon pooled URL.

## 4. Configure Resend

1. Add a domain you control to Resend.
2. Publish the exact DNS verification records Resend provides and wait until the domain is verified.
3. Create an API key and configure `RESEND_API_KEY`.
4. Set `RESEND_FROM` to a sender permitted by that verified domain.
5. Set `APP_URL` to the exact public HTTPS HomeHunt origin. Redeploy after changing environment variables.

## 5. First tests

1. Open `/api/health`; confirm Neon connectivity.
2. Register a test seeker using a valid email and a password of at least 12 characters with uppercase, lowercase and a number.
3. Open the Resend verification email and complete verification.
4. Sign in and refresh the page; the session should restore.
5. Use forgot-password and complete a reset. The old password should fail, and earlier sessions should be invalidated.
6. Register an agent, verify it, sign in and submit a listing. It should remain pending and not appear in public listings.
7. In Neon SQL Editor, review the listing and approve it with a controlled admin action, for example:

```sql
UPDATE listings SET status='approved' WHERE id='PASTE_LISTING_ID';
```

8. Reload the marketplace and verify the listing is public. Sign in as a seeker and submit an enquiry.

## 6. Create the first administrator

Public registration deliberately does not allow users to self-select `admin`. After registering and verifying the account you intend to administer, identify its email in Neon and promote it manually:

```sql
UPDATE users SET role='admin' WHERE email='YOUR-ADMIN-EMAIL';
```

The current package has no admin dashboard. Use the Neon SQL Editor carefully and restrict Neon project access to trusted administrators only. The existing frontend allows `agent` accounts to submit listings; approval is a separate manual database action.

## 7. Optional Google Sheets migration

Do not delete the old spreadsheet until the migration is checked. Export the existing `Users`, `Listings`, `Enquiries`, and `AuditLog` tabs individually as CSV. Place them in `migration/csv/` with exact filenames `Users.csv`, `Listings.csv`, `Enquiries.csv`, and `AuditLog.csv` (the import utility skips files that are absent). Do not commit these CSVs to GitHub or upload them to a public location.

Run the importer from your local terminal after installing dependencies and setting `DATABASE_URL` in your local shell:

```bash
npm install
# macOS/Linux example; do not paste your real URL into source files:
export DATABASE_URL='YOUR_PRIVATE_NEON_CONNECTION_STRING'
npm run import:sheets
```

On Windows PowerShell, use `$env:DATABASE_URL='YOUR_PRIVATE_NEON_CONNECTION_STRING'` before `npm run import:sheets`.

The importer preserves the existing scrypt password hashes created by the previous HomeHunt package. It uses `ON CONFLICT DO NOTHING`, so review counts before re-running and do not assume a second run updates existing records. Import Users before Listings and Enquiries (the utility performs this order). Check row counts and sample records in Neon. Keep CSV exports private and delete them securely after verifying the migration. If you have data from a different earlier build with a different password-hashing format, do not import those hashes as-is; a password reset/migration plan is required.

## 8. API routes in this package

- `GET /api/health`
- `GET /api/listings`
- `POST /api/auth/register`
- `POST /api/auth/verify`
- `POST /api/auth/resend-verification`
- `POST /api/auth/forgot-password`
- `POST /api/auth/reset-password`
- `POST /api/auth/login`
- `GET /api/auth/me` (Bearer session token)
- `POST /api/listings` (agent/admin session)
- `POST /api/enquiries` (authenticated session)

All database calls run server-side. SQL queries use parameters; secrets are never returned to the browser. Account throttling is stored in PostgreSQL, but it is not a substitute for edge/IP-based rate limiting, bot protection or a WAF.

## Folder structure

```text
HomeHunt-by-McOwino/
├── api/[...path].js
├── assets/favicon.svg
├── database/schema.sql
├── migration/import-sheets.js
├── migration/csv/README.txt
├── index.html
├── styles.css
├── app.js
├── verify-email.html
├── verify.js
├── reset-password.html
├── reset.js
├── package.json
├── vercel.json
└── README.md
```
