import { useState, useMemo, useEffect } from "react";

// ============================================================
// Capital Connection — Lender Matching Intake
// LENDER_DATA is now fetched live from /api/lender-data, a serverless
// function that holds the Airtable token and proxies the "Lender
// Programs" table. The token never reaches the browser. See
// /pages/api/lender-data.js for the fetch + reshape logic.
// ============================================================

// ---- US federal holidays (observed dates), 2026-2027 ----
const FEDERAL_HOLIDAYS = new Set([
  "2026-01-01","2026-01-19","2026-02-16","2026-05-25","2026-06-19",
  "2026-07-03","2026-09-07","2026-10-12","2026-11-11","2026-11-26","2026-12-25",
  "2027-01-01","2027-01-18","2027-02-15","2027-05-31","2027-06-18",
  "2027-07-05","2027-09-06","2027-10-11","2027-11-11","2027-11-25","2027-12-24",
]);

function ymd(d){ return d.toISOString().slice(0,10); }

// Business days between today and target (exclusive of today, inclusive of target),
// excluding weekends and US federal holidays.
function businessDaysUntil(targetISO){
  if(!targetISO) return null;
  const today = new Date(); today.setHours(0,0,0,0);
  const target = new Date(targetISO + "T00:00:00");
  if(isNaN(target)) return null;
  if(target <= today) return 0;
  let count = 0;
  const cur = new Date(today);
  while(cur < target){
    cur.setDate(cur.getDate()+1);
    const dow = cur.getDay();
    if(dow===0 || dow===6) continue;
    if(FEDERAL_HOLIDAYS.has(ymd(cur))) continue;
    count++;
  }
  return count;
}

// ---- Matching engine ----
// Returns { qualified: [...scored], excluded: [...with reasons] }
// lenderData is fetched live from /api/lender-data and passed in by the
// component (see useEffect below) — no longer a module-level constant.
function runMatch(deal, lenderData){
  const qualified = [];
  for(const L of lenderData){
    const reasons = [];

    // Program-vs-purpose gate.
    // Long-term products (DSCR / Commercial) are the refinance/hold products.
    // Short-term products (Fix & Flip / Bridge / Construction) are purchase/rehab products.
    // A cash-out refinance must match a long-term product, not a short-term one.
    const isLongTerm = /DSCR|Commercial/i.test(L.program);
    const isShortTerm = /Fix & Flip|Bridge|Construction|SBA/i.test(L.program);
    if(deal.purpose==="refinance"){
      if(isShortTerm && !isLongTerm) reasons.push("Short-term product, not a refinance loan");
    }

    // Property type gate
    const typeMap = {
      "1-4 Unit": L.unit14,
      "Multifamily": L.multifamily,
      "Mixed-Use": L.mixedUse,
      "Commercial": L.commercial,
      "Land": L.land,
    };
    if(deal.propertyType && typeMap[deal.propertyType] === false){
      reasons.push("Does not lend on " + deal.propertyType);
    }

    // Credit gate
    if(deal.credit != null && L.minCredit != null && deal.credit < L.minCredit){
      reasons.push("Credit " + deal.credit + " below min " + L.minCredit);
    }

    // Experience gate
    if(deal.experience != null && L.minExp != null && deal.experience < L.minExp){
      reasons.push("Experience " + deal.experience + " below min " + L.minExp);
    }

    // Cash-out refi gate (refi cash-out deals only)
    if(deal.purpose==="refinance" && deal.refiType==="cash-out"){
      if(L.cashOutRefi==="No"){
        reasons.push("Does not offer cash-out refi");
      } else if(L.cashOutRefi==="Unconfirmed" || L.cashOutRefi==null){
        reasons.push("Cash-out availability unconfirmed");
      } else if(deal.ltvRequested != null && L.cashOutCap != null && deal.ltvRequested > L.cashOutCap){
        reasons.push("Needs " + deal.ltvRequested + "% LTV, cap is " + L.cashOutCap + "%");
      } else if(deal.ltvRequested != null && L.cashOutCap == null){
        reasons.push("Cash-out LTV cap unconfirmed for " + deal.ltvRequested + "% request");
      }
    }

    // Closing-date HARD gate (purchase only): eligible if avgDays <= bizDays + 1 cushion
    if(deal.purpose==="purchase" && deal.bizDaysRemaining != null){
      if(L.avgDaysToClose == null){
        reasons.push("Close time unknown \u2014 cannot confirm " + deal.bizDaysRemaining + "-day window");
      } else if(L.avgDaysToClose > deal.bizDaysRemaining + 1){
        reasons.push("Closes in ~" + L.avgDaysToClose + " biz days, only " + deal.bizDaysRemaining + " available");
      }
    }

    if(reasons.length === 0){
      // ---- Weighted score (internal only) ----
      // Reliability (0-5) is primary; deal-fit margin is secondary.
      const rel = L.reliability != null ? L.reliability : 0;
      let fit = 0, fitParts = 0;
      if(deal.credit != null && L.minCredit != null){ fit += Math.min(1,(deal.credit - L.minCredit)/100); fitParts++; }
      if(deal.purpose==="purchase" && deal.bizDaysRemaining != null && L.avgDaysToClose != null){
        fit += Math.min(1,(deal.bizDaysRemaining - L.avgDaysToClose)/14); fitParts++;
      }
      const fitAvg = fitParts ? fit/fitParts : 0.5;
      const score = +(rel*2 + fitAvg*2).toFixed(2); // rel weighted 2x, fit up to 2
      qualified.push({ ...L, score });
    }
  }
  qualified.sort((a,b)=> b.score - a.score);
  return qualified;
}

const BRAND = {
  navy:"#1B2A4A", green:"#2E7D32", gold:"#C8A24B",
  greenDark:"#1F5C24", ink:"#1A1A1A", paper:"#FBFAF7",
};

export default function CapitalConnectionIntake(){
  // Detect internal view via URL param (?view=internal). No password — see deploy notes.
  const isInternal = useMemo(()=>{
    try { return new URLSearchParams(window.location.search).get("view")==="internal"; }
    catch { return false; }
  },[]);

  const [step, setStep] = useState(0);
  const [deal, setDeal] = useState({
    purpose:null, refiType:null, propertyValue:"", ltvRequested:"",
    underContract:null, closingDate:"", purchasePrice:"", downPayment:"",
    propertyType:null, units:"", state:"",
    credit:"", experience:"", liquidity:"", ownership:"",
  });
  const [results, setResults] = useState(null);

  // ---- Live lender data, fetched from the server-side API route ----
  // (replaces the old build-time LENDER_DATA snapshot)
  const [lenderData, setLenderData] = useState(null);
  const [lenderDataError, setLenderDataError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/lender-data")
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `Request failed (${res.status})`);
        }
        return res.json();
      })
      .then((data) => { if (!cancelled) setLenderData(data); })
      .catch((err) => { if (!cancelled) setLenderDataError(err.message || "Failed to load lender data."); });
    return () => { cancelled = true; };
  }, []);

  const set = (k,v)=> setDeal(d=>({...d,[k]:v}));

  // Build the ordered step flow based on answers
  const flow = useMemo(()=>{
    const f = ["purpose"];
    if(deal.purpose==="refinance"){ f.push("refiDetails"); }
    if(deal.purpose==="purchase"){ f.push("underContract","closingDate","purchaseDetails"); }
    if(deal.purpose){ f.push("property"); }
    if(deal.propertyType){
      const needsDscrExp = deal.propertyType==="Multifamily" || deal.propertyType==="Commercial";
      if(needsDscrExp) f.push("dscrExp");
      f.push("partner");
      f.push("review");
    }
    return f;
  },[deal.purpose, deal.propertyType]);

  const current = flow[step];

  function compute(){
    const bizDays = deal.purpose==="purchase" ? businessDaysUntil(deal.closingDate) : null;
    const dealForMatch = {
      purpose: deal.purpose,
      refiType: deal.refiType,
      propertyType: deal.propertyType,
      credit: deal.credit ? +deal.credit : null,
      experience: deal.experience !== "" ? +deal.experience : null,
      ltvRequested: deal.ltvRequested ? +deal.ltvRequested : null,
      bizDaysRemaining: bizDays,
    };
    const q = runMatch(dealForMatch, lenderData || []);
    setResults({ qualified:q, bizDays });
    setStep(flow.length); // move to results
  }

  // ---------- styling helpers ----------
  const wrap = { fontFamily:"'Inter',-apple-system,system-ui,sans-serif", maxWidth:640, margin:"0 auto", padding:"24px 20px 64px", color:BRAND.ink };
  const card = { background:"#fff", border:"1px solid #ece8df", borderRadius:14, padding:"28px 26px", boxShadow:"0 1px 3px rgba(27,42,74,0.06)" };
  const h = { fontSize:21, fontWeight:600, color:BRAND.navy, margin:"0 0 6px", letterSpacing:"-0.3px" };
  const sub = { fontSize:14, color:"#6b6b6b", margin:"0 0 22px", lineHeight:1.5 };
  const optBtn = (active)=>({
    display:"block", width:"100%", textAlign:"left", padding:"15px 18px", margin:"0 0 10px",
    borderRadius:10, cursor:"pointer", fontSize:15, fontWeight:500,
    border: active? `2px solid ${BRAND.green}` : "1.5px solid #e3ddd0",
    background: active? "#f1f8f1" : "#fff", color: active? BRAND.greenDark : BRAND.ink,
    transition:"all .15s",
  });
  const input = { width:"100%", padding:"13px 15px", fontSize:15, borderRadius:10, border:"1.5px solid #e3ddd0", boxSizing:"border-box", fontFamily:"inherit" };
  const label = { display:"block", fontSize:13, fontWeight:600, color:BRAND.navy, margin:"0 0 7px" };
  const field = { margin:"0 0 18px" };
  const navRow = { display:"flex", gap:12, marginTop:26 };
  const btn = (primary, enabled=true)=>({
    flex:1, padding:"14px", borderRadius:10, fontSize:15, fontWeight:600, cursor: enabled?"pointer":"not-allowed",
    border:"none",
    background: primary ? (enabled? `linear-gradient(135deg,${BRAND.green},${BRAND.greenDark})` : "#cfcabb") : "#f0ece2",
    color: primary ? "#fff" : BRAND.navy, opacity: enabled?1:0.7, transition:"all .15s",
  });

  const progress = flow.length>0 ? Math.min(100, Math.round((step/flow.length)*100)) : 0;

  // ---------- LOADING / ERROR STATES (live data fetch) ----------
  if(lenderDataError){
    return (
      <div style={wrap}>
        <Brand/>
        <div style={card}>
          <h2 style={h}>We hit a snag loading lender data</h2>
          <p style={sub}>Please refresh the page. If this keeps happening, let our team know.</p>
          <p style={{fontSize:12, color:"#999"}}>{lenderDataError}</p>
        </div>
        <Footer isInternal={isInternal}/>
      </div>
    );
  }
  if(!lenderData){
    return (
      <div style={wrap}>
        <Brand/>
        <div style={{...card, textAlign:"center", color:"#888", fontSize:14}}>
          Loading current lender programs…
        </div>
      </div>
    );
  }

  // ---------- RESULTS SCREEN ----------
  if(results){
    const q = results.qualified;
    const top = q.slice(0,3);
    return (
      <div style={wrap}>
        <Brand/>
        <div style={card}>
          <div style={{textAlign:"center", padding:"8px 0 4px"}}>
            <div style={{fontSize:46, fontWeight:700, color:BRAND.green, lineHeight:1}}>{q.length}</div>
            <div style={{fontSize:16, color:BRAND.navy, fontWeight:600, margin:"8px 0 4px"}}>
              {q.length===1?"lender match":"lender matches"} found
            </div>
            <p style={{fontSize:14, color:"#6b6b6b", maxWidth:420, margin:"6px auto 0", lineHeight:1.55}}>
              {q.length>0
                ? "Great news — your scenario qualifies with multiple lenders in our network. Book a call below and we'll walk you through your options."
                : "Your scenario didn't match our current lender criteria. Book a call and we'll look at it personally — there are often options beyond the automated match."}
            </p>
          </div>

          {!isInternal && (
            <div style={{marginTop:26, padding:"22px", background:BRAND.paper, borderRadius:12, border:"1px solid #ece8df", textAlign:"center"}}>
              <div style={{fontSize:15, fontWeight:600, color:BRAND.navy, marginBottom:6}}>Schedule your consultation</div>
              <div style={{fontSize:13, color:"#777", marginBottom:16}}>Calls can be booked at least 24 hours out.</div>
              <div style={{padding:"38px 16px", border:"2px dashed #d8d2c4", borderRadius:10, color:"#999", fontSize:13.5, background:"#fff"}}>
                [ Calendly booking widget embeds here ]<br/>
                <span style={{fontSize:12}}>24-hour minimum advance — configured in Calendly</span>
              </div>
            </div>
          )}

          {isInternal && (
            <div style={{marginTop:26}}>
              <div style={{fontSize:12, fontWeight:700, color:BRAND.gold, letterSpacing:"0.5px", textTransform:"uppercase", marginBottom:4}}>Internal view — LO only</div>
              <div style={{fontSize:13, color:"#6b6b6b", marginBottom:16}}>
                Top {Math.min(3,top.length)} ranked for quote requests. Full qualifying list below, ranked by internal score (reliability + deal fit).
              </div>
              {top.map((L,i)=>(
                <div key={i} style={{padding:"15px 17px", marginBottom:10, borderRadius:11, border:`1.5px solid ${BRAND.green}`, background:"#f1f8f1"}}>
                  <div style={{display:"flex", justifyContent:"space-between", alignItems:"baseline"}}>
                    <span style={{fontWeight:700, fontSize:15.5, color:BRAND.greenDark}}>{i+1}. {L.lender}</span>
                    <span style={{fontSize:12.5, color:"#777"}}>{L.program}</span>
                  </div>
                  <div style={{fontSize:12.5, color:"#555", marginTop:6, display:"flex", flexWrap:"wrap", gap:"4px 14px"}}>
                    <span>Score <b style={{color:BRAND.navy}}>{L.score}</b></span>
                    <span>Reliability {L.reliability ?? "—"}/5</span>
                    {L.avgDaysToClose!=null && <span>~{L.avgDaysToClose} biz days</span>}
                    {L.cashOutCap!=null && <span>Cash-out cap {L.cashOutCap}%</span>}
                  </div>
                  {(L.contact||L.contactEmail||L.contactPhone) && (
                    <div style={{fontSize:12.5, color:"#555", marginTop:6, paddingTop:6, borderTop:"1px solid #e0ebe0"}}>
                      {L.contact && <span>{L.contact} · </span>}
                      {L.contactEmail && <span>{L.contactEmail} · </span>}
                      {L.contactPhone && <span>{L.contactPhone}</span>}
                    </div>
                  )}
                </div>
              ))}
              {q.length>3 && (
                <details style={{marginTop:8}}>
                  <summary style={{cursor:"pointer", fontSize:13.5, color:BRAND.navy, fontWeight:600}}>
                    {q.length-3} more qualifying {q.length-3===1?"lender":"lenders"}
                  </summary>
                  <div style={{marginTop:10}}>
                    {q.slice(3).map((L,i)=>(
                      <div key={i} style={{padding:"10px 14px", marginBottom:7, borderRadius:9, border:"1px solid #e3ddd0", background:"#fff", fontSize:13}}>
                        <span style={{fontWeight:600}}>{i+4}. {L.lender}</span>
                        <span style={{color:"#888"}}> · {L.program} · score {L.score} · rel {L.reliability ?? "—"}/5</span>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          <div style={navRow}>
            <button style={btn(false)} onClick={()=>{ setResults(null); setStep(0); setDeal({purpose:null,refiType:null,propertyValue:"",ltvRequested:"",underContract:null,closingDate:"",purchasePrice:"",downPayment:"",propertyType:null,units:"",state:"",credit:"",experience:"",liquidity:"",ownership:""}); }}>
              Start over
            </button>
          </div>
        </div>
        <Footer isInternal={isInternal}/>
      </div>
    );
  }

  // ---------- STEP SCREENS ----------
  function canAdvance(){
    switch(current){
      case "purpose": return !!deal.purpose;
      case "refiDetails": return !!deal.refiType && !!deal.propertyValue;
      case "underContract": return deal.underContract!==null;
      case "closingDate": return !!deal.closingDate;
      case "purchaseDetails": return !!deal.purchasePrice;
      case "property": return !!deal.propertyType && !!deal.state;
      case "dscrExp": return deal.experience!=="";
      case "partner": return !!deal.credit;
      case "review": return true;
      default: return false;
    }
  }

  function next(){
    if(current==="review"){ compute(); return; }
    setStep(s=>Math.min(s+1, flow.length-1));
  }
  function back(){ setStep(s=>Math.max(s-1,0)); }

  const bizPreview = current==="closingDate" && deal.closingDate ? businessDaysUntil(deal.closingDate) : null;

  return (
    <div style={wrap}>
      <Brand/>
      <div style={{height:5, background:"#ece8df", borderRadius:3, marginBottom:22, overflow:"hidden"}}>
        <div style={{height:"100%", width:progress+"%", background:`linear-gradient(90deg,${BRAND.gold},${BRAND.green})`, transition:"width .3s"}}/>
      </div>
      <div style={card}>
        {current==="purpose" && (
          <div>
            <h2 style={h}>What can we help you finance?</h2>
            <p style={sub}>Let's start with what you're looking to do.</p>
            {[["purchase","Purchase a property"],["refinance","Refinance a property I own"]].map(([v,l])=>(
              <button key={v} style={optBtn(deal.purpose===v)} onClick={()=>{set("purpose",v); set("propertyType",null);}}>{l}</button>
            ))}
          </div>
        )}

        {current==="refiDetails" && (
          <div>
            <h2 style={h}>About your refinance</h2>
            <p style={sub}>This helps us match lenders who fit your goal.</p>
            <div style={field}>
              <label style={label}>Refinance type</label>
              {[["cash-out","Cash-out (pull equity out)"],["rate-term","Rate & term (no cash out)"]].map(([v,l])=>(
                <button key={v} style={optBtn(deal.refiType===v)} onClick={()=>set("refiType",v)}>{l}</button>
              ))}
            </div>
            <div style={field}>
              <label style={label}>Estimated property value</label>
              <input style={input} type="number" inputMode="numeric" placeholder="$" value={deal.propertyValue} onChange={e=>set("propertyValue",e.target.value)}/>
            </div>
            {deal.refiType==="cash-out" && (
              <div style={field}>
                <label style={label}>Loan amount you need (% of value)</label>
                <input style={input} type="number" inputMode="numeric" placeholder="e.g. 75" value={deal.ltvRequested} onChange={e=>set("ltvRequested",e.target.value)}/>
              </div>
            )}
          </div>
        )}

        {current==="underContract" && (
          <div>
            <h2 style={h}>Are you under contract?</h2>
            <p style={sub}>If you've got an accepted offer, your timeline matters for which lenders can close in time.</p>
            {[["yes","Yes — I'm under contract"],["no","Not yet — still shopping"]].map(([v,l])=>(
              <button key={v} style={optBtn(deal.underContract===v)} onClick={()=>set("underContract",v)}>{l}</button>
            ))}
          </div>
        )}

        {current==="closingDate" && (
          <div>
            <h2 style={h}>{deal.underContract==="yes" ? "What's your firm closing date?" : "What's your estimated closing date?"}</h2>
            <p style={sub}>We only match lenders who can realistically close in your window — counted in business days, excluding weekends and federal holidays.</p>
            <div style={field}>
              <label style={label}>Closing date</label>
              <input style={input} type="date" value={deal.closingDate} onChange={e=>set("closingDate",e.target.value)}/>
            </div>
            {bizPreview!=null && (
              <div style={{fontSize:13.5, color:BRAND.greenDark, background:"#f1f8f1", border:"1px solid #cfe6cf", borderRadius:9, padding:"11px 14px"}}>
                {bizPreview} business {bizPreview===1?"day":"days"} until closing.
              </div>
            )}
          </div>
        )}

        {current==="purchaseDetails" && (
          <div>
            <h2 style={h}>About the purchase</h2>
            <p style={sub}>Just the basics to size the loan.</p>
            <div style={field}>
              <label style={label}>Purchase price</label>
              <input style={input} type="number" inputMode="numeric" placeholder="$" value={deal.purchasePrice} onChange={e=>set("purchasePrice",e.target.value)}/>
            </div>
            <div style={field}>
              <label style={label}>Down payment (optional)</label>
              <input style={input} type="number" inputMode="numeric" placeholder="$" value={deal.downPayment} onChange={e=>set("downPayment",e.target.value)}/>
            </div>
          </div>
        )}

        {current==="property" && (
          <div>
            <h2 style={h}>About the property</h2>
            <p style={sub}>Property type drives which lenders are even eligible.</p>
            <div style={field}>
              <label style={label}>Property type</label>
              {["1-4 Unit","Multifamily","Mixed-Use","Commercial","Land"].map(v=>(
                <button key={v} style={optBtn(deal.propertyType===v)} onClick={()=>set("propertyType",v)}>{v==="1-4 Unit"?"1-4 unit residential":v}</button>
              ))}
            </div>
            <div style={field}>
              <label style={label}>State</label>
              <input style={input} type="text" placeholder="e.g. TN" value={deal.state} onChange={e=>set("state",e.target.value)}/>
            </div>
          </div>
        )}

        {current==="dscrExp" && (
          <div>
            <h2 style={h}>Your investment experience</h2>
            <p style={sub}>For multifamily and commercial deals, lenders weigh your track record.</p>
            <div style={field}>
              <label style={label}>Completed deals in the last 3 years</label>
              <input style={input} type="number" inputMode="numeric" placeholder="e.g. 3" value={deal.experience} onChange={e=>set("experience",e.target.value)}/>
            </div>
          </div>
        )}

        {current==="partner" && (
          <div>
            <h2 style={h}>A few financial details</h2>
            <p style={sub}>These finalize your lender matches. We never run credit here — just your estimate.</p>
            <div style={field}>
              <label style={label}>Estimated credit score</label>
              <input style={input} type="number" inputMode="numeric" placeholder="e.g. 700" value={deal.credit} onChange={e=>set("credit",e.target.value)}/>
            </div>
            <div style={field}>
              <label style={label}>Estimated liquid funds available (optional)</label>
              <input style={input} type="number" inputMode="numeric" placeholder="$" value={deal.liquidity} onChange={e=>set("liquidity",e.target.value)}/>
            </div>
            <div style={field}>
              <label style={label}>Your ownership % (optional)</label>
              <input style={input} type="number" inputMode="numeric" placeholder="e.g. 100" value={deal.ownership} onChange={e=>set("ownership",e.target.value)}/>
            </div>
          </div>
        )}

        {current==="review" && (
          <div>
            <h2 style={h}>Ready to find your matches</h2>
            <p style={sub}>Here's what we've got. Hit the button and we'll scan our lender network.</p>
            <div style={{background:BRAND.paper, borderRadius:11, padding:"16px 18px", fontSize:14, lineHeight:1.9}}>
              <Row k="Purpose" v={deal.purpose==="purchase"?"Purchase":"Refinance"}/>
              {deal.purpose==="refinance" && <Row k="Refi type" v={deal.refiType==="cash-out"?"Cash-out":"Rate & term"}/>}
              {deal.purpose==="purchase" && <Row k="Under contract" v={deal.underContract==="yes"?"Yes":"Not yet"}/>}
              {deal.purpose==="purchase" && deal.closingDate && <Row k="Closing" v={deal.closingDate+" ("+businessDaysUntil(deal.closingDate)+" biz days)"}/>}
              <Row k="Property" v={deal.propertyType}/>
              <Row k="State" v={deal.state||"—"}/>
              {deal.experience!=="" && <Row k="Experience" v={deal.experience+" deals / 3yr"}/>}
              <Row k="Credit" v={deal.credit||"—"}/>
            </div>
          </div>
        )}

        <div style={navRow}>
          {step>0 && <button style={btn(false)} onClick={back}>Back</button>}
          <button style={btn(true, canAdvance())} disabled={!canAdvance()} onClick={next}>
            {current==="review" ? "Find my lender matches" : "Continue"}
          </button>
        </div>
      </div>
      <Footer isInternal={isInternal}/>
    </div>
  );
}

function Row({k,v}){
  return (
    <div style={{display:"flex", justifyContent:"space-between", gap:16}}>
      <span style={{color:"#7a7a7a"}}>{k}</span>
      <span style={{fontWeight:600, color:"#1B2A4A", textAlign:"right"}}>{v}</span>
    </div>
  );
}

function Brand(){
  return (
    <div style={{display:"flex", alignItems:"center", gap:11, marginBottom:20}}>
      <div style={{width:38, height:38, borderRadius:9, background:"linear-gradient(135deg,#1B2A4A,#2E7D32)", display:"flex", alignItems:"center", justifyContent:"center", color:"#C8A24B", fontWeight:800, fontSize:18, fontFamily:"Georgia,serif"}}>C</div>
      <div>
        <div style={{fontWeight:700, fontSize:16, color:"#1B2A4A", letterSpacing:"-0.2px"}}>Capital Connection</div>
        <div style={{fontSize:11.5, color:"#9a8c63", fontWeight:600, letterSpacing:"0.3px"}}>LENDER MATCHING</div>
      </div>
    </div>
  );
}

function Footer({isInternal}){
  return (
    <div style={{textAlign:"center", marginTop:22, fontSize:11.5, color:"#a8a294"}}>
      {isInternal ? "Internal LO tool · matches & ratings confidential" : "Capital Connection · commercial & investment property finance"}
    </div>
  );
}
