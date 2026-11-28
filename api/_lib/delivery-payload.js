import {createHash} from 'node:crypto';
// Map Stripe's completed delivery details to the CJ createOrderV2 shape.
// No network or payment operations. Do not persist or log recipient data.
export function readDelivery(s){
 const fail=reason=>({ok:false,reason});
 if(s.livemode!==false||s.metadata?.kind!=='cj_cart'||s.status!=='complete'||s.payment_status!=='paid')return fail('Verified paid sandbox checkout required');
 const details=s.collected_information?.shipping_details||s.shipping_details;
 const a=details?.address;
 const clean=(x,max)=>typeof x==='string'&&x.trim().length>0&&x.trim().length<=max&&!/[\x00-\x1f\x7f]/.test(x)?x.trim():null;
 const name=clean(details?.name,50),line1=clean(a?.line1,500),line2=a?.line2?clean(a.line2,500):'';
 const city=clean(a?.city,50),state=clean(a?.state,50),zip=clean(a?.postal_code,20);
 const phoneRaw=s.customer_details?.phone;
 const phone=typeof phoneRaw==='string'?phoneRaw.replace(/[\s().-]/g,''):'';
 if(a?.country!=='US'||!name||!line1||line2===null||!city||!state||!zip||!/^\d{5}(-\d{4})?$/.test(zip))return fail('Recipient delivery address incomplete or invalid');
 if(zip.slice(0,5)!==s.metadata?.zip)return fail('Delivery ZIP differs from verified quote');
 if(!/^\+?[0-9]{10,15}$/.test(phone))return fail('Recipient phone number missing or invalid');
 return {ok:true,address:{shippingCustomerName:name,shippingCountryCode:'US',shippingCountry:'United States',shippingProvince:state,shippingCity:city,shippingZip:zip,shippingAddress:line1,shippingAddress2:line2,shippingPhone:phone}};
}
export function buildDeliveryPayloads(s,check){
 const delivery=readDelivery(s);
 if(!delivery.ok)return delivery;
 if(!check?.ok||!Array.isArray(check.groups)||!check.groups.length)return {ok:false,reason:'Current logistics options unverified'};
 const orders=[];
 const ref=createHash('sha256').update(s.id).digest('hex').slice(0,30);
 for(const group of check.groups){
  if(!['CN','US'].includes(group.origin)||typeof group.logisticName!=='string'||!group.logisticName.trim()||group.logisticName.length>50||!Array.isArray(group.items)||!group.items.length||group.items.some(i=>typeof i.vid!=='string'||!i.vid||!Number.isSafeInteger(i.qty)||i.qty<1))return {ok:false,reason:'Supplier shipping group invalid'};
  orders.push({orderNumber:'SC-'+ref+'-'+group.origin,...delivery.address,fromCountryCode:group.origin,logisticName:group.logisticName,orderFlow:1,payType:3,isSandbox:1,products:group.items.map(i=>({vid:i.vid,quantity:i.qty}))});
 }
 return {ok:true,orders};
}
