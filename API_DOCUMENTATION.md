# Sorreil Logistics REST API

All paths below are relative to `/api`. JSON responses return the object, list, number or null described in the table. Requests with a body use `Content-Type: application/json`. Authenticated requests use `Authorization: Bearer <token>`. **Public**, **Customer**, **Admin** and **Either** indicate access. Customer ownership comes from the session. An inaccessible ID typically returns 404. Tracking misses return JSON `null`.

Dates are ISO 8601 unless a field is documented as a calendar day. Payment amounts, balances and invoice charges are integers in minor units, such as JMD cents or USD cents. Package charges and shipping estimates are major units. Successful responses are 200 unless noted. Errors return `{ "success": false, "message": "…" }`. Validation errors also have `issues: [{ path, message }]`. Common statuses are 400 for invalid input, 401 for invalid sessions, 403 for insufficient permissions or a disallowed origin, 404 for missing records, 409 for conflicts and invalid transitions, 413 for oversized bodies, 429 for authentication throttling, and 503 when a dependency is unavailable.

## Accounts and profiles

Email codes expire after five minutes and allow five verification attempts. Resending replaces the previous code. The API applies a 60-second cooldown, a limit of five sends per account per hour-long window, and an IP-based authentication throttle. Resend returns 429 when limited and 503 if email delivery fails. Signup returns 201 with `verificationEmailSent: false` if SES delivery fails after the account is created.

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET /health | Public | — | `{ success: true, message }` |
| GET /ready | Public | — | `{ success, database: "ready" or "unavailable" }`, 503 when unavailable |
| POST /auth/register | Public | Registration below | 201 RegisteredCustomer with `verificationEmailSent` for normal customer signups |
| POST /auth/verify-email | Public | `{ email, code }` with a six-digit string, or `{ token }` from an existing verification link | RegisteredCustomer |
| POST /auth/resend-verification | Public | `{ email }` | 202 `{ message }` |
| POST /auth/forgot-password | Public | `{ email }` | 202 generic `{ message }` |
| POST /auth/reset-password | Public | `{ token, password, confirmPassword }` | 204 and all previous sessions revoked |
| POST /admin/demo/account-link | Admin, demo links enabled | `{ email, kind: "verification" or "reset" }` | `{ url, expiresAt }` for an eligible, explicitly authorized demo customer |
| POST /auth/login | Public | `{ email, password, role?: "customer" or "admin" }`; defaults to customer | AuthSession plus `token`, valid for one hour |
| GET /auth/session | Either | — | AuthSession |
| POST /auth/logout | Either | — | 204 |
| GET /customer/me | Customer | — | RegisteredCustomer |
| GET /customer/mailbox | Customer | — | `{ mailboxId, recipient, addressLine1, addressLine2, city, state, postalCode, country }` |
| GET /customer/profile | Customer | — | CustomerProfile |
| PATCH /customer/profile | Customer | Any of `firstName, lastName, email, phone, trn, dateOfBirth, address, parish` | CustomerProfile |
| GET /customer/profile/history | Customer | — | ProfileChange[] |
| GET /customer/documents | Customer | — | PrivateFile[] for registration files owned by the signed-in customer |
| GET /admin/profile | Admin | — | AdminProfile |
| PATCH /admin/profile | Admin | Any of `firstName, lastName, email, phone` | AdminProfile |
| GET /admin/customers | Admin | — | Customer[] |
| GET /admin/customers/registered | Admin | — | RegisteredCustomer[] |
| GET /admin/customers/:id | Admin | — | RegisteredCustomer |
| PATCH /admin/customers/:id/status | Admin | `{ status: "Active" or "Pending Verification" or "Suspended" }` | RegisteredCustomer |
| PATCH /admin/customers/:id/profile | Admin | Any editable profile fields; email is immutable | CustomerProfile |
| GET /admin/customers/:id/activity | Admin | — | CustomerActivity[] |
| GET /admin/customers/:id/documents | Admin | — | PrivateFile[] |
| GET /admin/customers/:id/notes | Admin | — | StaffNote[] |
| POST /admin/customers/:id/notes | Admin | `{ text }` | 201 StaffNote |
| PATCH /admin/customers/:id/notes/:noteId | Admin note author | `{ text }` | StaffNote |
| DELETE /admin/customers/:id/notes/:noteId | Admin note author | — | 204 |
| POST /admin/customers/:id/notifications | Admin | `{ title, message }` | 201 CustomerNotification |
| GET /files/:id | Either | — | Private attachment bytes. Owners can access their registration documents; staff can access verification, inspection and handover documents. |

**Registration** requires `accountType` (`Personal` or `Business`), `firstName, lastName, email, phone, password, addressLine1, parish, branch, shippingMethod` (`Air` or `Sea`) and `acceptedTerms: true`. Passwords require at least 12 characters and at most 72 UTF-8 bytes. Businesses require `businessName` and `businessRegistration` and can supply empty first and last names. Optional fields are `dateOfBirth` (YYYY-MM-DD), `trn` (nine digits after normalization), `businessName, businessRegistration, primaryContactName, primaryContactEmail, primaryContactPhone, businessEmail, businessPhone, billingContactName, billingContactEmail, website, addressLine2, referralSource, referralCode` and `documents: [{ type, fileName, file: { name, contentType, dataBase64 } }]`.

- **RegisteredCustomer** contains the registration fields excluding the password, plus `id, mailboxId, registeredAt, emailVerified, status`. Unset nullable fields may be null. A verified personal account becomes Active. A verified business can sign in while Pending Verification and requires staff approval for Active status. Suspension revokes its sessions.
- **AuthSession** contains `userId, email, role, mailboxId?`. A customer’s session `userId` is their customer ID.
- **Customer** contains `id, mailbox, name, initials, type, email, phone, registered` (YYYY-MM-DD) and `status`.
- **CustomerProfile** contains `customerId, mailboxId, firstName, lastName, email, phone, trn, dateOfBirth, accountType, branch, address, parish, country, status` (Active or Inactive). A changed customer email returns 409.
- **ProfileChange** contains `id, customerId, field, previousValue, newValue, changedAt, changedBy`.
- **AdminProfile** contains `employeeId, firstName, lastName, email, phone, role, department, location, status`.

## Pre-alerts, delivery codes and receipts

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET /customer/pre-alerts | Customer | — | PreAlert[] |
| POST /customer/pre-alerts | Customer | PreAlertInput | 201 PreAlert |
| GET /customer/pre-alerts/:id | Customer | — | PreAlert with line items, carrier, notes, order number and invoice reference |
| PUT /customer/pre-alerts/:id | Customer | PreAlertInput | PreAlert, back in Pending Review |
| GET /customer/delivery-codes/eligible | Customer | — | PreAlert[] |
| GET /customer/pre-alerts/:id/delivery-code | Customer | — | DeliveryCode or null |
| PUT /customer/pre-alerts/:id/delivery-code | Customer | `{ code }`, six digit string | DeliveryCode |
| GET /pre-alerts/:id/invoice | Either | — | PDF, PNG or JPEG bytes as an attachment |
| GET /admin/pre-alerts | Admin | — | AdminPreAlert[] |
| GET /admin/pre-alerts/upcoming | Admin | — | Accepted AdminPreAlert[] |
| PATCH /admin/pre-alerts/:id/review | Admin | ReviewInput | Updated AdminPreAlert[] |
| GET /admin/pre-alerts/:id/delivery-code | Admin | — | DeliveryCode or null |
| DELETE /admin/pre-alerts/:id/delivery-code | Admin | — | 204 |
| GET /admin/receipts | Admin | — | Receipt[] |
| POST /admin/pre-alerts/:id/receive | Admin | ReceiptInput | 201 Receipt |
| POST /admin/receipts/estimate | Admin | `{ weight, length, width, height, method }` (lbs and inches) | `{ volume, chargeable, rate, freight, handling, other, total }` in USD |

- **PreAlertInput** contains `retailer, carrier, trackingNumber, orderNumber?, notes?, items: [{ description, quantity, value }], shippingPreference` (Air Freight or Sea Freight) and `invoice: { name, contentType?, dataBase64? }`. Send the invoice bytes as standard base64 without a data URL prefix, together with `application/pdf`, `image/png` or `image/jpeg`. Maximum decoded size is 3 MiB. New pre-alerts require actual file bytes. On resubmission, the same name without bytes retains the existing attachment.
- **PreAlert** contains `id, product, retailer, trackingNumber, submittedDate` (YYYY-MM-DD), `status, shippingPreference, correctionNote?, packageId?`. Status is Pending Review, Awaiting Arrival, Correction Required or Received. Retailer tracking is unique per customer, ignoring case.
- **ReviewInput** contains `status` (Accepted or Correction Required), `note?, expectedArrival?` (YYYY-MM-DD), and optional `review: { staffNotes, checklist, correctionReason? }`. Acceptance requires all three checklist entries to be true. A correction requires a note. The owner can resubmit only after a correction.
- **AdminPreAlert** contains `id, customer, mailbox, retailer, tracking, item, value, invoice, invoiceUrl?, date, status, account, correctionNote?, review?, email, customerId, destination, carrier, quantity, shippingMethod, customerNotes, invoiceSize?, orderNumber, submittedTime, acceptedAt?, expectedArrival?`. Admin status uses Accepted in place of Awaiting Arrival.
- **DeliveryCode** contains `preAlertId, customerId, code, updatedAt`. Receipt creation clears it.
- **ReceiptInput** contains `weight, length, width, height, condition, notes?, method, verified: true, approval?, photoName?`. Units are pounds and inches. Measurements must be positive, the method must match the pre-alert, and a condition other than Good requires notes. Send photo with name, contentType and dataBase64 to save an optional inspection image. Supply deliveryCode when the customer saved one. Only accepted pre-alerts can be received.
- **Receipt** adds `id, trackingId, preAlertId, customer, mailbox, tracking, receivedAt` to ReceiptInput.

## Packages, tracking and manifests

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| POST /shipping/quote | Public | `{ weight, weightUnit, length, width, height, dimensionUnit, declaredValue, currency }` | Two ShippingQuote objects in USD |
| GET /shipping/rates | Public | — | `{ currency: "USD", demo, rates: { Air: { rate, handling }, Sea: { rate, handling } } }` |
| GET /customer/packages | Customer | Optional `preview=active` or `preview=empty` | `{ items: CustomerPackage[], summary }` |
| GET /customer/packages/:id | Customer | — | CustomerPackage |
| GET /customer/packages/:id/estimate | Customer | — | ShippingEstimate |
| GET /customer/tracking | Customer | Optional `q` mailbox, Sorreil tracking or retailer tracking | TrackedParcel[] or null |
| GET /customer/tracking/:tracking | Customer | Tracking number | ShipmentDetails or null |
| GET /admin/packages | Admin | — | AdminPackage[] |
| GET /admin/packages/:id | Admin | — | AdminPackage |
| GET /admin/packages/:id/files | Admin | — | PrivateFile[] for inspection and handover files |
| PATCH /admin/packages/:id/location | Admin | `{ storageLocation }` | AdminPackage |
| POST /admin/packages/:id/handover | Admin | `{ trackingId, recipient, method: "pickup" or "delivery", signature: { name, contentType, dataBase64 } }` | Completed AdminPackage with signed handover metadata |
| PATCH /admin/packages/:id/status | Admin | `{ status }`; Processing, Ready to Dispatch, Ready for Pickup or Out for Delivery | AdminPackage |
| POST /admin/packages/:id/ready | Admin | — | AdminPackage |
| GET /admin/manifests | Admin | — | Manifest[] |
| POST /admin/manifests | Admin | `{ method: "Air" or "Sea", packageIds?: string[] }` | 201 Manifest |
| POST /admin/manifests/:id/dispatch | Admin | — | Manifest |
| POST /admin/manifests/:id/arrive | Admin | — | Manifest |
| GET /admin/manifests/:id/export | Admin | — | Manifest export row[] |
| GET /admin/dashboard | Admin | `range=today`, `7d` (default) or `30d` | AdminDashboardData |

- **ShippingQuote** contains `method` (air or sea), `actual, volumetric, chargeable, freight, handling, total`. Weight units are `lbs` or `kg` and dimension units are `in` or `cm`. The calculator accepts USD or JMD and declared value for contract compatibility. Its freight and handling totals use USD and exclude duties.
- **CustomerPackage** contains `id, preAlertId, retailerTracking, product, retailer, trackingNumber, method, weight, status, stage, actionRequired, charges, chargeType, invoiceId?, customerName, mailboxId, quantity, purchaseValue, receivedDate, dimensions, documents: [{name, url?}], origin, destination`. Summary keys are `total, atUsaWarehouse, inTransit, actionRequired` and exclude completed parcels. Stages are `usa, transit, jamaica, ready, delivery, completed`. `chargeType` is Estimated, Final invoice or Paid.
- **ShippingEstimate** contains `id, packageId, preAlertId, customerName, mailboxId, product, retailer, trackingNumber, shippingMethod, receivedDate, origin, destination, weight, weightKg, length, width, height, volumetricWeight, chargeableWeight, rate, freight, handling, other, total, currency, status`.
- **TrackedParcel** adds `trackingStatus, location, progress` to CustomerPackage. **ShipmentDetails** adds `estimatedArrival?` and `events: [{title, location, description, date}]` in reverse chronological order.
- **AdminPackage** contains `id, customer, mailbox, tracking, trackingId, item, weight, dimensions, method, receivedAt, status, invoice, payment, location`. Manifest actions control Manifest Assigned, In Transit and Arrived in Jamaica. Arrival and the payment policy govern pickup, delivery and completion.
- **Manifest** contains `id, method, packageIds, totalWeight, origin, destination, status, createdAt, dispatchedAt?, arrivedAt?`. Status is Draft, Dispatched or Arrived. The manifest selects unassigned, ready parcels of the requested method. Omitting `packageIds` selects all eligible parcels for that method.
- **Export row** contains `id, TrackingNumber, Prefix, FirstName, LastName, TRN, Description, Weight, Shipper, HouseNumber, Type, DateArrived, PackageStatus, Cost, Location`.
- **AdminDashboardData** contains `counts: number[], activity: [{day, received, dispatched}], shipping: [{name, value}], tables: [{title, link, headers, rows}]`. Counts are customers, pending reviews, accepted alerts, receipts today, pending invoice approvals, ready parcels, in-transit parcels and parcels arrived in Jamaica.

## Billing, payments and notifications

| Method and path | Access | Request | Response |
| --- | --- | --- | --- |
| GET /admin/billing/candidates | Admin | — | BillingCandidate[] |
| GET /admin/billing/eligible | Admin | — | Approved BillingCandidate[] |
| POST /admin/packages/:id/billing-approval | Admin | — | 204 |
| GET /admin/invoices | Admin | — | Invoice[] |
| GET /customer/invoices | Customer | — | Posted Invoice[] |
| GET /admin/invoices/:id | Admin | — | Invoice |
| GET /customer/invoices/:id | Customer | — | Posted Invoice |
| GET /customer/packages/:id/invoice | Customer | — | Posted Invoice or null |
| POST /admin/invoices | Admin | CreateInvoiceInput | 201 Invoice |
| PATCH /admin/invoices/:id | Admin | `{ exchangeRate, packageCharges, notes? }` for the existing package set | Updated draft Invoice |
| POST /admin/invoices/:id/submit | Admin | — | Invoice |
| POST /admin/invoices/:id/post | Admin | — | Invoice |
| POST /admin/invoices/:id/cancel | Admin | — | Invoice |
| GET /admin/invoices/:id/payment-summary | Admin | — | InvoicePaymentSummary |
| GET /customer/invoices/:id/payment-summary | Customer | — | InvoicePaymentSummary |
| GET /admin/packages/:id/payment-summary | Admin | — | PackagePaymentSummary |
| GET /customer/packages/:id/payment-summary | Customer | — | PackagePaymentSummary |
| PUT /customer/packages/:id/payment-preference | Customer | `{ preference: "PREPAID" or "POSTPAID" }` | PackagePaymentSummary |
| GET /admin/payment-policy | Admin | — | PaymentPolicy |
| GET /customer/payment-policy | Customer | — | PaymentPolicy |
| PATCH /admin/payment-policy | Admin | Any PaymentPolicy flags | PaymentPolicy |
| GET /admin/payments | Admin | — | PaymentTransaction[] |
| GET /customer/payments | Customer | — | PaymentTransaction[] |
| GET /customer/notifications | Customer | — | CustomerNotification[] |
| GET /customer/notifications/unread-count | Customer | — | JSON number |
| PATCH /customer/notifications/:id/read | Customer | — | 204 |
| PATCH /customer/notifications/read-all | Customer | — | 204 |

- **BillingCandidate** adds `customerId, branch, declaredValue, freightUSD, handlingUSD, approved` to AdminPackage. It requires a dispatched or arrived parcel without an assigned invoice.
- **CreateInvoiceInput** contains `{ customerId, packageIds, exchangeRate, packageCharges, notes? }`. Exchange rate is JMD per USD. `packageCharges` maps package ID to InvoiceCharges. Packages must be approved for billing and share an owner and branch. **InvoiceCharges** contains all eight nonnegative integer values `freight, serviceDuty, processingFee, handlingFee, missingInvoiceFee, unknownPackageFee, storageFee, discount`. Discounts cannot exceed the other charges.
- **Invoice** contains `id, customerId, customerName, mailboxId, branch, packages, currency, exchangeRate, subtotal, total, status, demo, notes, createdAt, updatedAt, submittedAt?, approvedAt?, approvedBy?, postedAt?`. Each package contains `packageId, trackingNumber, description, weightLb, weightKg, shippingMethod, charges`. Invoices move from DRAFT to PENDING_APPROVAL to POSTED. Drafts and pending invoices can be cancelled. Posted invoices are customer-visible.
- **InvoicePaymentSummary** contains `invoiceId, total, paidAmount, outstandingAmount, creditAmount, status` (UNPAID, PARTIALLY_PAID or PAID). USD advances are converted using the invoice rate.
- **PackagePaymentSummary** contains `packageId, customerId, preference, estimatedAmount, finalAmount, paidAmount, outstandingAmount, creditAmount, currency, status`. Before posting, final and outstanding amounts are null and the status is NOT_DUE or ADVANCE_RECEIVED. Posted balances allocate invoice payments across packages.
- **PaymentPolicy** contains `allowAdvancePayment, allowPartialPayment, requirePaymentBeforeRelease`. Defaults are false, false and true respectively.
- **PaymentTransaction** contains `id, customerId, packageId, invoiceId?, amount, currency, method, purpose, status, reference, createdAt, confirmedAt, simulated`. Methods are CARD, CASH and BANK_TRANSFER. The API records confirmed transactions as SUCCESSFUL. References must be unique and overpayments are rejected. Read endpoints preserve historical records. This release exposes no payment-creation routes.
- **CustomerNotification** contains `id, customerId, packageId, preAlertId, title, message, product, shippingMethod, weight, estimatedCharges, createdAt, read, eventKey`. Warehouse receipt and simulated advance payment create notifications on the server.

**PrivateFile** returns id, name, category, contentType, size, createdAt and url. **StaffNote** returns id, customerId, authorId, text, createdAt and updatedAt. **CustomerActivity** returns id, customerId, actorId, action, details and createdAt. Account-level notifications may have null package, pre-alert and shipping-method fields.
