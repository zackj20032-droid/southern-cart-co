// Secure CJ API client. Never import this module in src/browser code.
const BASE='https://developers.cjdropshipping.com/api2.0/v1';
let cache={token:null,until:0}, tokenPending=null, lastStart=0, queue=Promise.resolve();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function spaced(){const next=queue.then(async()=>{await delay(Math.max(0,lastStart+1100-Date.now()));lastStart=Date.now()});queue=next.catch(()=>{});return next;}
async function jsonFetch(url, options={}){
 await spaced();
 const ctrl=new AbortController(); const timeout=setTimeout(()=>ctrl.abort(),15000);
 try{
  const r=await fetch(url,{...options,signal:ctrl.signal});
  const data=await r.json().catch(()=>({}));
  if(!r.ok||data.result===false||data.success===false){
   console.warn('CJ API request failed',{endpoint:new URL(url).pathname,status:r.status,code:data.code,requestId:data.requestId});
   const limited=r.status===429||String(data.code)==='1600200';
   throw Object.assign(Error(limited?'CJ is rate-limiting requests. Please retry shortly.':'CJ request failed'+(data.code?' (code '+data.code+')':'')+'.'),{status:limited?429:502,cjRateLimited:limited,cjCode:String(data.code||'')});
  }
  return data.data;
 }finally{clearTimeout(timeout)}
}
async function retry(url,options){
 try{return await jsonFetch(url,options)}catch(e){if(!e.cjRateLimited)throw e;await delay(1500);return jsonFetch(url,options);}
}
async function token(){
 if(cache.token&&Date.now()<cache.until)return cache.token;
 if(tokenPending)return tokenPending;
 if(!process.env.CJ_API_KEY)throw Error('CJ_API_KEY is missing');
 tokenPending=(async()=>{
  const d=await retry(`${BASE}/authentication/getAccessToken`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apiKey:process.env.CJ_API_KEY})});
  if(!d?.accessToken)throw Error('CJ authentication returned no access token');
  const expiry=Date.parse(d.accessTokenExpiryDate||'');
  cache={token:d.accessToken,until:Math.min(Date.now()+24*60*60*1000,Number.isFinite(expiry)?expiry-60000:Date.now()+60*60*1000)};
  return cache.token;
 })();
 try{return await tokenPending}finally{tokenPending=null;}
}
export async function cj(path,params=null,body=null){
 const access=await token();let url=BASE+path;
 if(params)url+='?'+new URLSearchParams(params).toString();
 return retry(url,{method:body?'POST':'GET',headers:{'CJ-Access-Token':access,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
}
const price=x=>{if(x===null||x===undefined||x==='')return null;const n=Number(x);return Number.isFinite(n)&&n>0?n:null};
export const money=x=>Math.round(Number(x)*100)/100;
export function parseVariants(data){
 const arr=Array.isArray(data)?data:Array.isArray(data?.list)?data.list:Array.isArray(data?.variants)?data.variants:[];
 return arr.filter(v=>v&&typeof v==='object').map(v=>({vid:String(v.vid||v.id||''),sku:String(v.variantSku||''),label:String(v.variantKey||v.variantNameEn||v.variantSku||'Variant'),image:v.variantImage||'',cost:price(v.variantSellPrice),weight:Number(v.variantWeight)||null})).filter(v=>v.vid&&v.cost!==null);
}
export async function freight(items,zip,origin,destination='US'){
 if(!['CN','US'].includes(origin)||!(/^[A-Z]{2}$/).test(destination)||typeof zip!=='string'||!zip.trim()||zip.length>16||!Array.isArray(items)||!items.length||items.some(x=>!x.vid||!Number.isSafeInteger(x.qty)||x.qty<1))throw Error('Invalid freight request');
 const data=await cj('/logistic/freightCalculate',null,{
  startCountryCode:origin,endCountryCode:destination,zip,
  products:items.map(x=>({vid:x.vid,quantity:x.qty}))
 });
 if(!Array.isArray(data))throw Error('CJ did not return shipping methods');
 const methods=data.map(x=>({name:String(x.logisticName||''),price:price(x.totalPostageFee??x.logisticPrice),days:String(x.logisticAging||'')})).filter(x=>x.name&&x.price!==null).sort((a,b)=>a.price-b.price);
 if(!methods.length)throw Error('No verified CJ shipping method available for this cart');
 return methods;
}

// Only this method may submit CJ sandbox orders. Never retry a mutating request.
export async function createCjSandboxOrder(payload){
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')||payload?.isSandbox!==1||payload?.payType!==3||payload?.shippingCustomerName!=='Southern Cart Test'||payload?.shippingPhone!=='2125550100'||payload?.shippingZip!=='10118'||payload?.shippingAddress!=='350 5th Avenue'||payload?.shippingCity!=='New York'||payload?.shippingProvince!=='NY'||payload?.shippingAddress2!==''||payload?.email)throw Error('Sandbox order safety check failed');
 const access=await token();
 return jsonFetch(BASE+'/shopping/order/createOrderV2',{method:'POST',headers:{'CJ-Access-Token':access,'Content-Type':'application/json'},body:JSON.stringify(payload)});
}

// Sandbox-only mutation endpoints. Never call real CJ payment or fulfillment APIs.
export async function simulateCjSandboxStep(orderId,step){
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')||typeof orderId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(orderId))throw Error('Sandbox test safety check failed');
 const targets={processing:400,shipped:500,delivered:600};
 let path,body;
 if(step==='pay'){path='/shopping/sandbox/simulatePay';body={orderId};}
 else if(step==='tracking'){path='/shopping/sandbox/updateTrackNumber';body={orderId,trackNumber:'SC-TEST-'+orderId.slice(-24)};}
 else if(Object.hasOwn(targets,step)){path='/shopping/sandbox/updateStatus';body={orderId,targetStatus:targets[step]};}
 else throw Error('Unknown sandbox action');
 const access=await token();
 return jsonFetch(BASE+path,{method:'POST',headers:{'CJ-Access-Token':access,'Content-Type':'application/json'},body:JSON.stringify(body)});
}


// Prepare a single explicitly verified sandbox order for simulated payment.
// Never call balancePay, payBalance, or createOrder with payType=2.
export async function confirmCjSandboxOrder(d,reference){
 const valid=x=>[1,'1',true].includes(x?.isSandbox)&&x.orderNum===reference&&x.orderId===d.orderId&&x.cjOrderCode===d.cjOrderCode;
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')||!/^SC-[0-9a-f]{30}-(CN|US)$/.test(reference)||!valid(d)||!['CREATED','IN_CART'].includes(d.orderStatus)||!/^SD[0-9]{8,40}$/.test(d.cjOrderCode||'')||!/^[A-Za-z0-9_-]{1,200}$/.test(d.orderId||''))throw Error('Verified sandbox confirmation required');
 const access=await token(),headers={'CJ-Access-Token':access,'Content-Type':'application/json'};
 const post=(path,body)=>jsonFetch(BASE+path,{method:'POST',headers,body:JSON.stringify(body)});
 const read=async()=>{const x=await cj('/shopping/order/getOrderDetail',{orderId:d.orderId});if(!valid(x))throw Error('Sandbox order identity changed');return x;};
 const blocked=(phase,data)=>{const reasons=Array.isArray(data?.interceptOrders)?data.interceptOrders.flatMap(x=>Array.isArray(x.interceptReason)?x.interceptReason.map(r=>Number(r.interceptReasonCode)).filter(Number.isSafeInteger):[]):[];throw Object.assign(Error('CJ '+phase+' blocked'+(reasons.length?' (reason codes '+reasons.slice(0,8).join(', ')+')':'')+'.'),{cjPhase:phase,cjReasons:reasons.slice(0,8)});};
 let current=await read();
 if(current.orderStatus==='CREATED'){
  const added=await post('/shopping/order/addCart',{cjOrderIdList:[d.cjOrderCode]});
  current=await read();
  if(!['IN_CART','UNPAID'].includes(current.orderStatus))blocked('add to cart',added);
 }
 if(current.orderStatus==='UNPAID')return {status:'UNPAID'};
 if(current.orderStatus!=='IN_CART')throw Error('CJ cart status not verified');
 const result=await post('/shopping/order/addCartConfirm',{cjOrderIdList:[d.cjOrderCode]});
 current=await read();
 if(current.orderStatus==='UNPAID')return {status:'UNPAID'};
 if(result?.result!==0||result?.submitSuccess!==true||result?.interceptOrders?.length||result?.unMatchOrderCodes?.length||result?.unMatchProductCodes?.length)blocked('cart confirmation',result);
 const parent=result.shipmentsId;
 if(typeof parent!=='string'||!/^CJ[0-9]{8,40}$/.test(parent)||current.cjOrderId!==parent)throw Object.assign(Error('CJ did not verify a payment preparation reference for this sandbox order.'),{cjPhase:'parent verification'});
 // Generate payment information only, never deduct balance or initiate a real payment.
 const prepared=await post('/shopping/order/saveGenerateParentOrder',{shipmentOrderId:parent});
 if(prepared?.result!==0||prepared?.submitSuccess!==true||prepared?.interceptOrders?.length||prepared?.unMatchOrderCodes?.length||prepared?.unMatchProductCodes?.length)blocked('payment preparation',prepared);
 current=await read();
 if(current.orderStatus!=='UNPAID')throw Object.assign(Error('CJ payment preparation is not yet confirmed.'),{cjPhase:'payment preparation'});
 return {status:'UNPAID'};
}
