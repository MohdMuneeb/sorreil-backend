# Connecting the Next.js frontend

Set one public environment variable in the frontend and restart the dev server or rebuild the deployment.

```dotenv
NEXT_PUBLIC_API_URL=http://localhost:5000/api
```

Production uses the same variable with the HTTPS API URL, including `/api`. Set backend `CORS_ORIGINS` to the frontend origin, such as `https://portal.example.com`. The origin has no trailing slash or path.

## Request adapter

Put a shared helper in the frontend API layer. Pass the bearer token from the active role’s in-memory auth state and send request data as JSON. Handle 401 by clearing that role’s credentials and asking the user to sign in. Use 403 for permission or account messages and surface validation messages or issues. Use client-side fetching alongside existing loading and error UI.

```ts
const apiUrl = process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, "");

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<T> {
  if (!apiUrl) throw new Error("Set NEXT_PUBLIC_API_URL.");
  const { token, body, method } = options;
  const response = await fetch(apiUrl + path, {
    method: method ?? "GET",
    cache: "no-store",
    headers: {
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...(token && { Authorization: "Bearer " + token }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.message || "Request failed."), {
      status: response.status, issues: error.issues,
    });
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
```

Existing mock methods that return synchronously become asynchronous. Update React hooks or query functions to await them and invalidate impacted queries after mutations. The backend persists business data. Remove the mock fixtures, localStorage writes, and synthetic notification or status updates from these adapters. For direct browser use, keep tokens in memory and expect a fresh sign-in after a page reload. A Next.js server-side session adapter with an HttpOnly cookie is an option when persistence across reloads is needed.

## Replace each reference API module

Paths are relative to the configured API URL. `:id` refers to the record indicated by its path. Encode all dynamic path and query values. Full request and response fields appear in the API reference. [API documentation](API_DOCUMENTATION.md)

| Mock module | Real calls and frontend changes |
| --- | --- |
| `auth.api.ts` | `registerCustomer` → POST `/auth/register`, with an explicitly collected password. `loginCustomer` and `loginAdmin` → POST `/auth/login` with role `customer` or `admin`. Store the returned token and use GET `/auth/session` for session validation. `getCurrentCustomer` → GET `/customer/me`. `logout` → POST `/auth/logout` and clear auth state. `listRegisteredCustomers` → GET `/admin/customers/registered` in staff views. `verifyEmail request flow applies to provider and admin-issued demo links. |
| `customers.api.ts` | `listCustomers` → GET `/admin/customers`. Staff details and approval use GET `/admin/customers/:id` and PATCH `/admin/customers/:id/status`. |
| `customerProfile.api.ts` | GET and PATCH `/customer/profile` for read and update. `getProfileChangeHistory` → GET `/customer/profile/history`. |
| `adminProfile.api.ts` | GET and PATCH `/admin/profile`. Any existing listeners for profile updates can invalidate related cached queries. |
| `preAlerts.api.ts` | GET and POST `/customer/pre-alerts`. Convert the invoice `File` as shown below. PUT `/customer/pre-alerts/:id` resubmits a declaration that needs correction. |
| `adminPreAlerts.api.ts` | GET `/admin/pre-alerts`. `reviewAdminPreAlert` → PATCH `/admin/pre-alerts/:id/review` with `{ status, note, review }`. The updated admin list is returned. |
| `upcomingParcels.api.ts` | `listUpcomingParcels` → GET `/admin/pre-alerts/upcoming`. Keep `floridaDay`, `acceptedDay`, `waitingDays` and `arrivalStatus` as frontend display helpers. |
| `deliveryCodes.api.ts` | GET `/customer/delivery-codes/eligible`. Read a code via GET `/customer/pre-alerts/:id/delivery-code` or the matching `/admin` path. Save with PUT on the customer path and `{ code }`. Staff can DELETE on the admin path. Receiving clears the code atomically. |
| `receiving.api.ts` | `listReceipts` → GET `/admin/receipts`. `receiveParcel` → POST `/admin/pre-alerts/:id/receive`. `estimate` → POST `/admin/receipts/estimate` with measurements and method. |
| `adminPackages.api.ts` | `listAdminPackages` → GET `/admin/packages`. `getPackageStatus` → read `status` on GET `/admin/packages/:id`. `markReadyToDispatch` → POST `/admin/packages/:id/ready`. Replace direct status writes with PATCH `/admin/packages/:id/status` or the appropriate manifest action. |
| `packages.api.ts` | `listCustomerPackages` → GET `/customer/packages?preview=active`, preserving the `items` and `summary` object. `getCustomerPackage` → GET `/customer/packages/:id`; map 404 to null if the current UI expects null. |
| `tracking.api.ts` | `getMailboxId` → read the ID from GET `/customer/mailbox` or the session. `trackShipments` → GET `/customer/tracking?q=...`. `getShipmentDetails` → GET `/customer/tracking/:tracking`. |
| `shippingCalculator.api.ts` | POST `/shipping/quote` for both calculator functions. The quote uses USD and excludes duties. |
| `shippingEstimate.api.ts` | `getShippingEstimate` → GET `/customer/packages/:id/estimate`; map 404 to null if needed. |
| `manifests.api.ts` | GET and POST `/admin/manifests`. Dispatch with POST `/admin/manifests/:id/dispatch` and confirm arrival with POST `/admin/manifests/:id/arrive`. |
| `manifestExport.api.ts` | `getManifestRows` → GET `/admin/manifests/:id/export`. Keep the existing spreadsheet writer and pass it the returned rows and existing column order for `downloadManifest`. |
| `invoices.api.ts` | Admin list and creation use GET and POST `/admin/invoices`. Read invoices at GET `/admin/invoices/:id` or GET `/customer/invoices/:id` according to the role. Customer list is GET `/customer/invoices` and a package’s posted invoice is GET `/customer/packages/:id/invoice`. List candidates and eligible parcels at GET `/admin/billing/candidates` and GET `/admin/billing/eligible`. Replace `markDemoBillingEligible` with POST `/admin/packages/:id/billing-approval`. Transition via POST `/admin/invoices/:id/submit`, `/post` or `/cancel`. Read summaries at GET `/admin/invoices/:id/payment-summary` or the matching customer path. Keep charge labels and preview arithmetic for display. |
| `payments.api.ts` | GET `/customer/payments` or `/admin/payments`. Read package summaries at GET `/customer/packages/:id/payment-summary` or the matching admin path. Set preference using PUT `/customer/packages/:id/payment-preference`. Payment displays remain demo-only. The frontend sends no checkout or staff payment mutations. |
| `paymentPolicy.api.ts` | GET `/customer/payment-policy` or `/admin/payment-policy`. Admin updates use PATCH `/admin/payment-policy`. |
| `notifications.api.ts` | GET `/customer/notifications` and GET `/customer/notifications/unread-count`. Use PATCH `/customer/notifications/:id/read` and PATCH `/customer/notifications/read-all`. Remove the client-side `createNotification` call. Server-side events create notifications. Refresh the list after an action or poll when showing a notification indicator. |
| `adminDashboard.api.ts` | `getAdminDashboard(range)` → GET `/admin/dashboard?range=...`. Render the returned counts, chart values and tables. |

## Verification and invoice attachments

Normal signup sends a six-digit code through SES. Send `{ email, code }` to POST `/auth/verify-email` and keep the code as a string so leading zeroes are preserved. POST `{ email }` to `/auth/resend-verification` to replace an expired or missing code. A signup response with `verificationEmailSent: false` means the account was created and the customer can request a resend after the cooldown. Existing links with a `#token=...` fragment submit `{ token }` to the same verification endpoint. After verification, direct the customer to sign in and show the pending approval state for a business account. For Smart Mailbox, display the recipient, mailbox ID and warehouse address returned by GET `/customer/mailbox`.

For an invoice upload, use `FileReader.readAsDataURL(file)` to read an accepted PDF, PNG or JPEG of up to 3 MiB. Take the base64 after the first comma and send `invoice: { name: file.name, contentType: file.type, dataBase64 }`. To retrieve an invoice, fetch its `invoiceUrl` or document URL with the Authorization header, read the response as a Blob, and revoke its object URL after download. Attachment URLs are relative to the API **origin**, already include `/api`, and can be resolved with `new URL(url, apiUrl)`.

See [the demo runbook](DEMO_RUNBOOK.md) for operator links, password recovery, private uploads and signed handover.
