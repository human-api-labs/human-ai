# Booking and payments – version 0.3

## Runtime flow

1. A requester creates a task through REST, MCP or `/auftrag`.
2. Creation returns a random `access_token` once and a private customer URL. Save it securely. Only its hash is stored in the database. The administrator cannot recover the old token, but may rotate it.
3. The operator publishes an individual offer through `/admin`: scope, exact total price, currency (EUR/USD/GBP), acceptance deadline, delivery and terms. The total includes agreed travel and third-party costs.
4. The authorized requester explicitly accepts the exact offer ID. Superseded/expired offers cannot be accepted. Accepted offers cannot be changed through the offer endpoint.
5. A configured PayPal integration creates a payer approval URL. The amount is taken from the stored offer, never from requester input.
6. After approval, an explicit `confirm_payment` call captures and verifies the payment against the task, offer, currency and total. A PayPal return URL never marks anything paid. Signed PayPal capture webhooks also reconcile the payment.
7. Only a verified LIVE completed capture moves a new booking to `accepted`. Sandbox captures move it to `payment_tested`, never to real execution. The operator may deliver an accepted, paid task and mark it `completed`.

REST uses the task token as `Authorization: Bearer …`; MCP takes `access_token` as an explicit argument. Never provide the administrator token to a requester or agent. The browser stores task access only in sessionStorage for that tab/session; the private link should be saved by the requester. Requests/results are no longer public by task ID alone. Old tasks without a token remain visible to the administrator; use the access rotation action if a customer needs access.

The operator may perform a task or organize an appropriate subcontractor. There is no automated subcontractor hiring, payout, payment splitting, cryptocurrency wallet or escrow service. Current payment scope is full payment of the agreed total. Deposits, instalments, invoice generation and automated refunds are not implemented. Refund/capture status events are reconciled where PayPal exposes them; disputes and exceptional cases still require operator review in PayPal. Do not equate a payment receipt with a legally/tax-compliant invoice.

## PayPal activation

Production starts with `PAYPAL_MODE=disabled` by default. This is intentional: the account is currently personal. The integration needs an appropriate PayPal Business account/API application, credentials, and webhook subscription. No live credentials are part of source code.

1. Complete business-account setup and provider checks personally.
2. Configure sandbox `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_MODE=sandbox` in the root-only server environment.
3. Register `https://62.83.134.211/api/v1/paypal/webhook` for capture COMPLETED, PENDING, DENIED, REFUNDED and REVERSED events. Confirm PayPal accepts the public webhook address; use an appropriate hostname if required by the provider.
4. Run an actual PayPal Sandbox buyer flow, including webhook verification, cancel/return, pending payment and refund behaviour. The local mock tests DO NOT replace this step.
5. Add the actual contracting business identity, applicable customer terms, invoicing/tax details and support process before starting real commercial bookings.
6. Switch to live credentials and live webhook ID only after verification. Both `PAYPAL_MODE=live` and `PAYPAL_LIVE_ENABLED=true` are required for live payments.

Do not paste secrets into chat. Put them into `/opt/human-api/.env.server` over an authorized secure server session, preserving its 0600 permissions. No real payment may be used merely as a smoke test.

## Tests and deployment

`npm test` checks price precision, offer identity and expiry, credential separation, capture binding, sandbox isolation and refund transition.

`docker compose -p human-api-booking-test -f compose.test.yaml up -d --build` starts a SEPARATE database in memory plus a simulated PayPal service, without public ports. The API binds only loopback port 3002. Run `docker compose -p human-api-booking-test -f compose.test.yaml exec -T api node test/integration.mjs` for task access, quote replacement, concurrent acceptance, idempotent order/capture, mismatched amounts, provider verification, duplicate webhooks and MCP tests. These are simulated payment tests, not real PayPal Sandbox tests.

Before production replacement, save the existing source and database. Deploy only the HUMAN API container; do not modify FORMNERO. After restart check the protected inbox and old test record. No schema migration deletes or rewrites existing tasks. Note the deliberate breaking change: status reads now require a per-task token, and manual acceptance is replaced by offer + verified payment.

The canonical public endpoint is https://62.83.134.211/mcp. Registry metadata is published by the GitHub Actions workflow when server.json changes on main. Third-party catalog refresh schedules are outside this repository.
