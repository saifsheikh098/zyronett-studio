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
const MCP_ME={username:"mcp",name:"AI (MCP)"};
const STG=[["new","New"],["contacted","Contacted"],["meeting","Meeting"],["proposal","Proposal"],["won","Won"],["lost","Lost"]];
const STL=Object.fromEntries(STG);
const STAGE_ENUM=STG.map(s=>s[1]);
const TZP=[["971","Asia/Dubai"],["91","Asia/Kolkata"],["61","Australia/Sydney"],["65","Asia/Singapore"],["64","Pacific/Auckland"],["49","Europe/Berlin"],["44","Europe/London"],["33","Europe/Paris"],["1","America/New_York"]];
const normPhone=p=>String(p||"").replace(/\D/g,"").replace(/^00/,"");
function guessTz(ph){const raw=String(ph||"").trim(),d=normPhone(raw);if(!d)return "";if(!(/^(\+|00)/.test(raw)||d.length>10))return "";for(const t of TZP)if(d.indexOf(t[0])===0)return t[1];return ""}
function igHandle(s){s=String(s||"").trim();if(!s)return "";const m=s.match(/instagram\.com\/([A-Za-z0-9._]+)/i);if(m)return m[1];return s.replace(/^@/,"").replace(/[\/?].*$/,"")}
function stageId(s){if(s==null||s==="")return null;const v=String(s).trim().toLowerCase();return STL[v]?v:null}
function parseDate(s){s=String(s||"").trim();if(!s)return "";let m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);if(m)return m[1]+"-"+("0"+m[2]).slice(-2)+"-"+("0"+m[3]).slice(-2);return null}
function dayIn(tz){try{return new Intl.DateTimeFormat("en-CA",{timeZone:tz||"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())}catch(e){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())}}
const numVal=v=>{const n=parseFloat(String(v||"").replace(/[^\d.]/g,""));return isFinite(n)?n:0};
const isOpen=l=>l.stage!=="won"&&l.stage!=="lost";
function fixL(l){if(!Array.isArray(l.notes))l.notes=[];if(!STL[l.stage])l.stage="new";return l}
function view(l,full){const o={id:l.id,name:l.name||"",business:l.business||"",stage:STL[l.stage]||"New",followUp:l.followUp||"",value:l.value||"",phone:l.phone||"",email:l.email||"",instagram:l.instagram||"",source:l.source||"",updated:l.updated?new Date(l.updated).toISOString():"",updatedBy:l.updatedByName||l.updatedBy||""};
  const n=l.notes||[];if(full){o.address=l.address||"";o.created=l.created?new Date(l.created).toISOString():"";o.createdBy=l.createdBy||"";o.notes=n.map(x=>({text:x.text,at:x.at?new Date(x.at).toISOString():"",by:x.by||""}))}else o.lastNote=n.length?n[n.length-1].text:"";return o}
async function allLeads(db){const rs=await db.prepare("SELECT data FROM in_leads ORDER BY updated DESC").all();const out=[];for(const x of rs.results){try{out.push(fixL(JSON.parse(x.data)))}catch(e){}}return out}
async function oneLead(db,id){const r=await db.prepare("SELECT data FROM in_leads WHERE id=?").bind(String(id||"")).first();return r?fixL(JSON.parse(r.data)):null}
const S=(props,req)=>({type:"object",properties:props,required:req||[],additionalProperties:false});
const str=d=>({type:"string",description:d});
const MCP_TOOLS=[
 {name:"search_leads",description:"Search ZyroNett India leads (real-estate agency prospects) by text across name, business, phone, email, Instagram, source and notes, optionally filtered by pipeline stage. Returns newest-updated first. Use an empty query to list leads.",
  inputSchema:S({query:str("Text to search for (case-insensitive). Optional."),stage:{type:"string",enum:STAGE_ENUM,description:"Only leads in this stage. Optional."},limit:{type:"integer",minimum:1,maximum:200,description:"Max results (default 25)."}}),annotations:{readOnlyHint:true}},
 {name:"get_lead",description:"Get one lead by its id, with full contact details and the complete notes/history.",
  inputSchema:S({id:str("Lead id, e.g. as returned by search_leads.")},["id"]),annotations:{readOnlyHint:true}},
 {name:"list_followups_due",description:"List open leads (not Won/Lost) whose follow-up date is today or overdue, split into overdue and today. 'Today' is computed in the given timezone (default Asia/Kolkata).",
  inputSchema:S({timezone:str("IANA timezone for 'today', default Asia/Kolkata."),include_upcoming_days:{type:"integer",minimum:0,maximum:30,description:"Also list follow-ups due within the next N days (default 0)."}}),annotations:{readOnlyHint:true}},
 {name:"add_lead",description:"Create a new lead in the ZyroNett India pipeline. The team is notified like a lead added in the app. Check search_leads first to avoid duplicates.",
  inputSchema:S({name:str("Contact person's name (required)."),business:str("Business / brokerage name."),phone:str("Phone with country code, e.g. +91 98765 43210."),email:str("Email address."),instagram:str("Instagram handle or profile URL."),source:str("Where the lead came from, e.g. Instagram, Referral, Cold email."),value:str("Budget / deal value in INR, e.g. 25000."),stage:{type:"string",enum:STAGE_ENUM,description:"Pipeline stage (default New)."},followup_date:str("Next follow-up date, YYYY-MM-DD."),note:str("First note for the lead's history.")},["name"])},
 {name:"update_lead",description:"Update an existing lead: change stage, follow-up date, value or contact fields, and/or append a note to its history. Only the fields you pass are changed; notes are appended, never replaced. Stage changes are logged and notify the team like in the app. Pass followup_date as an empty string to clear it.",
  inputSchema:S({id:str("Lead id (required)."),stage:{type:"string",enum:STAGE_ENUM,description:"New pipeline stage."},followup_date:str("Next follow-up date YYYY-MM-DD, or empty string to clear."),note:str("Note to append to the lead's history."),value:str("Budget / deal value in INR."),name:str("Contact name."),business:str("Business name."),phone:str("Phone."),email:str("Email."),instagram:str("Instagram handle or URL."),source:str("Lead source.")},["id"])},
 {name:"pipeline_summary",description:"Pipeline overview: number of leads and total deal value (INR) per stage, plus totals, open pipeline value and follow-ups due today/overdue.",
  inputSchema:S({timezone:str("IANA timezone for due counts, default Asia/Kolkata.")}),annotations:{readOnlyHint:true}}
];
class ToolErr extends Error{}
async function callTool(db,name,a){
  a=a||{};
  if(name==="search_leads"){let st=null;if(a.stage!=null&&a.stage!==""){st=stageId(a.stage);if(!st)throw new ToolErr("Unknown stage. Use one of: "+STAGE_ENUM.join(", "))}
    const q=String(a.query||"").trim().toLowerCase();const lim=Math.min(200,Math.max(1,parseInt(a.limit,10)||25));
    const L=(await allLeads(db)).filter(l=>(!st||l.stage===st)&&(!q||[l.name,l.business,l.phone,normPhone(l.phone),l.email,l.instagram,l.source,l.address,(l.notes||[]).map(n=>n.text).join(" ")].join(" ").toLowerCase().includes(q)));
    return {total:L.length,returned:Math.min(lim,L.length),leads:L.slice(0,lim).map(l=>view(l))}}
  if(name==="get_lead"){const l=await oneLead(db,a.id);if(!l)throw new ToolErr("No lead with id "+a.id);return {lead:view(l,true)}}
  if(name==="list_followups_due"||name==="pipeline_summary"){const tz=a.timezone||"Asia/Kolkata";const td=dayIn(tz);const L=await allLeads(db);
    if(name==="pipeline_summary"){const by={};STG.forEach(s=>by[s[1]]={count:0,value:0});let ov=0,dt=0;
      L.forEach(l=>{const b=by[STL[l.stage]];b.count++;b.value+=numVal(l.value);if(isOpen(l)&&l.followUp){if(l.followUp<td)ov++;else if(l.followUp===td)dt++}});
      const open=L.filter(isOpen);return {today:td,timezone:tz,stages:by,totalLeads:L.length,totalValue:L.reduce((s,l)=>s+numVal(l.value),0),openLeads:open.length,openPipelineValue:open.reduce((s,l)=>s+numVal(l.value),0),followupsOverdue:ov,followupsToday:dt}}
    const up=Math.min(30,Math.max(0,parseInt(a.include_upcoming_days,10)||0));let lim="";if(up){const d=new Date(td+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+up);lim=d.toISOString().slice(0,10)}
    const o=L.filter(l=>isOpen(l)&&l.followUp).sort((x,y)=>x.followUp<y.followUp?-1:x.followUp>y.followUp?1:0);
    const r={today:td,timezone:tz,overdue:o.filter(l=>l.followUp<td).map(l=>view(l)),dueToday:o.filter(l=>l.followUp===td).map(l=>view(l))};if(up)r.upcoming=o.filter(l=>l.followUp>td&&l.followUp<=lim).map(l=>view(l));return r}
  if(name==="add_lead"){const nm=String(a.name||"").trim();if(!nm)throw new ToolErr("name is required");
    let st="new";if(a.stage!=null&&a.stage!==""){st=stageId(a.stage);if(!st)throw new ToolErr("Unknown stage. Use one of: "+STAGE_ENUM.join(", "))}
    const fu=parseDate(a.followup_date);if(fu===null)throw new ToolErr("followup_date must be YYYY-MM-DD");
    const now=Date.now();const by=MCP_ME.name;
    const l={id:"l"+now.toString(36)+Math.random().toString(36).slice(2,6),created:now,updated:now,name:nm,business:String(a.business||"").trim(),phone:String(a.phone||"").trim(),email:String(a.email||"").trim(),instagram:igHandle(a.instagram),address:"",source:String(a.source||"").trim(),value:String(a.value==null?"":a.value).trim(),stage:st,followUp:fu,notes:[],createdBy:MCP_ME.username,updatedBy:MCP_ME.username,updatedByName:by};
    if(st==="won")l.wonAt=now;
    if(a.note&&String(a.note).trim())l.notes.push({text:String(a.note).trim(),at:now,by});
    await db.batch([db.prepare("INSERT INTO in_leads VALUES(?,?,?)").bind(l.id,JSON.stringify(l),now),ev(db,MCP_ME,{action:"created",id:l.id,lead:l.name,to:st})]);
    return {ok:true,lead:view(l,true)}}
  if(name==="update_lead"){const l=await oneLead(db,a.id);if(!l)throw new ToolErr("No lead with id "+a.id);
    const now=Date.now(),by=MCP_ME.name,prev=l.stage;let changed=[];
    if(a.stage!=null&&a.stage!==""){const st=stageId(a.stage);if(!st)throw new ToolErr("Unknown stage. Use one of: "+STAGE_ENUM.join(", "));l.stage=st}
    if(a.followup_date!==undefined){const fu=parseDate(a.followup_date);if(fu===null)throw new ToolErr("followup_date must be YYYY-MM-DD or empty");l.followUp=fu;changed.push("followUp")}
    for(const k of ["name","business","phone","email","source","value"])if(a[k]!==undefined&&a[k]!==null){const v=String(a[k]).trim();if(k==="name"&&!v)throw new ToolErr("name cannot be empty");l[k]=v;changed.push(k)}
    if(a.instagram!==undefined&&a.instagram!==null){l.instagram=igHandle(a.instagram);changed.push("instagram")}
    if(l.stage!==prev){changed.push("stage");if(l.stage==="won")l.wonAt=now;l.notes.push({text:"Stage: "+STL[prev]+" → "+STL[l.stage],at:now,by})}
    if(a.note&&String(a.note).trim()){l.notes.push({text:String(a.note).trim(),at:now,by});changed.push("note")}
    if(!changed.length)throw new ToolErr("Nothing to update: pass at least one field");
    l.updated=now;l.updatedBy=MCP_ME.username;l.updatedByName=by;
    const ops=[db.prepare("INSERT OR REPLACE INTO in_leads VALUES(?,?,?)").bind(l.id,JSON.stringify(l),now)];
    if(l.stage!==prev)ops.push(ev(db,MCP_ME,{action:"stage",id:l.id,lead:l.name,from:prev,to:l.stage}));
    await db.batch(ops);return {ok:true,changed,lead:view(l,true)}}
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
    case "initialize":return res({protocolVersion:typeof p.protocolVersion==="string"&&p.protocolVersion?p.protocolVersion:"2025-06-18",capabilities:{tools:{listChanged:false}},serverInfo:{name:"ZyroNett India",version:"1.0.0"},instructions:"Lead pipeline for ZyroNett India (India team of the web agency selling websites to real-estate businesses). Stages: New, Contacted, Meeting, Proposal, Won, Lost. Values are INR (₹). Leads cannot be deleted from here."});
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
