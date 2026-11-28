import React, { useEffect, useRef, useState } from 'react';

const appearance = {
  theme: 'stripe', labels: 'auto', inputs: 'spaced',
  variables: { borderRadius: '4px', colorBackground: '#ffffff', colorDanger: '#df1b41', colorPrimary: '#0570de', colorSuccess: '#00c853', colorText: '#30313d', fontFamily: 'default', fontSizeBase: '16px', spacingUnit: '4px' },
};

function EmbeddedForm({ token }) {
  const target = useRef(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Loading Stripe sandbox…');
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    let form;
    let confirming = false;
    async function mount() {
      try {
        const key = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY || '';
        if (!key.startsWith('pk_test_')) throw Error('Configure a sandbox publishable key');
        if (typeof window.Stripe !== 'function') throw Error('Stripe.js did not load. Reload the page and try again.');
        const response = await fetch('/api/create-checkout-session', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, signal: controller.signal });
        const json = await response.json();
        if (!response.ok || !json.client_secret) throw Error(json.error || 'Could not start test checkout');
        if (disposed) return;
        const stripe = window.Stripe(key);
        const checkout = stripe.initCheckoutFormSdk({ clientSecret: Promise.resolve(json.client_secret), appearance });
        form = checkout.createForm({ layout: 'expanded' });
        form.mount('#checkout-form');
        const result = await checkout.loadActions();
        if (disposed) return;
        if (result.type !== 'success') throw Error('Stripe could not initialize checkout actions');
        form.on('confirm', async (event) => {
          if (disposed || confirming) return;
          confirming = true;
          setError('');
          try {
            const confirmation = await result.actions.confirm({ formConfirmEvent: event });
            if (!disposed && confirmation?.type === 'error') setError(confirmation.error?.message || 'Payment confirmation failed');
            else if (!disposed) setStatus('Confirmation submitted. Check the sandbox Dashboard; no store order was created.');
          } catch (e) {
            if (!disposed) setError('Payment confirmation failed. Please retry or check Stripe.');
          } finally { confirming = false; }
        });
        setStatus('Sandbox only — use Stripe test cards.');
      } catch (e) {
        if (!disposed) { setStatus(''); setError(e.message || 'Checkout could not load'); }
      }
    }
    mount();
    return () => { disposed = true; controller.abort(); try { if (form?.destroy) form.destroy(); else form?.unmount?.(); } catch {} };
  }, [token]);
  return <><p role="status">{status}</p>{error && <p className="error" role="alert">{error}</p>}<div id="checkout-form" ref={target} /></>;
}

export default function StripeCheckoutTest({ token }) {
  const [open, setOpen] = useState(false);
  const panel = useRef(null);
  useEffect(() => { if (open) panel.current?.scrollIntoView({ block: "start", behavior: "auto" }); }, [open]);
  if (!token || import.meta.env.VITE_STRIPE_CHECKOUT_TEST_ENABLED !== 'true') return null;
  return <section ref={panel} className={open ? "stripe-test-panel stripe-test-open" : "stripe-test-panel"} aria-label="Administrator Stripe sandbox">
    <p>Administrator test only: this uses a sandbox sample product, not your cart. No real payment or fulfillment.</p>
    <button type="button" className="btn secondary full" onClick={() => setOpen(v => !v)}>{open ? 'Close Stripe test' : 'Open Stripe test checkout'}</button>
    {open && <EmbeddedForm token={token} />}
  </section>;
}
