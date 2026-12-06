# Deploying the Sorreil API to AWS EC2

## Local development and verification

Use Node.js 22 or newer with PostgreSQL and an existing or empty development database. On Windows PowerShell, use `npm.cmd` if script execution is disabled.

1. Merge the needed values from `.env.example` into your local `.env`. Generate a random JWT secret with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Use the [demo environment template](.env.demo.example) and [operator runbook](DEMO_RUNBOOK.md) for an explicitly allowlisted demo.
2. Run `npm ci`, `npm run db:generate`, and `npm run db:deploy`. The migration command adds tables and columns to the configured database and can be repeated.
3. Inject a unique `ADMIN_EMAIL` and a strong random `ADMIN_PASSWORD` for `npm run seed:admin`. Optional `ADMIN_FIRST_NAME` and `ADMIN_LAST_NAME` set its display name. Clear the seed variables when finished. The seed preserves existing admins and refuses customer email addresses.
4. Start with `npm start` and call `http://127.0.0.1:5000/api/health` and `/api/ready`. Run `npm test` with `TEST_DATABASE_URL` or the local `DATABASE_URL`. The database role needs permission to create schemas. Tests run migrations in a random temporary schema and remove that schema on exit.

## EC2 and PostgreSQL

Place the EC2 instance and private PostgreSQL instance in a VPC. Allow PostgreSQL port 5432 from the API instance security group only. Terminate HTTPS at a reverse proxy on EC2 and bind the API port to loopback. Expose HTTPS and, if required for certificate issuance or redirection, HTTP. Use Systems Manager Session Manager or a scoped administrative connection. Keep the database password and other secrets in a managed secret store and provision a readable environment file for the deployment operator with permissions restricted to the service account or root. Configure database TLS and take a backup before applying changes to a live database. For a load-balanced deployment, configure target security groups and a readiness check at `/api/ready`. [AWS security group guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/aws-startup-security-baseline/wkld-11.html) · [AWS health checks](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html)

Set the runtime configuration from `.env.example`, including `JWT_SECRET`, `DATABASE_URL`, the exact HTTPS frontend origins in `CORS_ORIGINS`, public HTTPS `VERIFICATION_PAGE_URL`, HTTPS `EMAIL_WEBHOOK_URL`, `EMAIL_WEBHOOK_SECRET`, the warehouse address, and the four approved USD freight and handling settings. Payment amounts are tracked in minor units. Keep development and production databases separate.

### Verification email integration

Configure an HTTPS endpoint under your control or a provider adapter. The backend POSTs `{ "to": "...", "template": "verify-email", "verificationUrl": "...", "expiresAt": "..." }` with `Authorization: Bearer <EMAIL_WEBHOOK_SECRET>`. The endpoint must authenticate that request and use your verified sender to deliver the customer's link. Return a 2xx response when the mail request is accepted. Delivery attempts time out after five seconds and failures are logged without email addresses or tokens. Resends issue a fresh token after a one-minute cooldown. Test delivery end to end with your domain before launching.

### Build and deploy with Docker

Run on an EC2 deployment host with Docker and the application source. Use a versioned tag in real deployments.

```bash
docker build --target migration -t sorreil-migrate:release .
docker build --target runtime -t sorreil-api:release .
docker run --rm --env-file /etc/sorreil/migration.env sorreil-migrate:release
docker run -d --name sorreil-api --restart unless-stopped \
  --network host --env-file /etc/sorreil/runtime.env \
  -e HOST=127.0.0.1 -e PORT=5000 sorreil-api:release
```

The migration environment can use a schema-owner credential. The runtime role requires PostgreSQL connect, schema usage and application table CRUD privileges. Apply migrations before switching the running container to the new image. For a first admin, run the runtime image once with an operator-managed seed environment that includes `DATABASE_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`.

```bash
docker run --rm --env-file /etc/sorreil/seed.env sorreil-api:release npm run seed:admin
```

Remove the temporary seed file from the host after provisioning. Keep prior image tags and a database backup for recovery. If deploying with Node directly, run `npm ci` and `npm run db:generate`, apply the migration with `npm run db:deploy`, then run `npm run start:production` under a service supervisor such as systemd with a non-root account, the release directory as its working directory, and `Restart=on-failure`. The Node process reads its environment at startup.

### HTTPS proxy and post-deploy checks

Configure the HTTPS virtual host for your API domain to forward `/api/` to `http://127.0.0.1:5000` while preserving the request path. Set your proxy body size limit to 17 MiB for registration uploads and 5 MiB for other JSON uploads. The Docker command uses Linux host networking so that the API can bind to the same loopback interface as NGINX. With this same-host proxy and direct traffic from clients, set `TRUST_LOOPBACK_PROXY=true` and overwrite the forwarded client address using `proxy_set_header X-Forwarded-For $remote_addr;`. This gives the authentication throttle the actual client address. The in-process limit is per server instance.

Check `curl -fsS https://api.example.com/api/health` and `curl -fsS https://api.example.com/api/ready`, then sign in as the seeded admin, verify a test account by real email, and confirm the public portal's origin passes CORS. This release exposes no online or offline payment processing. The [demo runbook](DEMO_RUNBOOK.md) covers the controlled demo release policy and the existing PM2/Nginx EC2 release procedure.

### Dependency audit

`npm audit` and `npm audit --omit=dev` both report two high-severity advisories, represented by four affected package entries through Prisma 6.19.3. Prisma Client declares the Prisma CLI as an optional peer, which is why the second audit still includes it. `npm audit --omit=dev --omit=optional` reported zero vulnerabilities for the runtime dependency selection. The runtime Docker stage prunes development and optional dependencies and checks that the Prisma CLI is absent while the generated client still loads. The Prisma CLI stays in the migration image. npm reports Prisma 7.10.1 as a major-version fix. [deepmerge-ts advisory](https://github.com/advisories/GHSA-ggr8-5vv4-36mx) · [Effect advisory](https://github.com/advisories/GHSA-7589-6fvf-x4pw)
