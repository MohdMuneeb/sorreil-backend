# Deploying the Sorreil API to AWS EC2

## Local development and verification

Use Node.js 22 or newer with PostgreSQL and an existing or empty development database. On Windows PowerShell, use `npm.cmd` if script execution is disabled.

1. Merge the needed values from `.env.example` into your local `.env`. Generate a random JWT secret with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Use the [demo environment template](.env.demo.example) and [operator runbook](DEMO_RUNBOOK.md) for an explicitly allowlisted demo.
2. Run `npm ci`, `npm run db:generate`, and `npm run db:deploy`. The migration command adds tables and columns to the configured database and can be repeated.
3. Inject a unique `ADMIN_EMAIL` and a strong random `ADMIN_PASSWORD` for `npm run seed:admin`. Optional `ADMIN_FIRST_NAME` and `ADMIN_LAST_NAME` set its display name. Clear the seed variables when finished. The seed preserves existing admins and refuses customer email addresses.
4. Start with `npm start` and call `http://127.0.0.1:5000/api/health` and `/api/ready`. Run `npm test` with `TEST_DATABASE_URL` or the local `DATABASE_URL`. The database role needs permission to create schemas. Tests run migrations in a random temporary schema and remove that schema on exit.

## EC2 and PostgreSQL

Place the EC2 instance and private PostgreSQL instance in a VPC. Allow PostgreSQL port 5432 from the API instance security group only. Terminate HTTPS at a reverse proxy on EC2 and bind the API port to loopback. Expose HTTPS and, if required for certificate issuance or redirection, HTTP. Use Systems Manager Session Manager or a scoped administrative connection. Keep the database password and other secrets in a managed secret store and provision a readable environment file for the deployment operator with permissions restricted to the service account or root. Configure database TLS and take a backup before applying changes to a live database. For a load-balanced deployment, configure target security groups and a readiness check at `/api/ready`. [AWS security group guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/aws-startup-security-baseline/wkld-11.html) · [AWS health checks](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html)

Set the runtime configuration from `.env.example`, including `JWT_SECRET`, `DATABASE_URL`, the exact HTTPS frontend origins in `CORS_ORIGINS`, the warehouse address, and the four approved USD freight and handling settings. Keep development and production databases separate. Existing password reset delivery uses `EMAIL_WEBHOOK_URL`, `EMAIL_WEBHOOK_SECRET`, and `RESET_PASSWORD_PAGE_URL`. `VERIFICATION_PAGE_URL` is used for allowlisted demo links.

### Set up Amazon SES for customer verification

Perform these steps only after release approval.

1. In the Amazon SES console, select the Region you will use for sending. Under **Configuration → Identities → Create identity**, select **Domain**, enter your sending domain, and create the identity with Easy DKIM. Publish the SES-provided DKIM CNAME records at your DNS provider. Wait for the identity to show **Verified** and DKIM to show **Successful**. [AWS SES sending setup](https://docs.aws.amazon.com/ses/latest/dg/getting-started-sending.html)
2. In the same Region, open **Account dashboard → Get set up → Request production access**. Select **Transactional**, supply the real website URL and a monitored contact email, and submit the request. Verify approval before testing with an unverified customer recipient. While in the sandbox, use a verified test recipient or the SES mailbox simulator. [AWS SES sandbox and production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)
3. Attach a policy like the one below to the IAM role in the API EC2 instance profile. Replace the Region, account ID, domain and From address. The AWS SDK resolves the instance role through its default credential chain. For authorized local inbox testing, use temporary AWS credentials or an approved AWS profile. [SES IAM policy examples](https://docs.aws.amazon.com/ses/latest/dg/control-user-access.html) · [AWS SDK credential providers](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html)

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "ses:SendEmail",
    "Resource": "arn:aws:ses:us-east-1:123456789012:identity/example.com",
    "Condition": { "StringEquals": { "ses:FromAddress": "accounts@example.com" } }
  }]
}
```

4. Add these values to the backend runtime environment, using your verified sender and Region. Generate the OTP secret with `node -p "require('node:crypto').randomBytes(32).toString('hex')"` and store the result in the backend secret store. Use the same value across API instances. Replacing it invalidates codes already issued. The frontend only needs the API URL.

```dotenv
AWS_REGION=us-east-1
SES_FROM_EMAIL=accounts@example.com
EMAIL_OTP_SECRET=<64 hex characters>
ENABLE_LOCAL_DEMO_OTP=false
ENABLE_DEMO_VERIFICATION=false
```

5. Use the SES console's **Send test email** on the verified identity to exercise the successful-delivery simulator. After the backend and web releases, sign up with an actual inbox you control, verify with the received code, then sign in. Repeat with a business account and confirm that it still requires staff approval.

### Release order for the existing PM2 API and Vercel web app

Stage both releases before switching traffic. Take a PostgreSQL backup using the [existing PM2 release procedure](DEMO_RUNBOOK.md#aws-ec2-release-preparation). On EC2, point the existing PM2 ecosystem configuration at the staged release and provision its runtime environment. Set `SORREIL_PM2_CONFIG` to that configuration's absolute path, `SORREIL_PM2_APP` to the existing process name, and `SORREIL_MIGRATION_DATABASE_URL` to the migration connection string in your private shell environment.

```bash
npm ci
DATABASE_URL="$SORREIL_MIGRATION_DATABASE_URL" npm run db:generate
DATABASE_URL="$SORREIL_MIGRATION_DATABASE_URL" npm run db:deploy
DATABASE_URL="$SORREIL_MIGRATION_DATABASE_URL" npx prisma migrate status
```

If the runtime database role is separate and lacks automatic grants on new tables, grant it `SELECT, INSERT, UPDATE, DELETE` on `"EmailOtp"` in the application schema before reloading PM2. Run the following with the API's runtime environment.

```bash
pm2 startOrReload "$SORREIL_PM2_CONFIG" --only "$SORREIL_PM2_APP" --update-env
curl -fsS "$SORREIL_API_URL/health"
curl -fsS "$SORREIL_API_URL/ready"
```

Set `SORREIL_API_URL` to the public API base ending in `/api`. In the existing Vercel project set the Root Directory to `apps/web` and the Production variable `NEXT_PUBLIC_API_URL` to that same HTTPS base. From the frontend monorepo root, using an approved release checkout and Vercel CLI 20.1 or newer, run the following and select the existing project. [Vercel monorepo setup](https://vercel.com/docs/monorepos) · [Vercel CLI deployment](https://vercel.com/docs/cli/deploy)

```powershell
Set-Location D:\surreil-logistics-platform
vercel link --repo
vercel deploy --prod
```

The migration adds only `EmailOtp`. Previously issued verification links continue to work until used, expired, or replaced by an OTP resend. Roll back the application using the previous release and its environment if necessary. Keep the additive table in place.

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
