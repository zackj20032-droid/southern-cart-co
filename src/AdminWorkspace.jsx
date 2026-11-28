import React,{useState} from 'react';
import {LayoutDashboard,Package,Boxes,Truck,BarChart3,Ticket,Settings,Tag,Search,ChevronDown,ChevronRight,ArrowUpRight,RefreshCw,LogOut,ShieldCheck,ShoppingBag,Menu,X} from 'lucide-react';
const groups=[
 {label:'Overview',icon:LayoutDashboard,items:[['overview','Business overview','Quick stats and shortcuts']]},
 {label:'Catalog & inventory',icon:Boxes,items:[['inventory','Product inventory','Manage published products and drafts'],['supplier','CJ product finder','Search and import supplier products'],['monitor','Inventory & pricing monitor','Verified CJ stock and cost changes',true]]},
 {label:'Orders & fulfillment',icon:Truck,items:[['fulfillment','Order control center','Payments, fulfillment, refunds and tracking',true]]},
 {label:'Finance',icon:BarChart3,items:[['finance','Revenue & taxes','Revenue, fees, reserves and tax estimates']]},
 {label:'Marketing',icon:Tag,items:[['promotions','Discount codes','Create and manage promotional codes',true]]},
 {label:'Customer support',icon:Ticket,items:[['support','Support tickets','Manage customer requests']]},
 {label:'Business settings',icon:Settings,items:[['settings','Automation & controls','Funding, notifications, pricing and audit history',true]]}
];
export default function AdminWorkspace({section,onSection,preview,user,onRefresh,onExit,onLogout,children,products,tickets,orderCount}){
 const visible=groups.map(g=>({...g,items:g.items.filter(i=>!i[3]||preview)})).filter(g=>g.items.length);
 const group=visible.find(g=>g.items.some(i=>i[0]===section))||visible[0],item=group.items.find(i=>i[0]===section)||group.items[0];
 const [mobileOpen,setMobileOpen]=useState(false);
 const [expanded,setExpanded]=useState(group.label);
 function choose(id){onSection(id);setMobileOpen(false)}
 const stats=[['Published products',products.filter(p=>p.active).length,Package,'inventory'],['Draft products',products.filter(p=>!p.active).length,Boxes,'inventory'],['Open support tickets',tickets.filter(t=>!['closed','resolved'].includes(t.status)).length,Ticket,'support'],['Production order records',orderCount,ShoppingBag,'finance']];
 return <section className="sc-admin-workspace"><aside className="sc-admin-nav">
 <div className="sc-admin-brand"><div className="sc-admin-emblem">S<span>✦</span></div><div><b>SOUTHERN CART CO.</b><small>Management workspace</small></div><button className="sc-admin-menu" aria-label={mobileOpen?'Close admin navigation':'Open admin navigation'} aria-expanded={mobileOpen} onClick={()=>setMobileOpen(v=>!v)}>{mobileOpen?<X/>:<Menu/>}</button></div>
 <nav className={mobileOpen?'sc-admin-links open':'sc-admin-links'} aria-label="Admin categories"><span className="sc-nav-caption">WORKSPACE</span>{visible.map(g=>{const Icon=g.icon,active=g===group,open=expanded===g.label||active;return <div key={g.label} className="sc-nav-group"><button className={'sc-nav-parent '+(active?'active':'')} type="button" aria-expanded={g.items.length>1?open:undefined} onClick={()=>{setExpanded(g.label);if(g.items.length===1)choose(g.items[0][0]);else if(!active)choose(g.items[0][0]);}}><Icon size={19}/><span>{g.label}</span>{g.items.length>1?<ChevronDown size={15}/>:<ChevronRight size={15}/>}</button>{g.items.length>1&&open&&<div className="sc-nav-sub">{g.items.map(i=><button key={i[0]} className={section===i[0]?'active':''} aria-current={section===i[0]?'page':undefined} onClick={()=>choose(i[0])}>{i[1]}</button>)}</div>}</div>})}</nav>
 <div className="sc-admin-user"><div className="sc-user-avatar">{String(user?.email||'A').slice(0,1).toUpperCase()}</div><div><b>Administrator</b><small>{user?.email}</small></div></div><div className="sc-admin-exit"><button onClick={onExit}><ArrowUpRight size={17}/> Storefront</button><button onClick={onLogout}><LogOut size={17}/> Sign out</button></div></aside>
 <div className="sc-admin-content"><div className="sc-admin-top"><div><div className="sc-admin-crumb">Admin <ChevronRight size={14}/> {group.label}</div><h1>{item[1]}</h1><p>{item[2]}</p></div><button className="btn secondary" onClick={onRefresh}><RefreshCw size={16}/> Refresh</button></div>
 {group.items.length>1&&<div className="sc-section-tabs" aria-label={group.label+' tools'}>{group.items.map(i=><button key={i[0]} aria-current={section===i[0]?'page':undefined} className={section===i[0]?'active':''} onClick={()=>choose(i[0])}>{i[1]}</button>)}</div>}
 {preview&&<div className="sc-admin-status"><ShieldCheck size={17}/> Sandbox workspace <span>Real supplier payments & checkout locked</span></div>}
 {section==='overview'?<><div className="sc-admin-stats">{stats.map(([label,num,Icon,id])=><button key={label} onClick={()=>choose(id)}><div className="sc-stat-icon"><Icon size={20}/></div><small>{label}</small><strong>{num}</strong></button>)}</div><div className="sc-admin-overview"><h2>Manage your business</h2><p>Choose a category to open its tools. Only the selected section appears.</p><div className="sc-admin-tiles">{visible.filter(g=>g.label!=='Overview').map(g=>{const Icon=g.icon;return <button key={g.label} onClick={()=>{setExpanded(g.label);choose(g.items[0][0])}}><Icon size={24}/><div><strong>{g.label}</strong><small>{g.items.map(i=>i[1]).join(' · ')}</small></div><ChevronRight size={18}/></button>})}</div></div></>:<div className="sc-admin-panel" key={section}>{children}</div>}</div></section>
}
