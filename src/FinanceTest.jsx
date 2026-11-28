import React,{useEffect,useState} from 'react';
const cash=n=>Number.isSafeInteger(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100):'Not verified';
const date=n=>n?new Date(n*1000).toLocaleDateString():'Unknown';
const label=s=>String(s||'unknown').replaceAll('_',' ');
function Metric({name,value,help}){return <div><small>{name}</small><strong>{value}</strong>{help&&<small>{help}</small>}</div>}
export default function FinanceTest({token}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[tick,setTick]=useState(0);
 useEffect(()=>{
  if(!token){setData(null);return;}
  const ctl=new AbortController();let running=false;
  async function load(){
   if(running)return;running=true;setBusy(true);
   try{
    const r=await fetch('/api/finance-test',{headers:{Authorization:'Bearer '+token},signal:ctl.signal,cache:'no-store'});
    const j=await r.json();if(!r.ok)throw Error(j.error||'Financial verification failed');
    if(!ctl.signal.aborted){setData(j);setError('')}
   }catch(e){if(!ctl.signal.aborted){setData(null);setError(e.message)}}
   finally{running=false;if(!ctl.signal.aborted)setBusy(false)}
  }
  load();const t=setInterval(load,60000);return()=>{ctl.abort();clearInterval(t)};
 },[token,tick]);
 const s=data?.summary;
 return <section className="cj-variant-panel" aria-label="Sandbox financial management">
 <div className="panel-top"><h3>Financial management — sandbox</h3><button type="button" className="btn secondary" onClick={()=>setTick(x=>x+1)} disabled={busy}>{busy?'Checking…':'Refresh finances'}</button></div>
 <p>Read-only accounting and funding estimates from Stripe and saved CJ checkout quotes. No real customer payments, payouts or supplier purchases are initiated.</p>
 {error&&<p className="error" role="alert">{error}</p>}{!data&&!error&&<p>Retrieving sandbox transactions…</p>}
 {data&&<>
 <p className="subtle-info">{data.scope}. Updated {new Date(data.asOf).toLocaleString()}. {data.truncated?'Results are limited; totals are not complete account history.':''}</p>
 <h4>Stripe account balance</h4><div className="stat-grid"><Metric name="Available sandbox funds" value={cash(data.balance.available)}/><Metric name="Pending sandbox funds" value={cash(data.balance.pending)}/></div>
 <p className="notice">Account-wide sandbox balances include sample payments and other activity. Available balance is not a bank deposit, CJ wallet balance, or authorization to spend.</p>
 <h4>Recent cart financials</h4><div className="stat-grid">
 <Metric name="Gross collected (before refunds)" value={cash(s.gross)}/>
 <Metric name="Merchandise sales" value={cash(s.merchandise)}/>
 <Metric name="Shipping collected" value={cash(s.shipping)}/>
 <Metric name="Sales tax collected" value={cash(s.taxCollected)}/>
 <Metric name="Confirmed refunds" value={cash(s.refunds)}/>
 <Metric name="Pending refunds" value={cash(s.pendingRefunds)}/>
 <Metric name="Net Stripe fees" value={cash(s.fees)} help="Charge and confirmed refund fees"/>
 <Metric name="Net receipts after fees and refunds" value={cash(s.netReceipts)}/>
 <Metric name="Projected contribution (known-cost paid orders)" value={cash(s.projectedKnown)} help={s.projectedCount+' orders with complete estimates'}/>
 </div>
 <p className="subtle-info">Projected contribution excludes income taxes, operating costs, disputes, held orders and other expenses. It is not realized net profit. Refunds can leave unrecovered Stripe fees.</p>
 <h4>Supplier funding planner</h4><div className="stat-grid">
 <Metric name="Outstanding paid orders" value={s.outstandingCount}/>
 <Metric name="Known CJ funding required" value={cash(s.knownFunding)}/>
 <Metric name="Orders missing supplier estimate" value={s.unknownFunding}/>
 <Metric name="Orders needing review" value={s.unresolved}/>
 <Metric name="Estimated tax reserve" value={cash(s.taxReserve)} help="Full refund assumed to reverse tax; partial refunds not allocated"/>
 <Metric name={'Refund contingency ('+s.refundReservePct+'%)'} value={cash(s.contingency)} help="Configurable planning reserve, not money moved"/>
 <Metric name="Indicative spendable sandbox balance" value={cash(s.spendable)} help="After tracked tax and refund reserves"/>
 <Metric name="Indicative funding shortfall" value={cash(s.fundingGap)} help="Uses available sandbox balance less tracked tax, pending refunds and contingency"/>
 </div>
 <p className="notice">{s.unknownFunding||s.unresolved||data.truncated?'Funding total is incomplete. Resolve missing estimates, held payments and incomplete history before relying on it. ':'Funding calculation is a planning estimate only. '}No real supplier expenses have been incurred. Simulated delivery does not mean an order was actually purchased from CJ. Actual funding requires a verified payout or supplier payment method.</p>
 <h4>Per-order ledger</h4>{!data.rows.length&&<p>No paid sandbox cart orders found.</p>}
 {data.rows.map(o=><div className="cj-quote-result" key={o.ref}>
 <strong>Order {o.ref} — {label(o.status)}</strong><div>{date(o.created)} · Customer total {cash(o.gross)}</div>
 <div>Merchandise: {cash(o.merchandise)} · Shipping: {cash(o.shipping)} · Tax: {cash(o.tax)}</div>
 <div>Confirmed refunds: {cash(o.refunds)} · Pending: {cash(o.pendingRefunds)}</div>
 <div>Stripe net fees: {cash(o.fees)} · Net receipts: {cash(o.netReceipts)}</div>
 <div>Stripe balance: {label(o.balanceStatus)} · Available date: {date(o.availableOn)}</div>
 <div>Quoted CJ products: {cash(o.cjProducts)} · Quoted CJ freight: {cash(o.cjFreight)}</div>
 <small>{o.quoteAt?'Quote saved at '+new Date(o.quoteAt).toLocaleString():'Historical order — original supplier quote not recorded.'}</small>
 <div><b>Estimated outstanding funding: {cash(o.estimatedFunding)}</b></div>
 <div>Projected contribution: {cash(o.projectedContribution)}{o.hold?' · On hold / not eligible for fulfillment':''}</div>
 </div>)}
 </>}
 </section>;
}
