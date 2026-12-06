# Sorreil client demo

## Local setup

Use a dedicated local PostgreSQL database. The current backend `.env` points at a local PostgreSQL server that rejected the configured account during this task. Provide a valid connection string for a demo database. All four migrations were applied and checked for drift on a separate temporary PostgreSQL 19 cluster.

1. Copy `.env.demo.example` to a private local environment file and set `DATABASE_URL` and `JWT_SECRET`. Generate the JWT secret with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`.
2. Export the variables or merge the local values into the backend `.env`. Run `npm run db:generate` and `npm run db:deploy` against that database.
3. Generate a separate random password for each seeded account with `node -p "require('node:crypto').randomBytes(24).toString('base64url')"`. Enter the values directly into a restricted password manager and inject the applicable variables when seeding. Seed commands preserve an existing account's password.
4. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` and run `npm run seed:admin`. For fixtures, also set `DEMO_SEED_OPERATOR_EMAIL`, the Personal and Business `DEMO_SEED_*_EMAIL` and `DEMO_SEED_*_PASSWORD` values, then run `npm run seed:demo`. Clear credential environment variables afterwards. The seed creates review, received, in-transit and invoiced sample parcels and no payments. Use the signup addresses in the template for fresh interactive registrations.
5. Run `npm start`. Set the frontend's `NEXT_PUBLIC_API_URL=http://localhost:5000/api` and run `pnpm --dir apps/web dev` from the frontend workspace.

Open the portal at `http://localhost:3000`, sign up at `/signup` and sign in as staff at `/admin/login`. API liveness and readiness are `http://localhost:5000/api/health` and `/api/ready`.

## Operator links and release

- Only exact, explicitly allowlisted `.test` customer email addresses registered while `ENABLE_DEMO_VERIFICATION=true` acquire the persisted `demoAccount` flag. A new allowlist entry does not grant operator access to an existing ordinary account.
- In **Admin → Customers → customer → Staff Tools**, generate the verification or reset link and send it privately to the authorized participant. Only an authenticated administrator can mint it. A new link revokes the previous link of that kind for the account. Links expire after 30 minutes and are single-use. Public registration, resend and forgot-password responses carry no tokens. Reset revokes all active sessions for that customer.
- For a Business account, verify the address first, then activate the Business account from customer management. Keep the credentials and links in a private channel accessible to the participant only.
- Follow review, receiving, dispatch and arrival workflow. Billing approval applies after dispatch. Post the invoice, then use Ready for Pickup or Out for Delivery. For handover, scan or enter the Sorreil tracking ID, name the recipient and attach a signed PNG or JPEG.
- `ENABLE_DEMO_RELEASE=true` allows the handover workflow for an isolated demo customer only after a demo invoice is posted. That invoice's recorded balance stays unpaid, and the operation creates no payment or ledger row. The normal invoice payment requirement stays in effect for ordinary accounts.
- The fictional address in the demo template has ZIP `00000` and must never receive shipments. The public rates page uses the configured Air/Sea freight and handling rates. Reissue any previously downloaded mailbox cards from the demo UI so they carry the warning.

## AWS EC2 release preparation

The configured live API is `https://16.178.142.173/api`. AWS deployment, live migrations, backups, and configuration changes require explicit approval. The following is the release procedure for the existing instance using its established PM2 application, NGINX site and certificate.

1. Identify the existing release directory, PM2 application name, NGINX virtual host and runtime environment file. Keep a copy of the active environment and site configuration with permissions restricted to the operator. Record the current release path and health response.
2. Provision the new release in a separate directory. Run `npm ci`, `npm run db:generate`, and `npm run test` against an isolated database. Use the existing PostgreSQL service and separate demo database or schema with its own scoped credentials. Configure the environment from the demo template using the actual frontend HTTPS origin and HTTPS verification/reset URLs. Keep the API URL and existing TLS configuration. The real webhook provider remains optional when the dedicated demo allowlist is configured.
3. Create a timestamped custom-format PostgreSQL backup with `pg_dump --format=custom --file="$BACKUP_FILE"` after configuring the PostgreSQL client environment privately. Validate the backup with `pg_restore --list "$BACKUP_FILE"`. Keep schema and data backups and test restore into an isolated database before switching traffic. Protect all uploads in backups because the database stores private file contents.
4. Run `npm run db:deploy` using the deployment database role after approval. Recheck migration status. This version adds `demoAccount`, `storageLocation`, `handover`, and new password reset, staff note, activity and private file tables. It also allows notifications without a parcel. Existing customer and payment rows are preserved. Never reset the live database. The API process needs database CRUD privileges. It does not need permission to alter the schema.
5. In the existing NGINX site serving the API, set `client_max_body_size 17m;`, or use a location-specific limit of `17m` for registration and `5m` for the rest of the API. Keep the HTTPS site, certificate renewal, forwarding headers and allowlisted frontend origins. Run `sudo nginx -t` before reloading. File bytes are stored in private PostgreSQL columns and served by authenticated endpoints, so there is no executable or public uploads directory.
6. Start the staged release with the existing PM2 configuration targeting `scripts/start-production.js`. Reload the existing process with `--update-env` after updating its release path and environment, and preserve its restart policy. Verify `/api/health` and `/api/ready` over HTTPS, CORS for the frontend origin, a fresh demo registration and a signed handover.
7. For rollback, switch PM2 back to the previously recorded release and restore its environment and NGINX configuration if changed. The migration is additive for the existing application records. Keep the new schema until it is safe to restore separately, since restoring the backup in place could discard writes made after the snapshot.

## File and deployment boundaries

The API stores validated PDF, PNG and JPEG uploads as private PostgreSQL bytes with generated IDs, original safe display names, file size and ownership. Registration allows four files, each up to 3 MiB. Inspection photos and signed handovers are limited to PNG/JPEG. Existing pre-alert Base64 uploads remain supported. Download uses an authenticated API response. Registration document requirements remain optional unless the organization establishes a rule for a specific account or document type.

For normal customer verification through Amazon SES, see the [SES configuration and release instructions](DEPLOYMENT.md#set-up-amazon-ses-for-customer-verification). Password recovery can continue using the existing email webhook.
