// ZyroNett India API (tables prefixed in_, separate from Global) - Cloudflare Pages Function with D1 binding DB
const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type,mcp-protocol-version,mcp-session-id","access-control-allow-methods":"GET,POST,PUT,DELETE,OPTIONS"}});
async function hash(p,salt){const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(p),"PBKDF2",false,["deriveBits"]);const b=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:new TextEncoder().encode(salt),iterations:100000},k,256);return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")}
const rnd=n=>[...crypto.getRandomValues(new Uint8Array(n))].map(x=>x.toString(16).padStart(2,"0")).join("");
let READY=false;
async function init(db,env){
  if(READY)return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS in_users(username TEXT PRIMARY KEY,name TEXT,role TEXT,salt TEXT,hash TEXT,created INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS in_sessions(token TEXT PRIMARY KEY,username TEXT,created INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS in_leads(id TEXT PRIMARY KEY,data TEXT,updated INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS in_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT,name TEXT,text TEXT,ts INTEGER)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_in_messages_ts ON in_messages(ts)"),
    db.prepare("CREATE TABLE IF NOT EXISTS in_events(id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT,name TEXT,lead_id TEXT,lead TEXT,action TEXT,old_stage TEXT,new_stage TEXT,count INTEGER,ts INTEGER)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_in_events_ts ON in_events(ts)")]);
  const c=await db.prepare("SELECT COUNT(*) n FROM in_users").first();
  if(!c.n){const s=rnd(8);await db.prepare("INSERT INTO in_users VALUES(?,?,?,?,?,?)").bind("admin","Zyro","admin",s,await hash(env.ADMIN_PASS||"zyronett123",s),Date.now()).run()}
  READY=true;
}
const DAY=864e5;
// occasional cleanup keeps D1 small: chat > 90 days, events > 30 days
async function cleanup(db){const n=Date.now();try{await db.batch([db.prepare("DELETE FROM in_messages WHERE ts<?").bind(n-90*DAY),db.prepare("DELETE FROM in_events WHERE ts<?").bind(n-30*DAY)])}catch(e){}}
// event row for lead activity (who, lead, old stage -> new stage)
function ev(db,me,a){return db.prepare("INSERT INTO in_events(user,name,lead_id,lead,action,old_stage,new_stage,count,ts) VALUES(?,?,?,?,?,?,?,?,?)").bind(me.username,me.name||me.username,a.id||"",String(a.lead||"").slice(0,200),a.action,a.from||"",a.to||"",a.count||0,Date.now())}
const MSGQ="SELECT id,user,name,text,ts FROM in_messages WHERE ts>? ORDER BY ts LIMIT 100";
const EVQ="SELECT id,user,name,lead_id,lead,action,old_stage,new_stage,count,ts FROM in_events WHERE ts>? ORDER BY ts LIMIT 100";
export async function onRequest({request,env,params,waitUntil}){
  if(request.method==="OPTIONS")return J({});
  const db=env.DB;if(!db)return J({error:"no db"},500);
  await init(db,env);
  const path=(params.path||[]);const r=path[0]||"",id=path[1];const m=request.method;
  if(r==="mcp"){let mb;if(m==="POST"){try{mb=await request.json()}catch(e){mb=undefined}}return handleMcp(request,env,db,mb,new URL(request.url))}
  let body={};if(m==="POST"||m==="PUT"){try{body=await request.json()}catch(e){}}
  if(m!=="GET"&&Math.random()<0.02){const p=cleanup(db);if(waitUntil)waitUntil(p);else await p}
  const url=new URL(request.url);const since=Math.max(0,parseInt(url.searchParams.get("since")||"0",10)||0);
  if(r==="login"&&m==="POST"){
    const u=await db.prepare("SELECT * FROM in_users WHERE username=?").bind(String(body.username||"").trim().toLowerCase()).first();
    if(!u||await hash(String(body.password||""),u.salt)!==u.hash)return J({error:"Galat username ya password"},401);
    const t=rnd(24);await db.prepare("INSERT INTO in_sessions VALUES(?,?,?)").bind(t,u.username,Date.now()).run();
    return J({token:t,user:{username:u.username,name:u.name,role:u.role}});
  }
  const tok=(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
  const me=tok?await db.prepare("SELECT u.username,u.name,u.role,u.salt,u.hash FROM in_sessions s JOIN in_users u ON u.username=s.username WHERE s.token=?").bind(tok).first():null;
  if(!me)return J({error:"login required"},401);
  const pub={username:me.username,name:me.name,role:me.role};
  if(r==="me")return J({user:pub});
  if(r==="logout"){await db.prepare("DELETE FROM in_sessions WHERE token=?").bind(tok).run();return J({ok:true})}
  if(r==="password"&&m==="POST"){
    if(await hash(String(body.old||""),me.salt)!==me.hash)return J({error:"Purana password galat hai"},400);
    if(String(body.new||"").length<6)return J({error:"Kam se kam 6 characters"},400);
    const s=rnd(8);await db.prepare("UPDATE in_users SET salt=?,hash=? WHERE username=?").bind(s,await hash(body.new,s),me.username).run();return J({ok:true});
  }
  if(r==="leads"){
    if(m==="GET"&&!id){const rs=await db.prepare("SELECT data FROM in_leads ORDER BY updated DESC").all();return J({leads:rs.results.map(x=>JSON.parse(x.data))})}
    if(id==="bulk"&&m==="POST"){const L=(body.leads||[]).filter(l=>l&&l.id);const now=Date.now();
      for(let i=0;i<L.length;i+=50){await db.batch(L.slice(i,i+50).map(l=>{l.createdBy=l.createdBy||me.username;l.updatedBy=me.username;l.updatedByName=me.name||me.username;l.updated=l.updated||now;return db.prepare("INSERT OR REPLACE INTO in_leads VALUES(?,?,?)").bind(String(l.id),JSON.stringify(l),l.updated)}))}
      if(L.length===1)await ev(db,me,{action:"created",id:L[0].id,lead:L[0].name,to:L[0].stage||"new"}).run();
      else if(L.length>1)await ev(db,me,{action:"bulk",count:L.length}).run();
      return J({ok:true,count:L.length})}
    if(id&&m==="PUT"){const l=body||{};l.id=id;const old=await db.prepare("SELECT data FROM in_leads WHERE id=?").bind(id).first();
      l.createdBy=old?(JSON.parse(old.data).createdBy||me.username):(l.createdBy||me.username);l.updatedBy=me.username;l.updatedByName=me.name||me.username;l.updated=Date.now();
      const ops=[db.prepare("INSERT OR REPLACE INTO in_leads VALUES(?,?,?)").bind(id,JSON.stringify(l),l.updated)];
      if(!old)ops.push(ev(db,me,{action:"created",id,lead:l.name,to:l.stage||"new"}));
      else{const os=JSON.parse(old.data).stage||"new",ns=l.stage||"new";if(os!==ns)ops.push(ev(db,me,{action:"stage",id,lead:l.name,from:os,to:ns}))}
      await db.batch(ops);return J({ok:true,lead:l})}
    if(id&&m==="DELETE"){const old=await db.prepare("SELECT data FROM in_leads WHERE id=?").bind(id).first();
      const ops=[db.prepare("DELETE FROM in_leads WHERE id=?").bind(id)];
      if(old){let d={};try{d=JSON.parse(old.data)}catch(e){}ops.push(ev(db,me,{action:"deleted",id,lead:d.name,from:d.stage||""}))}
      await db.batch(ops);return J({ok:true})}
  }
  if(r==="chat"){
    if(m==="GET"){
      if(since){const rs=await db.prepare(MSGQ).bind(since).all();return J({messages:rs.results,now:Date.now()})}
      const rs=await db.prepare("SELECT id,user,name,text,ts FROM in_messages ORDER BY ts DESC LIMIT 50").all();return J({messages:rs.results.reverse(),now:Date.now()})}
    if(m==="POST"){const t=String(body.text||"").trim().slice(0,1000);if(!t)return J({error:"Message khaali hai"},400);
      const ts=Date.now(),nm=me.name||me.username;
      const res=await db.prepare("INSERT INTO in_messages(user,name,text,ts) VALUES(?,?,?,?)").bind(me.username,nm,t,ts).run();
      return J({ok:true,message:{id:res.meta&&res.meta.last_row_id,user:me.username,name:nm,text:t,ts}})}
  }
  // admin (or the sender) can delete a chat message; admin can delete an activity event
  if(r==="chat"&&m==="DELETE"&&id){const row=await db.prepare("SELECT user FROM in_messages WHERE id=?").bind(id).first();
    if(!row)return J({ok:true});if(me.role!=="admin"&&row.user!==me.username)return J({error:"Sirf admin ya bhejne wala"},403);
    await db.prepare("DELETE FROM in_messages WHERE id=?").bind(id).run();return J({ok:true})}
  if(r==="events"&&m==="DELETE"&&id){if(me.role!=="admin")return J({error:"Sirf admin"},403);
    await db.prepare("DELETE FROM in_events WHERE id=?").bind(id).run();return J({ok:true})}
  if(r==="events"&&m==="GET"){
    if(!since){const rs=await db.prepare("SELECT id,user,name,lead_id,lead,action,old_stage,new_stage,count,ts FROM in_events ORDER BY ts DESC LIMIT 30").all();return J({events:rs.results.reverse(),now:Date.now()})}
    const rs=await db.prepare(EVQ).bind(since).all();return J({events:rs.results,now:Date.now()})}
  // combined poll for the app + background job; without since it only returns the cursor
  if(r==="updates"&&m==="GET"){
    const now=Date.now();if(!since)return J({messages:[],events:[],now});
    const [a,b]=await db.batch([db.prepare(MSGQ).bind(since),db.prepare(EVQ).bind(since)]);
    return J({messages:a.results,events:b.results,now});
  }
  if(r==="users"){
    if(me.role!=="admin")return J({error:"Sirf admin"},403);
    if(m==="GET"){const rs=await db.prepare("SELECT username,name,role FROM in_users ORDER BY created").all();return J({users:rs.results})}
    if(m==="POST"){const u=String(body.username||"").trim().toLowerCase();if(!/^[a-z0-9._-]{3,30}$/.test(u))return J({error:"Username 3-30 letters/numbers"},400);
      if(String(body.password||"").length<6)return J({error:"Password kam se kam 6 characters"},400);
      if(await db.prepare("SELECT 1 FROM in_users WHERE username=?").bind(u).first())return J({error:"Username pehle se hai"},400);
      const s=rnd(8);await db.prepare("INSERT INTO in_users VALUES(?,?,?,?,?,?)").bind(u,String(body.name||u),body.role==="admin"?"admin":"member",s,await hash(body.password,s),Date.now()).run();return J({ok:true})}
    if(m==="DELETE"&&id){if(id===me.username)return J({error:"Khud ko delete nahi kar sakte"},400);
      await db.batch([db.prepare("DELETE FROM in_users WHERE username=?").bind(id),db.prepare("DELETE FROM in_sessions WHERE username=?").bind(id)]);return J({ok:true})}
  }
  return J({error:"not found"},404);
}

// ===== MCP server (Streamable HTTP, JSON-RPC 2.0) at /api/mcp =====
// Auth: env.MCP_TOKEN via "Authorization: Bearer <token>" or "?key=<token>". No delete tool by design.
// v2 (app v3): owners (assigned_to/assigned_name), Hot handoff, team, batch assign, Meeting+Proposal pipeline value.
const APP={"p": "in_", "name": "India", "cur": "INR", "curLabel": "INR (₹)", "tz": false, "phoneEx": "+91 98765 43210", "valEx": "25000", "intro": "Lead pipeline for ZyroNett India (India team of the web agency selling websites to real-estate businesses)."};
const T_LEADS=APP.p+"leads",T_USERS=APP.p+"users";
const MCP_ME={username:"mcp",name:"AI (MCP)"};
const STG=[["new","New"],["contacted","Contacted"],["meeting","Meeting"],["proposal","Proposal"],["won","Won"],["lost","Lost"]];
const STL=Object.fromEntries(STG);
const STAGE_ENUM=STG.map(s=>s[1]);
const PIPE_STAGES=["meeting","proposal"]; // same as the app: pipeline value = Meeting + Proposal only
const TZP=[["971","Asia/Dubai"],["91","Asia/Kolkata"],["61","Australia/Sydney"],["65","Asia/Singapore"],["64","Pacific/Auckland"],["49","Europe/Berlin"],["44","Europe/London"],["33","Europe/Paris"],["1","America/New_York"]];
const normPhone=p=>String(p||"").replace(/\D/g,"").replace(/^00/,"");
function guessTz(ph){const raw=String(ph||"").trim(),d=normPhone(raw);if(!d)return "";if(!(/^(\+|00)/.test(raw)||d.length>10))return "";for(const t of TZP)if(d.indexOf(t[0])===0)return t[1];return ""}
function igHandle(s){s=String(s||"").trim();if(!s)return "";const m=s.match(/instagram\.com\/([A-Za-z0-9._]+)/i);if(m)return m[1];return s.replace(/^@/,"").replace(/[\/?].*$/,"")}
function stageId(s){if(s==null||s==="")return null;const v=String(s).trim().toLowerCase();return STL[v]?v:null}
function parseDate(s){s=String(s||"").trim();if(!s)return "";let m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);if(m)return m[1]+"-"+("0"+m[2]).slice(-2)+"-"+("0"+m[3]).slice(-2);return null}
function dayIn(tz){try{return new Intl.DateTimeFormat("en-CA",{timeZone:tz||"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())}catch(e){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())}}
// robust money parse: "$1,500", "₹ 25,000/-", "Rs. 25000", "USD 1500.50" -> number (first number after removing commas/spaces)
const numVal=v=>{if(v==null||v==="")return 0;if(typeof v==="number")return isFinite(v)?v:0;const m=String(v).replace(/[,\s\u00a0]/g,"").match(/\d+(?:\.\d+)?|\.\d+/);if(!m)return 0;const n=parseFloat(m[0]);return isFinite(n)?n:0};
const r2=n=>Math.round(n*100)/100;
const isOpen=l=>l.stage!=="won"&&l.stage!=="lost";
const toBool=v=>{if(typeof v==="boolean")return v;if(v==null||v==="")return null;const s=String(v).trim().toLowerCase();if(["true","1","yes","y","on","hot"].includes(s))return true;if(["false","0","no","n","off"].includes(s))return false;return null};
const sv=v=>v==null?"":String(v).trim();
const EXTRA=["city","rating","reviews","facebook","website","maps"];
function fixL(l){if(!Array.isArray(l.notes))l.notes=[];if(!STL[l.stage])l.stage="new";return l}
const iso=t=>t?new Date(t).toISOString():"";
function view(l,full){const o={id:l.id,name:l.name||"",business:l.business||"",stage:STL[l.stage]||"New",followUp:l.followUp||"",value:l.value||"",phone:l.phone||"",email:l.email||"",instagram:l.instagram||"",source:l.source||""};
  if(APP.tz)o.timezone=l.tz||"";
  o.city=l.city||"";o.assigned_to=l.assigned_to||"";o.assigned_name=l.assigned_to?(l.assigned_name||l.assigned_to):"";o.hot=!!l.hot;
  o.updated=iso(l.updated);o.updatedBy=l.updatedByName||l.updatedBy||"";
  const n=l.notes||[];
  if(full){o.address=l.address||"";for(const k of EXTRA)if(k!=="city")o[k]=l[k]==null?"":String(l[k]);o.hotBy=l.hot?(l.hotBy||""):"";o.hotAt=l.hot?iso(l.hotAt):"";
    o.created=iso(l.created);o.createdBy=l.createdBy||"";o.notes=n.map(x=>({text:x.text,at:iso(x.at),by:x.by||""}))}
  else o.lastNote=n.length?n[n.length-1].text:"";
  return o}
async function allLeads(db){const rs=await db.prepare("SELECT data FROM "+T_LEADS+" ORDER BY updated DESC").all();const out=[];for(const x of rs.results){try{out.push(fixL(JSON.parse(x.data)))}catch(e){}}return out}
async function oneLead(db,id){const r=await db.prepare("SELECT data FROM "+T_LEADS+" WHERE id=?").bind(String(id||"")).first();return r?fixL(JSON.parse(r.data)):null}
// team (no password hashes ever leave this function)
async function team(db){const rs=await db.prepare("SELECT username,name,role,created FROM "+T_USERS+" ORDER BY created").all();return (rs.results||[]).map(u=>({username:u.username,name:u.name||u.username,role:u.role==="admin"?"admin":"member",created:u.created||0}))}
const isUnassigned=v=>{const s=sv(v).toLowerCase();return s===""||s==="unassigned"||s==="none"||s==="-"};
async function resolveUser(db,v){const u=sv(v).toLowerCase().replace(/^@/,"");const T=await team(db);const hit=T.find(x=>x.username===u)||T.find(x=>(x.name||"").toLowerCase()===u);
  if(!hit)throw new ToolErr("Unknown user '"+v+"'. Team usernames: "+T.map(x=>x.username).join(", ")+" (or 'unassigned').");return hit}
// apply owner change to a lead; returns true when it changed. Logs a note like the app does (not for brand-new leads).
function setOwner(l,u,now,by,isNew,tag){const prev=l.assigned_to||"",nu=u?u.username:"";if(prev===nu)return false;
  l.assigned_to=nu;l.assigned_name=u?(u.name||u.username):"";if(!isNew)l.notes.push({text:nu?"Assigned to "+l.assigned_name+(tag||""):"Unassigned",at:now,by});return true}
function setHot(l,h,now,by){if(!!l.hot===h)return false;l.hot=h;if(h){l.hotBy=MCP_ME.username;l.hotAt=now;l.notes.push({text:"Marked Hot (for Saif)",at:now,by})}else l.notes.push({text:"Hot tag removed",at:now,by});return true}
function setExtras(l,a,changed){for(const k of EXTRA)if(a[k]!==undefined&&a[k]!==null){let v=sv(a[k]);if(k==="reviews")v=v.replace(/[^\d]/g,"");if(k==="rating"&&v&&!isFinite(parseFloat(v.replace(",","."))))throw new ToolErr("rating must be a number, e.g. 4.6");if((l[k]||"")!==v){l[k]=v;if(changed)changed.push(k)}}}
const S=(props,req)=>({type:"object",properties:props,required:req||[],additionalProperties:false});
const str=d=>({type:"string",description:d});
const bool=d=>({type:"boolean",description:d});
const strNum=d=>({type:["string","number"],description:d});
const C=APP.cur;
const TZF=APP.tz?{timezone:str("IANA timezone of the lead, e.g. America/New_York. Auto-guessed from phone if omitted.")}:{};
const EXTRA_PROPS={city:str("City / town."),rating:strNum("Google rating, e.g. 4.6."),reviews:strNum("Number of Google reviews, e.g. 120."),facebook:str("Facebook page URL or handle."),website:str("Website URL."),maps:str("Google Maps link.")};
const OWNER_PROP=str("Owner: a team username (see list_team). In update_lead pass 'unassigned' or an empty string to remove the owner.");
const MCP_TOOLS=[
 {name:"search_leads",description:"Search ZyroNett "+APP.name+" leads (real-estate agency prospects) by text across name, business, phone, email, Instagram, source, city, owner and notes, optionally filtered by stage, owner (assigned_to) and Hot. Returns newest-updated first, each with owner (assigned_to/assigned_name), hot and city. Use an empty query to list leads.",
  inputSchema:S({query:str("Text to search for (case-insensitive). Optional."),stage:{type:"string",enum:STAGE_ENUM,description:"Only leads in this stage. Optional."},assigned_to:str("Only leads owned by this team username, or 'unassigned' for leads with no owner. Optional."),hot:bool("true = only Hot leads, false = only non-Hot leads. Optional."),limit:{type:"integer",minimum:1,maximum:200,description:"Max results (default 25)."}}),annotations:{readOnlyHint:true}},
 {name:"get_lead",description:"Get one lead by its id, with full contact details (address, city, rating, reviews, website, Facebook, Maps), owner, Hot status and the complete notes/history.",
  inputSchema:S({id:str("Lead id, e.g. as returned by search_leads.")},["id"]),annotations:{readOnlyHint:true}},
 {name:"list_followups_due",description:"List open leads (not Won/Lost) whose follow-up date is today or overdue, split into overdue and today, optionally only for one owner. 'Today' is computed in the given timezone (default Asia/Kolkata).",
  inputSchema:S({timezone:str("IANA timezone for 'today', default Asia/Kolkata."),include_upcoming_days:{type:"integer",minimum:0,maximum:30,description:"Also list follow-ups due within the next N days (default 0)."},assigned_to:str("Only leads owned by this username, or 'unassigned'. Optional.")}),annotations:{readOnlyHint:true}},
 {name:"add_lead",description:"Create a new lead in the ZyroNett "+APP.name+" pipeline. The team is notified like a lead added in the app. Check search_leads first to avoid duplicates. Leave assigned_to empty to keep it unassigned (batch_assign_new can split unassigned New leads later).",
  inputSchema:S(Object.assign({name:str("Contact person's name (required)."),business:str("Business / brokerage name."),phone:str("Phone with country code, e.g. "+APP.phoneEx+"."),email:str("Email address."),instagram:str("Instagram handle or profile URL."),source:str("Where the lead came from, e.g. Instagram, Referral, Cold email.")},TZF,{value:str("Budget / deal value in "+C+", e.g. "+APP.valEx+"."),stage:{type:"string",enum:STAGE_ENUM,description:"Pipeline stage (default New)."},followup_date:str("Next follow-up date, YYYY-MM-DD."),assigned_to:OWNER_PROP,hot:bool("Mark as Hot (handoff 'for Saif'). Default false.")},EXTRA_PROPS,{note:str("First note for the lead's history.")}),["name"])},
 {name:"update_lead",description:"Update an existing lead: stage, follow-up date, value, owner (assigned_to), Hot flag, contact/detail fields, and/or append a note. Only the fields you pass are changed; notes are appended, never replaced. Stage, owner and Hot changes are written to the lead's history like in the app, and stage changes notify the team. Pass followup_date as an empty string to clear it.",
  inputSchema:S(Object.assign({id:str("Lead id (required)."),stage:{type:"string",enum:STAGE_ENUM,description:"New pipeline stage."},followup_date:str("Next follow-up date YYYY-MM-DD, or empty string to clear."),note:str("Note to append to the lead's history."),value:str("Budget / deal value in "+C+"."),assigned_to:OWNER_PROP,hot:bool("true = mark Hot (for Saif), false = remove the Hot tag."),name:str("Contact name."),business:str("Business name."),phone:str("Phone."),email:str("Email."),instagram:str("Instagram handle or URL."),source:str("Lead source.")},APP.tz?{timezone:str("IANA timezone.")}:{},EXTRA_PROPS),["id"])},
 {name:"pipeline_summary",description:"Pipeline overview: lead count and deal value ("+C+") per stage; open pipeline value = Meeting + Proposal stages only (same as the app); Won value; counts of Hot, unassigned and unassigned-New leads; per-owner counts; follow-ups due today/overdue.",
  inputSchema:S({timezone:str("IANA timezone for due counts, default Asia/Kolkata.")}),annotations:{readOnlyHint:true}},
 {name:"list_team",description:"List the ZyroNett "+APP.name+" team: username, name and role (admin/member) with how many leads each owns. Use these usernames for assigned_to.",
  inputSchema:S({}),annotations:{readOnlyHint:true}},
 {name:"assign_lead",description:"Assign one lead to a team member (by username), or pass 'unassigned' to remove its owner. The change is written to the lead's history.",
  inputSchema:S({id:str("Lead id (required)."),username:str("Team username from list_team, or 'unassigned' (required).")},["id","username"])},
 {name:"batch_assign_new",description:"Split all unassigned leads in stage New round-robin among the non-admin team members (oldest lead first), like the app's admin '1-click batch assign'. PREVIEW by default (dry_run=true): returns the planned split and changes nothing. Call again with dry_run=false to apply.",
  inputSchema:S({dry_run:bool("Default true = preview only. Set false to actually assign.")})},
 {name:"list_hot_leads",description:"List leads marked Hot (handoff 'for Saif'), newest-marked first, with owner and who marked them. Open leads only unless include_closed is true.",
  inputSchema:S({include_closed:bool("Also include Won/Lost Hot leads (default false)."),limit:{type:"integer",minimum:1,maximum:200,description:"Max results (default 50)."}}),annotations:{readOnlyHint:true}}
];
class ToolErr extends Error{}
function stageArg(v){if(v==null||v==="")return null;const st=stageId(v);if(!st)throw new ToolErr("Unknown stage. Use one of: "+STAGE_ENUM.join(", "));return st}
async function ownerFilter(db,v){if(v==null||v==="")return null;if(isUnassigned(v))return "";return (await resolveUser(db,v)).username}
const ownerOk=(l,f)=>f===null||(f===""?!l.assigned_to:l.assigned_to===f);
const putLead=(db,l,t)=>db.prepare("INSERT OR REPLACE INTO "+T_LEADS+" VALUES(?,?,?)").bind(String(l.id),JSON.stringify(l),t);
async function callTool(db,name,a){
  a=a||{};
  if(name==="search_leads"){const st=stageArg(a.stage);const of=await ownerFilter(db,a.assigned_to);
    let hf=null;if(a.hot!==undefined&&a.hot!==null&&a.hot!==""){hf=toBool(a.hot);if(hf===null)throw new ToolErr("hot must be true or false")}
    const q=String(a.query||"").trim().toLowerCase();const lim=Math.min(200,Math.max(1,parseInt(a.limit,10)||25));
    const L=(await allLeads(db)).filter(l=>(!st||l.stage===st)&&ownerOk(l,of)&&(hf===null||!!l.hot===hf)&&(!q||[l.name,l.business,l.phone,normPhone(l.phone),l.email,l.instagram,l.source,l.address,l.city,l.assigned_to,l.assigned_name,(l.notes||[]).map(n=>n.text).join(" ")].join(" ").toLowerCase().includes(q)));
    return {total:L.length,returned:Math.min(lim,L.length),leads:L.slice(0,lim).map(l=>view(l))}}
  if(name==="get_lead"){const l=await oneLead(db,a.id);if(!l)throw new ToolErr("No lead with id "+a.id);return {lead:view(l,true)}}
  if(name==="list_followups_due"||name==="pipeline_summary"){const tz=a.timezone||"Asia/Kolkata";const td=dayIn(tz);const L=await allLeads(db);
    if(name==="pipeline_summary"){const by={};STG.forEach(s=>by[s[1]]={count:0,value:0});let ov=0,dt=0,hot=0,hotAll=0,un=0,unNew=0;const T=await team(db);const own={};
      T.forEach(u=>own[u.username]={name:u.name,role:u.role,leads:0,open:0,new:0,hot:0,pipelineValue:0});
      L.forEach(l=>{const v=numVal(l.value),b=by[STL[l.stage]];b.count++;b.value+=v;
        if(isOpen(l)&&l.followUp){if(l.followUp<td)ov++;else if(l.followUp===td)dt++}
        if(l.hot){hotAll++;if(isOpen(l))hot++}
        if(!l.assigned_to){un++;if(l.stage==="new")unNew++}
        else{const o=own[l.assigned_to]||(own[l.assigned_to]={name:l.assigned_name||l.assigned_to,role:"(not in team)",leads:0,open:0,new:0,hot:0,pipelineValue:0});o.leads++;if(isOpen(l))o.open++;if(l.stage==="new")o.new++;if(l.hot&&isOpen(l))o.hot++;if(PIPE_STAGES.includes(l.stage))o.pipelineValue+=v}});
      Object.values(by).forEach(b=>b.value=r2(b.value));Object.values(own).forEach(o=>o.pipelineValue=r2(o.pipelineValue));
      const open=L.filter(isOpen),pipe=L.filter(l=>PIPE_STAGES.includes(l.stage));
      return {today:td,timezone:tz,currency:C,stages:by,totalLeads:L.length,totalValue:r2(L.reduce((s,l)=>s+numVal(l.value),0)),openLeads:open.length,
        openPipelineValue:r2(pipe.reduce((s,l)=>s+numVal(l.value),0)),pipelineStages:["Meeting","Proposal"],pipelineLeads:pipe.length,wonValue:by.Won.value,
        hotLeads:hot,hotLeadsInclClosed:hotAll,unassignedLeads:un,unassignedNewLeads:unNew,byOwner:own,followupsOverdue:ov,followupsToday:dt}}
    const of=await ownerFilter(db,a.assigned_to);
    const up=Math.min(30,Math.max(0,parseInt(a.include_upcoming_days,10)||0));let lim="";if(up){const d=new Date(td+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+up);lim=d.toISOString().slice(0,10)}
    const o=L.filter(l=>isOpen(l)&&l.followUp&&ownerOk(l,of)).sort((x,y)=>x.followUp<y.followUp?-1:x.followUp>y.followUp?1:0);
    const r={today:td,timezone:tz,overdue:o.filter(l=>l.followUp<td).map(l=>view(l)),dueToday:o.filter(l=>l.followUp===td).map(l=>view(l))};if(up)r.upcoming=o.filter(l=>l.followUp>td&&l.followUp<=lim).map(l=>view(l));return r}
  if(name==="add_lead"){const nm=String(a.name||"").trim();if(!nm)throw new ToolErr("name is required");
    const st=stageArg(a.stage)||"new";
    const fu=parseDate(a.followup_date);if(fu===null)throw new ToolErr("followup_date must be YYYY-MM-DD");
    let hot=false;if(a.hot!==undefined&&a.hot!==null&&a.hot!==""){hot=toBool(a.hot);if(hot===null)throw new ToolErr("hot must be true or false")}
    const owner=(a.assigned_to==null||isUnassigned(a.assigned_to))?null:await resolveUser(db,a.assigned_to);
    const now=Date.now();const by=MCP_ME.name;
    const l={id:"l"+now.toString(36)+Math.random().toString(36).slice(2,6),created:now,updated:now,name:nm,business:sv(a.business),phone:sv(a.phone),email:sv(a.email),instagram:igHandle(a.instagram),address:"",source:sv(a.source),value:sv(a.value),stage:st,followUp:fu,notes:[],createdBy:MCP_ME.username,updatedBy:MCP_ME.username,updatedByName:by,assigned_to:""};
    if(APP.tz)l.tz=sv(a.timezone)||guessTz(l.phone)||"";if(st==="won")l.wonAt=now;
    setExtras(l,a,null);setOwner(l,owner,now,by,true);
    if(a.note&&String(a.note).trim())l.notes.push({text:String(a.note).trim(),at:now,by});
    if(hot)setHot(l,true,now,by);
    await db.batch([putLead(db,l,now),ev(db,MCP_ME,{action:"created",id:l.id,lead:l.name,to:st})]);
    return {ok:true,lead:view(l,true)}}
  if(name==="update_lead"||name==="assign_lead"){const l=await oneLead(db,a.id);if(!l)throw new ToolErr("No lead with id "+a.id);
    const now=Date.now(),by=MCP_ME.name,prev=l.stage;let changed=[];
    if(name==="assign_lead"){if(a.username==null)throw new ToolErr("username is required (or 'unassigned')");a={id:a.id,assigned_to:a.username}}
    if(a.assigned_to!==undefined&&a.assigned_to!==null){const u=isUnassigned(a.assigned_to)?null:await resolveUser(db,a.assigned_to);if(setOwner(l,u,now,by,false))changed.push("assigned_to")}
    if(name==="assign_lead"){if(!changed.length)return {ok:true,changed:[],message:"Lead already has that owner",lead:view(l)}}
    else{
    const st=stageArg(a.stage);if(st)l.stage=st;
    if(a.followup_date!==undefined&&a.followup_date!==null){const fu=parseDate(a.followup_date);if(fu===null)throw new ToolErr("followup_date must be YYYY-MM-DD or empty");l.followUp=fu;changed.push("followUp")}
    for(const k of ["name","business","phone","email","source","value"])if(a[k]!==undefined&&a[k]!==null){const v=sv(a[k]);if(k==="name"&&!v)throw new ToolErr("name cannot be empty");l[k]=v;changed.push(k)}
    if(a.instagram!==undefined&&a.instagram!==null){l.instagram=igHandle(a.instagram);changed.push("instagram")}
    if(APP.tz){if(a.timezone!==undefined&&a.timezone!==null){l.tz=sv(a.timezone);changed.push("timezone")}else if(a.phone!==undefined&&!l.tz)l.tz=guessTz(l.phone)||""}
    setExtras(l,a,changed);
    if(l.stage!==prev){changed.push("stage");if(l.stage==="won")l.wonAt=now;l.notes.push({text:"Stage: "+STL[prev]+" → "+STL[l.stage],at:now,by})}
    if(a.hot!==undefined&&a.hot!==null&&a.hot!==""){const h=toBool(a.hot);if(h===null)throw new ToolErr("hot must be true or false");if(setHot(l,h,now,by))changed.push("hot")}
    if(a.note&&String(a.note).trim()){l.notes.push({text:String(a.note).trim(),at:now,by});changed.push("note")}
    if(!changed.length)throw new ToolErr("Nothing to update: pass at least one field (or the values are unchanged)");}
    l.updated=now;l.updatedBy=MCP_ME.username;l.updatedByName=by;
    const ops=[putLead(db,l,now)];
    if(l.stage!==prev)ops.push(ev(db,MCP_ME,{action:"stage",id:l.id,lead:l.name,from:prev,to:l.stage}));
    await db.batch(ops);return {ok:true,changed,lead:name==="assign_lead"?view(l):view(l,true)}}
  if(name==="list_team"){const T=await team(db),L=await allLeads(db);const c={};L.forEach(l=>{if(l.assigned_to)c[l.assigned_to]=(c[l.assigned_to]||0)+1});
    return {team:T.map(u=>({username:u.username,name:u.name,role:u.role,leads:c[u.username]||0})),unassignedLeads:L.filter(l=>!l.assigned_to).length}}
  if(name==="batch_assign_new"){let dry=true;if(a.dry_run!==undefined&&a.dry_run!==null&&a.dry_run!==""){dry=toBool(a.dry_run);if(dry===null)throw new ToolErr("dry_run must be true or false")}
    const T=await team(db);const mem=T.filter(u=>u.role!=="admin");
    if(!mem.length)throw new ToolErr("No non-admin team members to assign to. Add members in the app first.");
    const un=(await allLeads(db)).filter(l=>l.stage==="new"&&!l.assigned_to).sort((x,y)=>(x.created||0)-(y.created||0));
    const plan={};mem.forEach(u=>plan[u.username]={name:u.name,count:0,leads:[]});
    un.forEach((l,i)=>{const p=plan[mem[i%mem.length].username];p.count++;p.leads.push({id:l.id,name:l.name||""})});
    const split=mem.map(u=>({username:u.username,name:u.name,count:plan[u.username].count,leads:plan[u.username].leads.slice(0,50)}));
    if(dry||!un.length)return {dry_run:dry,applied:false,unassignedNew:un.length,members:mem.length,split,message:un.length?"Preview only. Call batch_assign_new with dry_run=false to apply.":"No unassigned New leads."};
    const now=Date.now(),by=MCP_ME.name;un.forEach((l,i)=>{setOwner(l,mem[i%mem.length],now,by,false," (batch)");l.updated=now;l.updatedBy=MCP_ME.username;l.updatedByName=by});
    const ops=un.map(l=>putLead(db,l,now));if(un.length>1)ops.push(ev(db,MCP_ME,{action:"bulk",count:un.length})); // same event the app's bulk sync logs
    for(let i=0;i<ops.length;i+=50)await db.batch(ops.slice(i,i+50));
    return {dry_run:false,applied:true,assigned:un.length,members:mem.length,split}}
  if(name==="list_hot_leads"){const inc=toBool(a.include_closed)===true;const lim=Math.min(200,Math.max(1,parseInt(a.limit,10)||50));
    const L=(await allLeads(db)).filter(l=>l.hot&&(inc||isOpen(l))).sort((x,y)=>(y.hotAt||y.updated||0)-(x.hotAt||x.updated||0));
    return {total:L.length,returned:Math.min(lim,L.length),leads:L.slice(0,lim).map(l=>Object.assign(view(l),{hotBy:l.hotBy||"",hotAt:iso(l.hotAt)}))}}
  throw new ToolErr("Unknown tool: "+name);
}
function mcpOk(t,e){if(!e||!t)return false;if(t.length!==e.length)return false;let d=0;for(let i=0;i<t.length;i++)d|=t.charCodeAt(i)^e.charCodeAt(i);return d===0}
async function mcpOne(db,msg){
  const rid=msg&&msg.id,isNote=!msg||msg.id===undefined||msg.id===null;
  const res=x=>({jsonrpc:"2.0",id:rid,result:x}),err=(c,m)=>({jsonrpc:"2.0",id:rid===undefined?null:rid,error:{code:c,message:m}});
  if(!msg||msg.jsonrpc!=="2.0"||typeof msg.method!=="string")return isNote&&msg&&msg.method?null:err(-32600,"Invalid Request");
  const p=msg.params||{};
  if(isNote)return null; // notifications/initialized etc.
  switch(msg.method){
    case "initialize":return res({protocolVersion:typeof p.protocolVersion==="string"&&p.protocolVersion?p.protocolVersion:"2025-06-18",capabilities:{tools:{listChanged:false}},serverInfo:{name:"ZyroNett "+APP.name,version:"2.0.0"},instructions:APP.intro+" Stages: New, Contacted, Meeting, Proposal, Won, Lost. Values are "+APP.curLabel+"; the open pipeline value counts only the Meeting and Proposal stages (like the app). Each lead can have an owner (assigned_to = team username, see list_team) and a Hot flag (handoff 'for Saif'; see list_hot_leads). batch_assign_new splits unassigned New leads round-robin among non-admin members: preview first, then call with dry_run=false to apply. Leads cannot be deleted from here."});
    case "ping":return res({});
    case "tools/list":return res({tools:MCP_TOOLS});
    case "tools/call":try{const out=await callTool(db,p.name,p.arguments);return res({content:[{type:"text",text:JSON.stringify(out,null,1)}],isError:false})}
      catch(e){if(e instanceof ToolErr)return res({content:[{type:"text",text:"Error: "+e.message}],isError:true});return err(-32603,"Internal error: "+(e&&e.message||e))}
    case "resources/list":return res({resources:[]});
    case "prompts/list":return res({prompts:[]});
    default:return err(-32601,"Method not found: "+msg.method);
  }
}
async function handleMcp(request,env,db,body,url){
  const tok=(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"").trim()||url.searchParams.get("key")||"";
  if(!mcpOk(tok,env.MCP_TOKEN||""))return J({jsonrpc:"2.0",id:null,error:{code:-32001,message:"Unauthorized"}},401);
  if(request.method!=="POST")return new Response("Method Not Allowed",{status:405,headers:{allow:"POST, OPTIONS","access-control-allow-origin":"*"}});
  if(body===undefined)return J({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse error"}},400);
  if(Array.isArray(body)){if(!body.length)return J({jsonrpc:"2.0",id:null,error:{code:-32600,message:"Invalid Request"}},400);const out=(await Promise.all(body.map(m=>mcpOne(db,m)))).filter(Boolean);return out.length?J(out):new Response(null,{status:202,headers:{"access-control-allow-origin":"*"}})}
  const out=await mcpOne(db,body);return out?J(out):new Response(null,{status:202,headers:{"access-control-allow-origin":"*"}});
}
