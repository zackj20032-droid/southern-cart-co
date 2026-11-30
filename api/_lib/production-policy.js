// Production release policy. Sandbox settings are deliberately independent.
// No live payment or supplier mutation may be enabled by a client flag.
export const productionPolicy=Object.freeze({
 retailMultiplier:2.5,
 fundingMode:'prefunded_cj_wallet',
 shippingMode:'verified_international',
 returnWindowDays:30,
 fulfillmentMode:'automatic_with_holds',
 refundReservePercent:10
});
export function productionGate(env=process.env){
 // Hard release interlock: deliberately closed until a reviewed release changes it.
 return {allowed:false,reason:'Production commerce has not passed release review'};
}
export function requireProductionCommerce(env=process.env){
 const gate=productionGate(env);
 if(!gate.allowed)throw Object.assign(new Error(gate.reason),{status:503});
 return gate;
}
export function walletFundingCheck({availableCents,committedCents,costCents}={}){
 if(![availableCents,committedCents,costCents].every(x=>Number.isSafeInteger(x)&&x>=0)||costCents===0)return {ok:false,reason:'Wallet funding unverified'};
 return availableCents-committedCents>=costCents?{ok:true}:{ok:false,reason:'Insufficient uncommitted wallet balance'};
}
