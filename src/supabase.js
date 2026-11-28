import {createClient} from '@supabase/supabase-js';
const url=import.meta.env.VITE_SUPABASE_URL;
const anonKey=import.meta.env.VITE_SUPABASE_ANON_KEY;
const preferenceKey='sc-auth-preference';
const read=(store,key)=>{try{return window[store].getItem(key)}catch{return null}};
const write=(store,key,value)=>{try{window[store].setItem(key,value);return true}catch{return false}};
const remove=(store,key)=>{try{window[store].removeItem(key)}catch{}};
let mode=read('localStorage',preferenceKey)==='session'?'session':'remember';
const memory=new Map();
export const savedRememberMe=()=>read('localStorage',preferenceKey)==='remember';
export function setRememberMe(enabled){
 mode=enabled?'remember':'session';
 write('localStorage',preferenceKey,mode);
}
const authStorage={
 getItem(key){return memory.get(key)??read(mode==='remember'?'localStorage':'sessionStorage',key)},
 setItem(key,value){
  const target=mode==='remember'?'localStorage':'sessionStorage',other=mode==='remember'?'sessionStorage':'localStorage';
  remove(other,key);
  if(write(target,key,value))memory.delete(key);else memory.set(key,value);
 },
 removeItem(key){memory.delete(key);remove('localStorage',key);remove('sessionStorage',key)}
};
export const configured=Boolean(url&&anonKey);
export const supabase=configured?createClient(url,anonKey,{
 auth:{autoRefreshToken:true,persistSession:true,detectSessionInUrl:true,storage:authStorage}
}):null;
