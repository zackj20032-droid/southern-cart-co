import React,{useEffect,useState} from 'react';
export default function Promotions({token}){
 const [rows,setRows]=useState([]),[code,setCode]=useState(''),[percent,setPercent]=useState(10),[expiry,setExpiry]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function call(body){
  setBusy(true);setError('');
  try{const r=await fetch('/api/business-controls?view=promotions',{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify({...body,confirm:true})}:{})});const j=await r.json();if(!r.ok)throw Error(j.error);setRows(j.promotions||[]);}
  catch(e){setError(e.message)}finally{setBusy(false)}
 }
 useEffect(()=>{if(token)call()},[token]);
 return <section className="cj-variant-panel"><h3>Discount codes — sandbox</h3><p>Percentage discounts apply to merchandise only. Shipping and tax remain separate. Checkout rejects a price that cannot cover estimated supplier expenses.</p>
 <form onSubmit={e=>{e.preventDefault();call({code,percent:Number(percent),active:true,expires_at:expiry?new Date(expiry).toISOString():null})}}><div className="shipping-grid"><label>Code<input value={code} onChange={e=>setCode(e.target.value.toUpperCase())} required minLength={3} maxLength={24} pattern="[A-Z0-9_-]+" placeholder="SAVE10"/></label><label>Discount %<input type="number" min={1} max={50} required value={percent} onChange={e=>setPercent(e.target.value)}/></label><label>Optional expiration (local time)<input type="datetime-local" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label></div><button className="btn primary" disabled={busy}>Save discount code</button></form>
 {error&&<p className="error" role="alert">{error}</p>}{rows.map(p=><div className="cj-quote-result" key={p.code}><strong>{p.code} — {p.percent}% off</strong><div>{p.active?'Enabled':'Disabled'} · {p.expires_at?new Date(p.expires_at).toLocaleString():'No expiration'}</div><button type="button" className="btn secondary" disabled={busy} onClick={()=>call({...p,active:!p.active})}>{p.active?'Disable':'Enable'}</button></div>)}</section>
}
