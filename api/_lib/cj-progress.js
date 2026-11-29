import {createHash} from 'node:crypto';
import {readDelivery} from './delivery-payload.js';
import {cj} from './cj.js';
export const fixedRecipient={shippingCustomerName:'Southern Cart Test',shippingPhone:'2125550100',shippingAddress:'350 5th Avenue',shippingAddress2:'',shippingCity:'New York',shippingProvince:'NY',shippingZip:'10118',shippingCountry:'United States',shippingCountryCode:'US'};
export function eligibleAddress(s){
 const d=readDelivery(s);if(!d.ok)return false;
 const a=d.address;
 return a.shippingCustomerName.toLowerCase()==='southern cart test'&&a.shippingPhone.replace(/^\+?1(?=\d{10}$)/,'')==='2125550100'&&a.shippingZip==='10118'&&a.shippingCity.toLowerCase()==='new york'&&['ny','new york'].includes(a.shippingProvince.toLowerCase())&&/^350 (5th|fifth) (ave\.?|avenue)$/i.test(a.shippingAddress)&&!a.shippingAddress2;
}
const statuses=['CREATED','IN_CART','UNPAID','PENDING','PROCESSING','UNSHIPPED','SHIPPED','DELIVERED','CANCELLED','CLOSED','TRASH'];
export function origins(s){const groups=Object.entries(s.metadata||{}).filter(([k])=>/^cart_\d+$/.test(k)).map(([,v])=>String(v).split(':')[4]);return groups.length&&groups.every(g=>['CN','US'].includes(g))?[...new Set(groups)].sort():[]}
export function snapshot(s,d,row){
 const ref='SC-'+createHash('sha256').update(s.id).digest('hex').slice(0,30)+'-'+row.origin;
 if(!origins(s).includes(row.origin)||row.reference!==ref||!d||![1,'1',true].includes(d.isSandbox)||d.orderNum!==ref||typeof d.orderId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(d.orderId)||(row.cj_order_id&&row.cj_order_id!==d.orderId&&(!/^SD[0-9]{8,40}$/.test(row.cj_order_id)||row.cj_order_id!==d.cjOrderCode)))return null;
 const status=d.orderStatus==='UNSHIPPED'&&['PENDING','PROCESSING'].includes(d.subStatus)?d.subStatus:statuses.includes(d.orderStatus)?d.orderStatus:'UNKNOWN';
 const tracking=typeof d.trackNumber==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(d.trackNumber)?d.trackNumber:null;
 return {status,tracking,checkedAt:Math.floor(Date.now()/1000)};
}
export async function saveSnapshot(stripe,s,origin,data){
 return stripe.checkout.sessions.update(s.id,{metadata:{['cj_status_'+origin]:JSON.stringify(data)}});
}
export function cjProgress(s){
 if(!eligibleAddress(s))return null;
 const groups=origins(s).map(origin=>{
  try{const v=JSON.parse(s.metadata?.['cj_status_'+origin]||'null');if(v&&[...statuses,'UNKNOWN'].includes(v.status)&&Number.isSafeInteger(v.checkedAt))return {origin,status:v.status,block:s.metadata?.['cj_block_'+origin]||null,tracking:typeof v.tracking==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v.tracking)?v.tracking:null,checkedAt:v.checkedAt,stale:!['DELIVERED','CANCELLED','CLOSED','TRASH'].includes(v.status)&&Date.now()/1000-v.checkedAt>1200};}catch{}
  return {origin,status:'AWAITING_VERIFICATION',tracking:null,checkedAt:null,stale:true};
 });
 let stage='awaiting',attention=groups.some(g=>g.block||g.stale||['CANCELLED','CLOSED','TRASH','UNKNOWN'].includes(g.status));
 if(groups.length&&!attention){
  if(groups.every(g=>g.status==='DELIVERED'))stage='delivered';
  else if(groups.every(g=>['SHIPPED','DELIVERED'].includes(g.status)&&g.tracking))stage='shipped';
  else if(groups.every(g=>['PENDING','PROCESSING','UNSHIPPED','SHIPPED','DELIVERED'].includes(g.status)))stage='processing';
 }
 return {groups,stage,attention};
}

// The create response may use an SD sub-order code, while detail returns the internal ID.
// Only accept a response if its exact store reference, sandbox flag and recorded ID/code match.
export async function readVerifiedCjOrder(s,row){
 for(const id of [...new Set([row.cj_order_id,row.reference].filter(Boolean))]){
  try{const d=await cj('/shopping/order/getOrderDetail',{orderId:id});if(snapshot(s,d,row))return d;}catch(e){if(e.cjCode==='1600001'||/rate.limit/i.test(e.message||''))throw e;}
 }
 return null;
}
