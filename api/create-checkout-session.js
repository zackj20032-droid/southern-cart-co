import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';

const countries = 'AG AI AW BB BL BM BQ BS BZ CR CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS NI PA PM PR SV SX TC TT VC VG CA MX US AR BO BR BV CL CO EC FK GF GS GY PE PY SR UY VE AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW IO KE KM LR LS LY MA MG ML MZ NA NE NG RE RW SC SH SL SN SO SS ST SZ TD TF TG TN TZ UG YT ZA ZM ZW AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IQ JO JP KG KH KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK QA SA SG TH TJ TL TM TR TW UZ VN YE AU CK FJ GU KI NC NR NU NZ PF PG PN SB TK TO TV VU WF WS'.split(' ');

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST required' });
  if (process.env.STRIPE_CHECKOUT_TEST_ENABLED !== 'true' || process.env.VERCEL_ENV === 'production') {
    return res.status(503).json({ error: 'Checkout sandbox is disabled' });
  }
  const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return res.status(401).json({ error: 'Administrator sign-in required' });
  try {
    const url = process.env.VITE_SUPABASE_URL, anon = process.env.VITE_SUPABASE_ANON_KEY;
    if (!url || !anon) throw Error('Auth configuration missing');
    const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: 'Bearer ' + jwt } } });
    const { data: { user }, error } = await client.auth.getUser(jwt);
    if (error || !user) return res.status(401).json({ error: 'Session expired. Sign in again.' });
    const { data: role, error: roleError } = await client.from('staff_roles').select('role').eq('user_id', user.id).maybeSingle();
    if (roleError) return res.status(503).json({ error: 'Unable to verify administrator status' });
    if (role?.role !== 'admin') return res.status(403).json({ error: 'Administrator access required' });
  } catch {
    return res.status(503).json({ error: 'Authentication unavailable' });
  }
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (!/^(sk|rk)_test_/.test(key)) return res.status(503).json({ error: 'Configure a Stripe sandbox server key' });
  const price = process.env.STRIPE_TEST_PRICE_ID || 'price_...';
  if (!/^price_[A-Za-z0-9]+$/.test(price)) return res.status(503).json({ error: 'Configure STRIPE_TEST_PRICE_ID with a sandbox one-time Price ID' });
  let origin;
  try {
    const domain = new URL(process.env.DOMAIN || '');
    if (domain.protocol !== 'https:' && !(domain.protocol === 'http:' && ['localhost','127.0.0.1'].includes(domain.hostname))) throw Error('Invalid domain');
    origin = domain.origin;
  } catch { return res.status(503).json({ error: 'Configure DOMAIN with the preview site origin' }); }
  const stripe = new Stripe(key, { apiVersion: '2026-03-25.dahlia' });
  // Sample only: replace price and quantity with verified cart lines before launch.
  const mode = 'payment';
  const params = {
    ui_mode: 'form',
    mode,
    billing_address_collection: 'required',
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: true },
    submit_type: 'auto',
    shipping_address_collection: { allowed_countries: countries },
    name_collection: { individual: { enabled: true, optional: true } },
    saved_payment_method_options: { payment_method_save: 'enabled' },
    integration_identifier: 'custom_embedded_web_0002',
    line_items: [{ price, quantity: 1 }],
    customer_creation: 'always',
    return_url: origin + '/?stripe_test_return=1',
  };
  if (mode === 'subscription') {
    params.payment_method_collection = 'always';
    delete params.customer_creation;
  }
  try {
    const session = await stripe.checkout.sessions.create(params);
    if (!session.client_secret || session.livemode !== false) return res.status(502).json({ error: 'Sandbox session unavailable' });
    return res.status(200).json({ client_secret: session.client_secret });
  } catch (error) {
    console.error('Stripe sandbox session failed', { type: error.type, code: error.code, requestId: error.requestId });
    return res.status(502).json({ error: 'Stripe could not create a test session. Check Stripe Workbench and sandbox configuration.' });
  }
}
