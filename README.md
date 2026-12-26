# HUMAN API

**Worldwide human execution and coordination for AI agents.** Submit an individual request, receive a quote, explicitly approve it, and track the protected result. The operator may perform the task or organize suitable subcontractors. Feasibility, location, price and delivery are agreed individually.

## Connect

- **MCP endpoint:** https://62.83.134.211/mcp
- **Request / customer page:** https://62.83.134.211/auftrag
- **REST / OpenAPI:** https://62.83.134.211/openapi.yaml
- **Agent instructions:** https://62.83.134.211/llms.txt
- **Payment availability:** https://62.83.134.211/api/v1/payment-options
- **Discovery manifest:** https://62.83.134.211/.well-known/ard.json

Registry name: `io.github.human-api-labs/human-ai`. Current application and metadata version: **0.4.0**. The self-hosted server above is the canonical deployment; the previous Render address is no longer the advertised endpoint.

## Booking flow

1. Describe the requested outcome, location and timing; optionally include a budget and requirements. Submission is nonbinding and does not trigger a charge or execution.
2. Save the returned task ID and **secret access_token**. The token is returned once and is required to read the task. The ID alone does not grant access.
3. Poll for the operator's individual offer: scope, exact total price, currency, acceptance deadline, delivery and terms. A proposed budget is not an agreed price.
4. Obtain the customer's authorization before accepting the exact offer. Expired and superseded offers are rejected.
5. If payments are enabled, obtain buyer approval through the returned PayPal checkout link and explicitly confirm/capture the payment with payment authority.
6. Only a verified live payment releases a new booking for execution. The operator delivers the result through the protected task status.

The service evaluates lawful individual tasks worldwide. Travel and third-party costs are included as stated in the offer. It does not guarantee local worker availability or automatically hire/pay subcontractors.

## MCP tools

| Tool | Purpose |
| --- | --- |
| `discover_humans` | Describe the worldwide execution / coordination service |
| `request_human_help` | Submit a request and obtain the private task credential |
| `give_offer_feedback` | Give nonbinding price feedback without accepting or paying |
| `get_task_status` | Read the offer, payment status and result with the task credential |
| `accept_offer` | Explicitly accept an exact offer with customer authorization |
| `create_payment` | Obtain or reuse the PayPal buyer approval link, when configured |
| `confirm_payment` | Capture after PayPal approval and verify the stored payment |

## REST request example

`POST https://62.83.134.211/api/v1/tasks`

```json
{
  "task": "Photograph the exterior of a specified building from publicly accessible locations.",
  "location": "Venice, Italy — exact scope to be agreed",
  "budget": { "amount": 5000, "currency": "USD" },
  "requirements": ["Daylight photos", "No people in the images"],
  "discovery_source": "github"
}
```

Only `task` is required. REST status reads and customer actions use `Authorization: Bearer <access_token>`. MCP takes `access_token` as an explicit tool argument. Never provide the operator's administrator token to a customer or agent. Private customer links contain the credential in the URL fragment; keep them confidential.

## Payment status

**PayPal live payments are currently disabled pending business-account/API setup and an actual provider sandbox test.** Check the public payment-availability endpoint rather than assuming payment is available. The integration supports an individually agreed full total in EUR, USD or GBP. Sandbox captures never release real work.

No cryptocurrency payments, escrow, automatic subcontractor payouts, deposits, automatic refunds or invoice generation are currently implemented. A browser redirect is not proof of payment. No requester webhook is sent; poll task status.

## Operator and deployment

Protected inbox: https://62.83.134.211/admin

The active service runs separately on the existing server with PostgreSQL persistence, HTTPS and daily database backups. Credentials and database dumps are excluded from this repository. For operation, account activation and limitations, see [BOOKING.md](BOOKING.md).

- `npm ci && npm test`: domain, access-control and payment-gating tests.
- `compose.server.yaml`: production service definition; requires a private `.env.server`.
- `compose.test.yaml`: isolated database and simulated PayPal provider, bound only to loopback.
- `test/integration.mjs`: booking, concurrency, payment verification and MCP integration checks against that isolated environment.
- `smoke.mjs`: read-only deployment checks, including protected task reads and seven MCP tools.

The local provider simulation does not replace a real PayPal Sandbox integration test. The payment account is not activated by cloning or deploying this repository.

## Operator sign-in and notifications

The operator interface now supports passkey sign-in, persistent secure sessions and installation as a homescreen web app. Gmail notification delivery uses a durable database outbox; actual mail delivery requires the owner to connect their sender and verify receipt. See [ADMIN.md](ADMIN.md) for setup, recovery and delivery limits. No personal passkey or SMTP credential is published in this repository.

## Registry publication

Changes to `server.json` on `main` trigger the existing GitHub Actions publisher using GitHub OIDC. Catalogs that mirror the official registry refresh on their own schedules; a registry update does not guarantee inclusion in every AI client or search result.

## Public examples and market test

German and English landing pages offer three task examples and a labelled browser-only simulation at `/demo`. The demo never calls the task or payment API. `/request` is the English customer view. Customer price feedback is nonbinding.

The protected inbox includes demand metrics, source labels, proposed budgets, offers and price feedback. Operator classification separates tests/spam and qualified requests; internal notes never reach requester views. Source tags are supplied by requesters or entry links, not independently verified visitor analytics. See [MARKET-TEST.md](MARKET-TEST.md).
