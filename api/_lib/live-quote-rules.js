import {productionPolicy} from './production-policy.js';
const reject=message=>{throw Object.assign(new Error(message),{status:400})};
export function normalizeDestination(input,allowedCountries){
 if(!input||typeof input!=='object'||!Array.isArray(allowedCountries))reject('Shipping destination unavailable');
 const country=String(input.country||'').trim().toUpperCase();
 const postal=String(input.postal||'').trim().toUpperCase();
 if(!/^[A-Z]{2}$/.test(country)||!allowedCountries.includes(country))reject('Destination is not verified for shipping');
 if(country==='US'&&!/^\d{5}(?:-\d{4})?$/.test(postal))reject('Invalid US ZIP');
 if(country!=='US'&&!/^[A-Z0-9][A-Z0-9 -]{0,15}$/.test(postal))reject('Postal code required for verified freight');
 return {country,postal:country==='US'?postal.slice(0,5):postal};
}
export function normalizeCart(items){
 if(!Array.isArray(items)||items.length<1||items.length>20)reject('Cart must contain 1–20 lines');
 const seen=new Set();
 return items.map(x=>{
 if(!x||typeof x.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x.id)||!Number.isInteger(x.qty)||x.qty<1||x.qty>20)reject('Invalid cart line');
 const id=x.id.toLowerCase();if(seen.has(id))reject('Duplicate cart line');seen.add(id);return {id,qty:x.qty};
 });
}
export function retailCents(productCents,referenceFreightCents){
 if(![productCents,referenceFreightCents].every(x=>Number.isSafeInteger(x)&&x>0&&x<=100000000))reject('Invalid landed cost');
 return Math.round((productCents+referenceFreightCents)*productionPolicy.retailMultiplier);
}
export function marginCheck({subtotalCents,shippingCents,taxCents,totalCents,supplierCents,processorFeeCents,discountCents=0}={}){
 const nums=[subtotalCents,shippingCents,taxCents,totalCents,supplierCents,processorFeeCents,discountCents];
 if(!nums.every(x=>Number.isSafeInteger(x)&&x>=0&&x<=100000000)||supplierCents===0||discountCents>subtotalCents||totalCents!==subtotalCents-discountCents+shippingCents+taxCents)return {ok:false,reason:'Unverified financial totals'};
 const reserveCents=Math.ceil(totalCents*productionPolicy.refundReservePercent/100);
 const contributionCents=totalCents-taxCents-supplierCents-processorFeeCents-reserveCents;
 return {ok:contributionCents>0,contributionCents,reserveCents};
}
