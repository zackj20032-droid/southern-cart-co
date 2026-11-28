import React,{useEffect,useState} from 'react';
const controls=[['auto_pricing','Automatic retail pricing','Recalculate sandbox checkout price from verified landed cost.'],['inventory_monitor','Background inventory & supplier pricing','Pause scheduled catalog checks; checkout stock validation always remains required.'],['auto_simulation','Automatic test fulfillment','Start new simulations automatically; existing simulations are unaffected.'],['auto_emails','Automatic test emails','Pause/resume automated Resend notifications.']];
export default function BusinessControls({token,onSaved}){
 const [data,setData]=useState(null),[form,setForm]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 async function load(settings){
  setBusy(true);setError('');setMessage('');
  try{
   const r=await fetch('/api/business-controls',{method:settings?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(settings?{body:JSON.stringify({settings,confirm:true})}:{})});
   const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed');
   setData(j);setForm(j.settings);if(settings){setMessage('Sandbox settings saved and audit recorded.');onSaved?.();}
  }catch(e){setError(e.message)}finally{setBusy(false)}
 }
 useEffect(()=>{if(token)load()},[token]);
 const change=(k,v)=>setForm(f=>({...f,[k]:v}));
 const submit=e=>{e.preventDefault();if(window.confirm('Apply these settings to sandbox automation? No real supplier payments will be enabled.'))load(form)};
 return <section className="cj-variant-panel" aria-label="Business settings">
 <div className="panel-top"><h3>Business settings — sandbox</h3><button className="btn secondary" type="button" disabled={busy} onClick={()=>load()}>Reload</button></div>
 <p>Manage the test environment without changing production or Vercel variables.</p>
 {error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status">{message}</p>}
 {form&&<form onSubmit={submit}>
 <div className="shipping-grid"><label>Retail multiplier<input type="number" min="1" max="10" step=".01" required value={form.retail_multiplier} onChange={e=>change('retail_multiplier',e.target.value===''?'':Number(e.target.value))}/></label>
 <label>Refund contingency reserve (%)<input type="number" min="0" max="100" step="1" required value={form.refund_reserve_pct} onChange={e=>change('refund_reserve_pct',e.target.value===''?'':Number(e.target.value))}/></label></div>
 {controls.map(([k,label,help])=><div className="cj-quote-result" key={k}><label><input type="checkbox" checked={form[k]} onChange={e=>change(k,e.target.checked)}/> <strong>{label}</strong></label><div>{help}</div></div>)}
 <label>Funding test mode<select value={form.funding_mode} onChange={e=>change('funding_mode',e.target.value)}><option value="virtual">Virtual funds — simulate without waiting</option><option value="strict">Strict — require available payment funds and quote</option></select></label>
 <p className="subtle-info">Strict mode holds new simulations until the order has available Stripe funds sufficient for its quoted supplier cost, sales tax and contingency reserve. It is not an actual transfer or a global cash allocation.</p>
 <div className="notice"><strong>Real supplier payments: LOCKED</strong><br/>No verified CJ funding method. Fraud, disputes, refunds and cancellations cannot be bypassed by settings.</div>
 <button className="btn primary" disabled={busy||form.retail_multiplier===''||form.refund_reserve_pct===''}>{busy?'Saving…':'Save business settings'}</button>
 </form>}
 <h4>Administrative audit history</h4>{!data?.audit?.length?<p>No administrative changes recorded yet.</p>:data.audit.map(a=><div key={a.id} className="cj-quote-result"><strong>{a.action.replaceAll('_',' ')}</strong><div>{new Date(a.created_at).toLocaleString()} {a.order_ref?'· Order '+a.order_ref:''}</div><small>Administrator: {a.actor||'System'}</small>{a.detail?.reason&&<div>Reason: {a.detail.reason}</div>}{a.action==='settings_updated'&&<details><summary>Changed values</summary>{Object.keys(a.detail.after||{}).filter(k=>a.detail.before?.[k]!==a.detail.after?.[k]).map(k=><div key={k}>{k.replaceAll('_',' ')}: {String(a.detail.before?.[k])} → {String(a.detail.after?.[k])}</div>)}</details>}</div>)}
 </section>;
}
