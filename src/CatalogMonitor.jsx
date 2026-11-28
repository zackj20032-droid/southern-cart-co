import React,{useEffect,useState} from 'react';
import {createClient} from '@supabase/supabase-js';
const cash=n=>typeof n==='number'&&Number.isFinite(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n):'Unknown';
const labels={not_mapped:'Not linked to CJ',variant_unavailable:'Variant unavailable',stock_unknown:'Stock unverified',out_of_stock:'CJ stock unavailable',cost_increased:'Supplier cost increased',available:'Checked',check_failed:'Check failed',freight_unknown:'Shipping cost unverified'};
export default function CatalogMonitor({token}){
 const [items,setItems]=useState({}),[runs,setRuns]=useState([]),[snapshots,setSnapshots]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[tick,setTick]=useState(0),[logError,setLogError]=useState('');
 useEffect(()=>{
  if(!token)return;
  const controller=new AbortController();
  const client=createClient(import.meta.env.VITE_SUPABASE_URL,import.meta.env.VITE_SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+token}}});
  async function load(){
   const [a,b]=await Promise.all([client.from('sandbox_sync_runs').select('kind,status,completed_at,http_status,summary').order('completed_at',{ascending:false}).limit(12),client.from('sandbox_sync_catalog').select('product_id,checked_at,snapshot').order('checked_at',{ascending:false}).limit(100)]);
   if(controller.signal.aborted)return;
   if(a.error||b.error){setLogError('Unable to read background logs.');return;}
   setRuns(a.data||[]);setSnapshots(b.data||[]);setLogError('');
  }
  load();const t=setInterval(load,30000);return()=>{controller.abort();clearInterval(t)};
 },[token,tick]);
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
    if(offset)timer=setTimeout(scan,15000);
   }catch(e){if(!controller.signal.aborted)setError(e.message)}
   finally{running=false;if(!controller.signal.aborted)setBusy(false)}
  }
  setItems({});scan();return()=>{controller.abort();clearTimeout(timer)};
 },[token,tick]);
 return <section className="cj-variant-panel"><div className="panel-top"><h3>CJ catalog & background automation</h3><button type="button" className="btn secondary" disabled={busy} onClick={()=>setTick(x=>x+1)}>Check now</button></div><p>Sandbox only. Scheduled order reconciliation every five minutes; catalog checks rotate every thirty minutes. The actual checkout also verifies stock. Shared product listings and production prices are not changed.</p>{logError&&<p className="error">{logError}</p>}
 <h4>Background catalog snapshots</h4>{!snapshots.length&&<p>No saved background checks yet.</p>}{snapshots.map(({product_id,checked_at,snapshot:p})=><div key={product_id} className="cj-quote-result"><strong>{items[product_id]?.name||'Product '+product_id.slice(0,8)}</strong><div>{labels[p.status]||p.status} · {p.origin||'Unknown warehouse'}</div><div>CJ stock: {p.stock??'Unknown'} · Current item cost: {cash(p.latestCost)}</div><div>Reference freight to 40419: {cash(p.shipping)} · 2.5× landed test retail: {cash(p.recommended)}</div><small>Checked: {new Date(checked_at).toLocaleString()}</small></div>)}
 <h4>Recent automation runs</h4>{!runs.length&&<p>No completed scheduler runs recorded yet.</p>}{runs.map((r,i)=><div key={i} className="cj-quote-result"><strong>{r.kind==='catalog'?'Supplier check':'Order & email sync'} · {r.status}</strong><div>{new Date(r.completed_at).toLocaleString()} · HTTP {r.http_status??'No response'}</div>{r.kind==='orders'&&<div>Checked: {r.summary?.checked??0} · Emails accepted: {r.summary?.accepted??0} · Pending: {r.summary?.pending??0} · Errors: {r.summary?.errors??0}</div>}{r.kind==='catalog'&&<div>{labels[r.summary?.supplier_status]||r.summary?.supplier_status||'No product checked'}</div>}</div>)}
 <h4>Manual supplier check</h4>{busy&&<p>Checking supplier catalog…</p>}{error&&<p className="error" role="alert">{error}</p>}{Object.values(items).map(p=><div key={p.id} className="cj-quote-result"><strong>{p.name}</strong><div>{labels[p.status]||p.status} · {p.origin||'Unknown warehouse'}</div><div>Saved supplier cost: {cash(p.previousCost)} · Current: {cash(p.latestCost)}</div><div>Cost change: {cash(p.change)} · CJ warehouse stock: {p.stock??'Unknown'}</div><small>{new Date(p.checkedAt).toLocaleString()}</small></div>)}</section>;
}
