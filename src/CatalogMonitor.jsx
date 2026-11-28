import React,{useEffect,useState} from 'react';
const cash=n=>typeof n==='number'&&Number.isFinite(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n):'Unknown';
const labels={not_mapped:'Not linked to CJ',variant_unavailable:'Variant unavailable',stock_unknown:'Stock unverified',out_of_stock:'CJ stock unavailable',cost_increased:'Supplier cost increased',available:'Checked',check_failed:'Check failed'};
export default function CatalogMonitor({token}){
 const [items,setItems]=useState({}),[error,setError]=useState(''),[busy,setBusy]=useState(false),[tick,setTick]=useState(0);
 useEffect(()=>{
  if(!token)return;
  const controller=new AbortController();let offset=0,running=false,timer;
  async function scan(){
   if(running||controller.signal.aborted)return;running=true;setBusy(true);
   try{
    const r=await fetch('/api/catalog-monitor?offset='+offset,{headers:{Authorization:'Bearer '+token},signal:controller.signal});
    const j=await r.json();if(!r.ok)throw Error(j.error||'Supplier check failed');
    if(controller.signal.aborted)return;
    setItems(old=>({...old,...Object.fromEntries(j.items.map(x=>[x.id,x]))}));setError('');offset=j.nextOffset;
    timer=setTimeout(scan,offset?15000:300000);
   }catch(e){if(!controller.signal.aborted){setError(e.message);timer=setTimeout(scan,300000)}}
   finally{running=false;if(!controller.signal.aborted)setBusy(false)}
  }
  setItems({});scan();return()=>{controller.abort();clearTimeout(timer)};
 },[token,tick]);
 return <section className="cj-variant-panel"><div className="panel-top"><h3>CJ catalog monitor</h3><button type="button" className="btn secondary" disabled={busy} onClick={()=>setTick(x=>x+1)}>Check now</button></div><p>Checks active listings in small batches while this dashboard is open. Alerts on cost increases or uncertain stock; never changes retail prices or publishes/unpublishes products automatically.</p>{busy&&<p>Checking supplier catalog…</p>}{error&&<p className="error" role="alert">{error}</p>}{Object.values(items).map(p=><div key={p.id} className="cj-quote-result"><strong>{p.name}</strong><div>{labels[p.status]||p.status} · {p.origin||'Unknown warehouse'}</div><div>Saved supplier cost: {cash(p.previousCost)} · Current: {cash(p.latestCost)}</div><div>Cost change: {cash(p.change)} · CJ warehouse stock: {p.stock??'Unknown'}</div><small>{new Date(p.checkedAt).toLocaleString()}</small></div>)}{!busy&&!error&&!Object.keys(items).length&&<p>No active listings to monitor.</p>}</section>;
}
