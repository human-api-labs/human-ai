# Operator access and email notifications

## Separate admin origin

The operator interface uses the existing HTTPS server hostname, configured in `ADMIN_ORIGIN`. The IP-based public MCP/REST endpoint remains unchanged. `/admin` on the IP redirects to the configured admin origin. Passkeys require a DNS relying-party ID; no certificate checks are bypassed.

Use the random `ADMIN_TOKEN` only for first setup, recovery or trusted command-line checks. The browser exchanges it for a short setup session and clears the input; it is not saved in localStorage. Registration requires that setup session or a recently verified owner session. There is no public account signup.

The owner registers a discoverable passkey with required user verification. The browser/OS manages the private key; the server stores only the credential ID, public key, counter and transport metadata. Registration and login are verified with SimpleWebAuthn. Challenges are session-bound where appropriate, expire after five minutes and are consumed once. Test software authenticators are used only in the isolated localhost test database, never on production.

Normal sessions use a random hashed database credential in a host-only `Secure`, `HttpOnly`, `SameSite=Strict` cookie, valid for up to 30 days. Setup sessions expire after 10 minutes. State-changing session calls also require the exact admin Origin and a session-specific CSRF value. Mail credential changes and test emails require passkey verification within the previous 15 minutes. Logout revokes the database session. The private recovery token remains a separate administrative credential; keep it offline/secure.

## Homescreen

The admin page includes a web-app manifest and an original SVG icon. On supported browsers, the installation button opens the browser's install prompt; otherwise it explains the device menu. On Android Chrome use the three-dot menu and install/add to homescreen. No native APK is installed by the server.

The service worker never caches private API data, customer content or credentials. Offline navigation shows only a static offline message; orders require an active connection.

## Gmail

`NOTIFY_EMAIL_TO` is configured privately on the server. It is not stored in this repository. Mail settings accept a Gmail sender and a separate 16-character Gmail App Password. A recently verified owner session is required. The server verifies the SMTP connection before saving settings, uses TLS with certificate verification, and encrypts the stored configuration with AES-256-GCM using the private `MAIL_SETTINGS_KEY` from the server environment. Passwords are never returned by settings APIs or logged.

The owner must create the app password themselves in their Google account (usually requiring 2-Step Verification) and enter it into the protected settings form. Do not send it through chat. The connected assistant Gmail account does not automatically grant the self-hosted server SMTP credentials. Until the actual sender is authorized, mail delivery is not active and must not be reported as tested.

## Delivery behaviour

A non-test request and its notification record are inserted in the same database transaction. A background worker processes the durable outbox, using database leases. Missing mail settings leave records pending. SMTP failures are retried with exponential backoff; the private settings panel shows pending, sent and failure state. The worker limits normal notifications to 12 per hour; excess requests wait rather than being discarded. Test/spam tasks are excluded at insertion or delivery.

Email contains only a notification and the protected admin link, never raw customer text, administrator tokens or task access keys. Opening the link requires login. Delivery is at-least-once: a crash after SMTP acceptance but before the database acknowledgement can cause a duplicate; a stable Message-ID helps clients deduplicate. A sent status means SMTP accepted the message, not guaranteed inbox placement.

The test button sends one explicitly labelled test email to the configured recipient. A real mailbox receipt must be checked after setup. Isolated integration tests use capture mode only when `NODE_ENV=test`; they do not prove actual Gmail delivery.

## Operation

Run `scripts/init-admin-env.py --origin https://YOUR-EXISTING-SERVER-NAME --notify-to YOUR-EMAIL` on the server to initialize private settings without printing keys. Back up the private environment and its encryption key separately and securely; database backups alone cannot decrypt mail settings. Never commit the environment or real credentials.

The hostname, passkey registration, device authentication, homescreen installation and actual Gmail receipt require live device/provider validation. Automated tests cover signed registration/login fixtures, origin/UV checks, replay, expiry, logout, CSRF, encryption and the durable notification path. Personal passkeys and real mail credentials must be enrolled by the owner.
