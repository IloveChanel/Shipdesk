export async function shipCheckout(request, env) {
  const page=(message,status=200,key="")=>new Response("<!doctype html><html><head><meta charset=utf-8><title>ShipDesk</title></head><body><h1>ShipDesk</h1><p>"+message+"</p>"+(key?"<p><code>"+key+"</code></p>":"")+"</body></html>",{
    status,headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; frame-ancestors 'none'"}});
  const id=new URL(request.url).searchParams.get("session_id")||"";
  if(!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id))return page("A valid checkout session is required.",400);
  if(!env.STRIPE_SECRET_KEY||!env.DB)return page("License service unavailable. Please try again.",503);
  try {
    const r=await fetch("https://api.stripe.com/v1/checkout/sessions/"+encodeURIComponent(id)+"?expand[]=line_items&expand[]=subscription",{
      headers:{authorization:"Bearer "+env.STRIPE_SECRET_KEY},signal:AbortSignal.timeout(15000)});
    if(!r.ok)return page("Could not verify checkout. Please try again.",503);
    const s=await r.json(), prices=JSON.parse(env.PRICE_MAP_JSON||"{}");
    const entry=Object.entries(prices).find(([name,v])=>(typeof v==="string"?v:v?.priceId)===s.line_items?.data?.[0]?.price?.id);
    const mode=entry?(typeof entry[1]==="object"?entry[1].mode||"payment":"payment"):"";
    if(s.id!==id||s.status!=="complete"||s.mode!==mode||!entry||entry[0]!=="shipdesk"||
       !["paid","no_payment_required"].includes(s.payment_status)||(mode==="subscription"&&s.subscription?.status!=="active"))
      return page("Payment or subscription could not be confirmed. Please try again shortly.",403);
    let row=await env.DB.prepare("SELECT license_key,app_slug,status FROM licenses WHERE stripe_session_id=?").bind(id).first();
    if(!row) {
      const alphabet="ABCDEFGHJKMNPQRSTUVWXYZ23456789";
      const bytes=crypto.getRandomValues(new Uint8Array(16));
      const chars=Array.from(bytes,b=>alphabet[b%alphabet.length]).join("");
      const key="SD-"+chars.match(/.{4}/g).join("-");
      const now=Math.floor(Date.now()/1000);
      await env.DB.prepare("INSERT OR IGNORE INTO licenses (license_key,email,app_slug,status,plan,stripe_customer_id,stripe_subscription_id,stripe_session_id,current_period_end,created_at,updated_at) VALUES (?,?,'shipdesk','active','pro',?,?,?,?,?,?)")
        .bind(key,s.customer_details?.email||s.customer_email||null,s.customer||null,s.subscription?.id||null,id,s.subscription?.current_period_end||null,now,now).run();
      row=await env.DB.prepare("SELECT license_key,app_slug,status FROM licenses WHERE stripe_session_id=?").bind(id).first();
    }
    if(!row||row.app_slug!=="shipdesk"||row.status!=="active"||!/^SD-(?:[A-Z0-9]{4}-){3}[A-Z0-9]{4}$/.test(row.license_key))
      return page("This license is not active. Please try again shortly.",409);
    return page("Your subscription is active. Copy and save this license key to activate ShipDesk.",200,row.license_key);
  }catch{return page("Could not retrieve your license yet. Please try again.",503);}
}
