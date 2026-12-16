// ZyroNett India API (tables prefixed in_, separate from Global) - Cloudflare Pages Function with D1 binding DB
const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type","access-control-allow-methods":"GET,POST,PUT,DELETE,OPTIONS"}});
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
