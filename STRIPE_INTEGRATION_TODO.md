# Stripe Checkout integration — Southern Cart Co.

Status: Scenario B. Admin-only sandbox proof of concept on stripe-checkout-test. Production checkout remains disabled. This is not a real cart checkout or fulfillment system.

## Values to Replace

**Files containing placeholders:**
- [api/create-checkout-session.js](api/create-checkout-session.js)

| Field | Current Value | What to Set |
|---|---|---|
| mode | payment | Correct for one-time retail purchases; only change for recurring products. |
| line_items[].price | price_... fallback | Set STRIPE_TEST_PRICE_ID to a one-time sandbox Price ID from https://dashboard.stripe.com/prices. Before launch replace sample lines with server-verified actual cart products. |
| line_items[].quantity | 1 | Replace with validated cart quantities before launch. |

## Configured Parameters

**Files containing these parameters:**
- [api/create-checkout-session.js](api/create-checkout-session.js)
- [src/StripeCheckoutTest.jsx](src/StripeCheckoutTest.jsx)

| Parameter | Value |
|---|---|
| API version | 2026-03-25.dahlia |
| ui_mode | form |
| billing_address_collection | required |
| phone_number_collection | enabled: false |
| automatic_tax | enabled: true |
| payment_method_collection | always in subscription mode only; omitted for payment mode |
| submit_type | auto |
| shipping_address_collection.allowed_countries | Exact Checkout Studio list in server file |
| name_collection | individual enabled: true, optional: true |
| saved_payment_method_options | payment_method_save: enabled |
| integration_identifier | custom_embedded_web_0002 |
| appearance | stripe theme, auto labels, spaced inputs, 4px radius, #ffffff background, #df1b41 danger, #0570de primary, #00c853 success, #30313d text, default font, 16px base, 4px spacing |
| layout | expanded |

Supporting parameters: customer_creation: always for optional saved payment methods; return_url from trusted DOMAIN for redirect-capable methods. A return URL is not payment verification. Existing schema has no Stripe ID mapping; no new database schema is introduced in this sandbox.

## Setup — Vercel Preview only

Open the Southern Cart Co. Vercel project (not E-Z Rent To Own). Configure variables for the stripe-checkout-test preview branch only:

| Variable | Value |
|---|---|
| VITE_STRIPE_PUBLISHABLE_KEY | Sandbox publishable key beginning pk_test_ |
| STRIPE_SECRET_KEY | Sandbox restricted key rk_test_ or secret key sk_test_; sensitive server-only |
| STRIPE_TEST_PRICE_ID | A one-time USD sandbox Price ID |
| STRIPE_CHECKOUT_TEST_ENABLED | true |
| VITE_STRIPE_CHECKOUT_TEST_ENABLED | true |
| DOMAIN | HTTPS preview origin, or http://localhost:3000 locally |
| VITE_SUPABASE_URL | Existing Southern Cart Co. project URL |
| SUPABASE_SERVICE_ROLE_KEY | Existing Southern Cart Co. server-only sensitive key |

Keep all existing Supabase settings. Never put Stripe server keys in GitHub, browser variables or chat. Use https://dashboard.stripe.com/test/apikeys in the selected sandbox. Create a sandbox test product and price if needed. Redeploy the preview after setting variables. The server rejects live keys and production deployment requests even if the flags are enabled. Run npm install and npm run build; the pinned Stripe SDK dependency is 23.2.0. Vercel Preview or vercel dev is necessary for the API; Vite alone does not run it.

## File structure

- api/create-checkout-session.js — new Vercel POST handler using existing admin authentication.
- src/StripeCheckoutTest.jsx — new embedded Stripe form.
- src/main.jsx — imports the component and adds admin-only entry in shopping bag.
- index.html — loads Stripe.js directly from https://js.stripe.com/dahlia/stripe.js.
- package.json — adds Stripe Node SDK.
- STRIPE_INTEGRATION_TODO.md — this guide.

## Flow

Sign in as admin on preview, open the shopping bag, choose Open Stripe test checkout. The server validates Supabase admin token, environment and sandbox keys, creates a sample Checkout Session, returns JSON client_secret. Stripe.js mounts the iframe and calls confirm on its confirm event. No real cart, order, inventory or CJ fulfillment is created. The original checkout button stays disabled.

## Testing

- Run npm run build and node --test tests/cj-unit.test.js. Verify existing storefront, admin, CJ importing and cart quotes.
- Check unauthorized requests, non-admin requests, missing settings, production and live-key rejection. Test on mobile Safari. Verify no secret keys leak.
- Sandbox success card: 4242 4242 4242 4242. Decline: 4000 0000 0000 0002. Authentication: 4000 0025 0000 3155. Future expiry and any valid three-digit CVC. Never enter real cards. Confirm outcomes in sandbox Dashboard.
- Verify tax settings, head office and registrations, product tax code and a Kentucky test destination. Check taxability_reason; automatic_tax alone does not guarantee tax collection. No tax verification or account changes have been performed here.
- Check Stripe Workbench for API errors, including country eligibility or SDK compatibility. Do not silently alter Studio settings.

## Required before live payments

1. Replace sample price/quantity with server-verified cart items, inventory, actual destination shipping quote and shipping charges. Existing freight quotes are US-only, while configured Stripe countries are global. Enforce fulfillment destinations and recheck address changes.
2. Implement signature-verified raw-body Stripe webhooks (STRIPE_WEBHOOK_SECRET) handling checkout.session.completed, checkout.session.async_payment_succeeded and checkout.session.async_payment_failed. Fulfill only paid sessions; reconcile orders and totals, retry safely and prevent duplicate CJ orders. The sandbox currently has no webhook handler or fulfillment; do not enable production.
3. Add durable Stripe session/customer mapping to Supabase orders/customers with uniqueness and private access, plus order lines, addresses and tracking. Reuse saved cards only with proper customer mapping. Never store card numbers.
4. Verify Stripe Tax registrations and product classifications; confirm tax reporting/remittance, policies, privacy and compatible Content Security Policy.
5. Integrate CJ paid order submission, review/automation, tracking, refunds and failures; ensure tests cannot spend supplier money.
6. Complete end-to-end preview testing before a separately reviewed live implementation. Do not remove sandbox guards merely to accept payments.

## Resources

- https://support.stripe.com
- https://docs.stripe.com/mcp
- https://docs.stripe.com/checkout/form/quickstart
- https://docs.stripe.com/checkout/fulfillment
- https://docs.stripe.com/tax/testing
- https://docs.stripe.com/keys-best-practices
- https://docs.stripe.com/testing
