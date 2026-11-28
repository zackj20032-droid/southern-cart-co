import {requireAdminSession,fail} from './_lib/admin.js';
import {cj,parseVariants,money} from './_lib/cj.js';
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true')return res.status(503).json({error:'Catalog monitor sandbox disabled'});
 if(req.method!=='GET')return res.status(405).json({error:'GET required'});
 try{
  const {client}=await requireAdminSession(req);
  const offset=Number(req.query.offset||0);
  if(!Number.isSafeInteger(offset)||offset<0||offset>100000)return res.status(400).json({error:'Invalid page'});
  const {data:products,error}=await client.from('products').select('id,name,price').eq('active',true).order('id').range(offset,offset+1);
  if(error)throw error;
  if(!products.length)return res.status(200).json({items:[],nextOffset:0});
  const {data:details,error:de}=await client.from('product_supplier_details').select('product_id,pid,vid,origin,cost').in('product_id',products.map(p=>p.id));
  if(de)throw de;
  const results=[];
  for(const p of products){
   const d=details.find(x=>x.product_id===p.id);
   const base={id:p.id,name:p.name,retail:Number(p.price),origin:d?.origin||null,previousCost:d?.cost==null?null:Number(d.cost),checkedAt:new Date().toISOString()};
   if(!d?.pid||!d?.vid||!['US','CN'].includes(d.origin)){results.push({...base,status:'not_mapped'});continue}
   try{
    const vs=parseVariants(await cj('/product/variant/query',{pid:d.pid}));
    const v=vs.find(x=>x.vid===d.vid);
    if(!v){results.push({...base,status:'variant_unavailable'});continue}
    const latestCost=v.cost;
    let stock=null;
    try{
     const a=await cj('/product/stock/queryByVid',{vid:d.vid});
     const rows=Array.isArray(a)?a.filter(x=>x.countryCode===d.origin&&x.cjInventoryNum!=null&&Number.isFinite(Number(x.cjInventoryNum))):[];
     if(rows.length)stock=rows.reduce((n,x)=>n+Number(x.cjInventoryNum),0);
    }catch{}
    const change=base.previousCost===null?null:money(latestCost-base.previousCost);
    results.push({...base,latestCost,change,stock,status:stock===null?'stock_unknown':stock<=0?'out_of_stock':change!==null&&change>0?'cost_increased':'available'});
   }catch{results.push({...base,status:'check_failed'})}
  }
  return res.status(200).json({items:results,nextOffset:products.length===2?offset+2:0});
 }catch(e){return fail(res,e)}
}
