import {requireAdminSession,fail} from './_lib/admin.js';
import {cj} from './_lib/cj.js';

function imageUrl(value){
 if(typeof value!=='string')return null;
 try{const u=new URL(value.startsWith('//')?'https:'+value:value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null}catch{return null}
}
function imageList(...values){
 const urls=[];
 for(const value of values.flat(Infinity)){
  if(typeof value!=='string')continue;
  const u=imageUrl(value.trim());if(u&&!urls.includes(u))urls.push(u);
 }
 return urls.slice(0,60);
}
const decode=s=>s.replace(/&(?:nbsp|amp|quot|apos|lt|gt|#39|#\d+|#x[0-9a-f]+);/gi,m=>{
 const table={'&nbsp;':' ','&amp;':'&','&quot;':'"','&apos;':"'",'&#39;':"'",'&lt;':'<','&gt;':'>'};
 if(table[m])return table[m];if(m.startsWith('&#')){let n=m[2].toLowerCase()==='x'?parseInt(m.slice(3,-1),16):parseInt(m.slice(2,-1),10);return n>0&&n<=0x10ffff?String.fromCodePoint(n):''}return m;
});
function plain(value){
 return decode(String(value||'').replace(/<(script|style|iframe|object)[^>]*>[\s\S]*?<\/\1\s*>/gi,'').replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr|table)>/gi,'\n').replace(/<[^>]*>/g,'')).replace(/[ \t]+/g,' ').replace(/\n\s*\n\s*\n/g,'\n\n').trim().slice(0,20000);
}
export default async function handler(req,res){
 if(req.method!=='GET')return res.status(405).json({error:'GET required'});
 res.setHeader('Cache-Control','no-store');
 try{
  await requireAdminSession(req);
  const pid=String(req.query.pid||'').trim(),vid=String(req.query.vid||'').trim();
  if(!/^[\w-]{8,200}$/.test(pid)||!/^[\w-]{8,200}$/.test(vid))return res.status(400).json({error:'Choose a product and variant'});
  const p=await cj('/product/query',{pid});
  if(!p||String(p.pid).toLowerCase()!==pid.toLowerCase())return res.status(502).json({error:'CJ did not return the requested product details'});
  const v=Array.isArray(p.variants)?p.variants.find(v=>String(v.vid).toLowerCase()===vid.toLowerCase()):null;
  const html=String(p.description||'');
  const embedded=[...html.matchAll(/<img\b[^>]*?\b(?:src|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)].map(m=>decode(m[1]||m[2]||m[3]||''));
  const images=imageList(v?.variantImage,p.bigImage,p.productImage,p.productImageSet||[],embedded);
  const specs=[];
  if(v?.variantKey)specs.push('Selected option: '+plain(v.variantKey));
  const materials=Array.isArray(p.materialNameEnSet)?p.materialNameEnSet.filter(Boolean).map(plain).join(', '):'';
  if(materials)specs.push('Materials: '+materials);
  if(p.productUnit)specs.push('Selling unit: '+plain(p.productUnit));
  if(v?.variantWeight&&Number(v.variantWeight)>0)specs.push('CJ listed variant weight: '+Number(v.variantWeight)+' g');
  if([v?.variantLength,v?.variantWidth,v?.variantHeight].every(n=>Number.isFinite(Number(n))&&Number(n)>0))specs.push('CJ listed variant dimensions: '+[v.variantLength,v.variantWidth,v.variantHeight].join(' × ')+' mm');
  const warnings=[];
  let inventory=null;
  try{
   const stock=await cj('/product/stock/queryByVid',{vid});
   if(Array.isArray(stock))inventory=stock.filter(x=>typeof x.countryCode==='string'&&x.totalInventoryNum!=null&&Number.isFinite(Number(x.totalInventoryNum))).map(x=>({country:x.countryCode,warehouse:plain(x.areaEn),total:Number(x.totalInventoryNum),cj:x.cjInventoryNum!=null&&Number.isFinite(Number(x.cjInventoryNum))?Number(x.cjInventoryNum):null,factory:x.factoryInventoryNum!=null&&Number.isFinite(Number(x.factoryInventoryNum))?Number(x.factoryInventoryNum):null}));
   else warnings.push('Inventory response unavailable.');
  }catch{warnings.push('CJ inventory could not be checked.')}
  if(/size|clothing|apparel|shoe|footwear/i.test(String(p.productKeyEn||'')+' '+String(p.categoryName||''))){
   try{
    const chart=await cj('/product/sizeChart/query',{pid});
    if(chart?.configured&&Array.isArray(chart.chartData)){
     const lines=chart.chartData.slice(0,100).map(row=>{
      const areas=(Array.isArray(row.areaValues)?row.areaValues:[]).filter(a=>a.value).map(a=>plain(a.country)+': '+plain(a.value));
      const measurements=(Array.isArray(row.paramValues)?row.paramValues:[]).filter(m=>m.main||m.sub).map(m=>{
       const units=m.unitCode==='g'?['g','lb']:!m.unitCode?['cm','in']:['',''];
       return plain(m.paramName)+': '+[m.main?plain(m.main)+(units[0]?' '+units[0]:''):'',m.sub&&units[1]?plain(m.sub)+' '+units[1]:''].filter(Boolean).join(' / ');
      });
      return [plain(row.baseValue),...areas,...measurements].filter(Boolean).join(' | ');
     }).filter(Boolean);
     if(lines.length)specs.push('CJ size guide:\n'+lines.join('\n'));
    }
   }catch{warnings.push('Structured size chart unavailable; any size chart photos supplied by CJ are retained.')}
  }
  return res.status(200).json({name:plain(p.productNameEn),description:plain(html),specifications:specs,images,category:plain(p.categoryName),variantLabel:plain(v?.variantKey),inventory,warnings,checkedAt:new Date().toISOString()});
 }catch(e){return fail(res,e)}
}
