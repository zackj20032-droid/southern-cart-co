import React,{useEffect,useState} from 'react';
const usd=n=>n==null?'Unavailable':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
export default function CjWallet({token,refresh}){
 const [data,setData]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[version,setVersion]=useState(0);
 useEffect(()=>{
  setData(null);setError('');if(!token)return;
  const controller=new AbortController();setBusy(true);
  fetch('/api/business-controls?view=wallet',{headers:{Authorization:'Bearer '+token},signal:controller.signal,cache:'no-store'}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error||'Unable to load wallet');if(!controller.signal.aborted)setData(j)}).catch(e=>{if(!controller.signal.aborted)setError(e.message)}).finally(()=>{if(!controller.signal.aborted)setBusy(false)});
  return ()=>controller.abort();
 },[token,refresh,version]);
 return <section className="cj-variant-panel"><div className="panel-top"><h3>CJ Wallet &amp; funding</h3><button className="btn secondary" disabled={busy} onClick={()=>setVersion(v=>v+1)}>{busy?'Checking…':'Refresh balance'}</button></div>
 <div className="notice"><strong>Real supplier payments locked.</strong> The balance below is your actual CJ wallet, read-only. Test orders do not spend it. Do not deposit funds for sandbox orders.</div>
 {error&&<p className="error" role="alert">{error}</p>}{busy&&<p role="status">Checking CJ and Stripe…</p>}
 {data&&<><div className="stat-grid"><div><small>Actual CJ available balance</small><strong>{usd(data.balance)}</strong></div><div><small>Estimated unpaid sandbox supplier costs</small><strong>{usd(data.estimated)}</strong></div><div><small>Sandbox orders awaiting payment or review</small><strong>{data.orders.length}</strong></div><div><small>Actual deposit required</small><strong>Not calculated</strong></div></div>
 <p>Checked {new Date(data.checkedAt).toLocaleString()}. Sandbox figures are quoted estimates, not payable invoices. Live liabilities, deposits and auto-pay permissions have not been verified.</p>
 {data.balance==null&&<p role="alert">CJ did not return a verified balance. Open My CJ to check directly.</p>}
 {data.unknownCosts>0&&<p role="alert">{data.unknownCosts} order(s) have missing cost estimates.</p>}{data.truncated&&<p>Limited to the latest 100 completed checkout sessions.</p>}
 <h4>Unpaid sandbox orders / review</h4>{!data.orders.length?<p>No outstanding sandbox orders in this view.</p>:data.orders.map(o=><div className="cj-quote-result" key={o.ref}><strong>Order {o.ref} · {usd(o.cost)} estimated</strong><div>{o.groups.map(g=>g.origin+': '+g.status+(g.hold?' — review required':'')).join(' · ')||'Warehouse not verified'}</div><small>{o.queue||'Awaiting submission'}</small></div>)}</>}
 <a className="btn secondary" href="https://www.cjdropshipping.com/" target="_blank" rel="noopener noreferrer">Open My CJ to manage wallet</a>
 </section>
}
