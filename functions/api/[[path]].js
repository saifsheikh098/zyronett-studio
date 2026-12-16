// ZyroNett Global API - Cloudflare Pages Function with D1 binding DB
const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type","access-control-allow-methods":"GET,POST,PUT,DELETE,OPTIONS"}});
async function hash(p,salt){const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(p),"PBKDF2",false,["deriveBits"]);const b=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:new TextEncoder().encode(salt),iterations:100000},k,256);return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")}
const rnd=n=>[...crypto.getRandomValues(new Uint8Array(n))].map(x=>x.toString(16).padStart(2,"0")).join("");
async function init(db,env){
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS users(username TEXT PRIMARY KEY,name TEXT,role TEXT,salt TEXT,hash TEXT,created INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,username TEXT,created INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS leads(id TEXT PRIMARY KEY,data TEXT,updated INTEGER)")]);
  const c=await db.prepare("SELECT COUNT(*) n FROM users").first();
  if(!c.n){const s=rnd(8);await db.prepare("INSERT INTO users VALUES(?,?,?,?,?,?)").bind("admin","Zyro","admin",s,await hash(env.ADMIN_PASS||"zyronett123",s),Date.now()).run()}
}
export async function onRequest({request,env,params}){
  if(request.method==="OPTIONS")return J({});
  const db=env.DB;if(!db)return J({error:"no db"},500);
  await init(db,env);
  const path=(params.path||[]);const r=path[0]||"",id=path[1];const m=request.method;
  let body={};if(m==="POST"||m==="PUT"){try{body=await request.json()}catch(e){}}
  if(r==="login"&&m==="POST"){
    const u=await db.prepare("SELECT * FROM users WHERE username=?").bind(String(body.username||"").trim().toLowerCase()).first();
    if(!u||await hash(String(body.password||""),u.salt)!==u.hash)return J({error:"Galat username ya password"},401);
    const t=rnd(24);await db.prepare("INSERT INTO sessions VALUES(?,?,?)").bind(t,u.username,Date.now()).run();
    return J({token:t,user:{username:u.username,name:u.name,role:u.role}});
  }
  const tok=(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
  const me=tok?await db.prepare("SELECT u.username,u.name,u.role,u.salt,u.hash FROM sessions s JOIN users u ON u.username=s.username WHERE s.token=?").bind(tok).first():null;
  if(!me)return J({error:"login required"},401);
  const pub={username:me.username,name:me.name,role:me.role};
  if(r==="me")return J({user:pub});
  if(r==="logout"){await db.prepare("DELETE FROM sessions WHERE token=?").bind(tok).run();return J({ok:true})}
  if(r==="password"&&m==="POST"){
    if(await hash(String(body.old||""),me.salt)!==me.hash)return J({error:"Purana password galat hai"},400);
    if(String(body.new||"").length<6)return J({error:"Kam se kam 6 characters"},400);
    const s=rnd(8);await db.prepare("UPDATE users SET salt=?,hash=? WHERE username=?").bind(s,await hash(body.new,s),me.username).run();return J({ok:true});
  }
  if(r==="leads"){
    if(m==="GET"&&!id){const rs=await db.prepare("SELECT data FROM leads ORDER BY updated DESC").all();return J({leads:rs.results.map(x=>JSON.parse(x.data))})}
    if(id==="bulk"&&m==="POST"){const L=(body.leads||[]).filter(l=>l&&l.id);const now=Date.now();
      for(let i=0;i<L.length;i+=50){await db.batch(L.slice(i,i+50).map(l=>{l.createdBy=l.createdBy||me.username;l.updatedBy=me.username;l.updatedByName=me.name||me.username;l.updated=l.updated||now;return db.prepare("INSERT OR REPLACE INTO leads VALUES(?,?,?)").bind(String(l.id),JSON.stringify(l),l.updated)}))}
      return J({ok:true,count:L.length})}
    if(id&&m==="PUT"){const l=body||{};l.id=id;const old=await db.prepare("SELECT data FROM leads WHERE id=?").bind(id).first();
      l.createdBy=old?(JSON.parse(old.data).createdBy||me.username):(l.createdBy||me.username);l.updatedBy=me.username;l.updatedByName=me.name||me.username;l.updated=Date.now();
      await db.prepare("INSERT OR REPLACE INTO leads VALUES(?,?,?)").bind(id,JSON.stringify(l),l.updated).run();return J({ok:true,lead:l})}
    if(id&&m==="DELETE"){await db.prepare("DELETE FROM leads WHERE id=?").bind(id).run();return J({ok:true})}
  }
  if(r==="users"){
    if(me.role!=="admin")return J({error:"Sirf admin"},403);
    if(m==="GET"){const rs=await db.prepare("SELECT username,name,role FROM users ORDER BY created").all();return J({users:rs.results})}
    if(m==="POST"){const u=String(body.username||"").trim().toLowerCase();if(!/^[a-z0-9._-]{3,30}$/.test(u))return J({error:"Username 3-30 letters/numbers"},400);
      if(String(body.password||"").length<6)return J({error:"Password kam se kam 6 characters"},400);
      if(await db.prepare("SELECT 1 FROM users WHERE username=?").bind(u).first())return J({error:"Username pehle se hai"},400);
      const s=rnd(8);await db.prepare("INSERT INTO users VALUES(?,?,?,?,?,?)").bind(u,String(body.name||u),body.role==="admin"?"admin":"member",s,await hash(body.password,s),Date.now()).run();return J({ok:true})}
    if(m==="DELETE"&&id){if(id===me.username)return J({error:"Khud ko delete nahi kar sakte"},400);
      await db.batch([db.prepare("DELETE FROM users WHERE username=?").bind(id),db.prepare("DELETE FROM sessions WHERE username=?").bind(id)]);return J({ok:true})}
  }
  return J({error:"not found"},404);
}
