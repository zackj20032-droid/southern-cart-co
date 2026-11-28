import {Resend} from 'resend';
import {createHash} from 'node:crypto';
export async function recoverAbandoned(stripe,policy){
 const result={checked:0,sent:0,errors:0};
 if(!policy.auto_emails||!process.env.RESEND_API_KEY||!process.env.RESEND_TEST_TO||process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||''))return result;
 const created={gte:Math.floor(Date.now()/1000)-48*3600};
 const [expired,completed]=await Promise.all([stripe.checkout.sessions.list({status:'expired',created,limit:100}),stripe.checkout.sessions.list({status:'complete',created,limit:100})]);
 // Skip recovery when history is incomplete, or a later paid checkout exists for the owner.
 if(expired.has_more||completed.has_more)return result;
 const candidates=expired.data.filter(s=>s.livemode===false&&s.metadata?.kind==='cj_cart'&&s.metadata?.owner&&s.metadata?.recovery_opt_in==='true'&&s.payment_status==='unpaid'&&!s.metadata?.recovery_sent&&!completed.data.some(c=>c.livemode===false&&c.metadata?.owner===s.metadata.owner&&c.metadata?.kind==='cj_cart'&&c.payment_status==='paid'&&c.created>=s.created));
 const seen=new Set();
 for(const s of candidates){
  if(seen.has(s.metadata.owner)||result.checked>=2)continue;
  seen.add(s.metadata.owner);result.checked++;
  // An owner gets at most one reminder in the lookback window.
  if(expired.data.some(e=>e.metadata?.owner===s.metadata.owner&&e.metadata?.recovery_sent))continue;
  try{
   const fresh=await stripe.checkout.sessions.retrieve(s.id);
   if(fresh.livemode!==false||fresh.status!=='expired'||fresh.payment_status!=='unpaid'||fresh.metadata?.recovery_opt_in!=='true'||fresh.metadata?.recovery_sent)continue;
   const base=new URL(process.env.DOMAIN);
   if(base.protocol!=='https:')throw Error('Invalid store origin');
   const resend=new Resend(process.env.RESEND_API_KEY);
   const {data,error}=await resend.emails.send({from:'Southern Cart Co. <onboarding@resend.dev>',to:[process.env.RESEND_TEST_TO],subject:'[SANDBOX] You left something in your cart',text:'This is a test reminder only. Your opted-in sandbox checkout expired without payment. Visit '+base.origin+' to rebuild your cart and request updated pricing. No real order was placed.'},{idempotencyKey:'sc-recovery-'+createHash('sha256').update(fresh.id).digest('hex')});
   if(error||!data?.id)throw Error('Reminder not accepted');
   await stripe.checkout.sessions.update(fresh.id,{metadata:{recovery_sent:data.id}});
   result.sent++;
  }catch{result.errors++;}
 }
 return result;
}