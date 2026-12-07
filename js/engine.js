/* Moteur de règles : coups légaux, échec, mat, SAN, recherche de mat. Sans roque ni prise en passant
   (les FEN du livre n'en contiennent pas). */
const FILES = "abcdefgh";
/* Coups spéciaux (roque, prise en passant) : activés seulement pour les problèmes dont la solution en contient
   (les FEN du livre n'indiquent ni droits de roque ni case en passant). */
let SPECIAL = false, EP_SQ = null;
function setSpecial(on, ep) { SPECIAL = !!on; EP_SQ = on && ep != null ? ep : null; }
const sqName = i => FILES[i % 8] + (8 - (i >> 3));
const KN = [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]];
const KG = [[1,1],[1,0],[1,-1],[0,1],[0,-1],[-1,1],[-1,0],[-1,-1]];
const BD = [[1,1],[1,-1],[-1,1],[-1,-1]], RD = [[1,0],[-1,0],[0,1],[0,-1]];
const isWhite = p => p >= "A" && p <= "Z";

function boardFromFen(fen){
  const rows = fen.trim().split(/\s+/)[0].split("/"); const b = [];
  for (const r of rows) for (const ch of r) { if (/\d/.test(ch)) for (let k=0;k<+ch;k++) b.push("."); else b.push(ch); }
  if (rows.length !== 8 || b.length !== 64) throw new Error("FEN invalide : " + fen);
  return b;
}
function attacked(b, sq, byWhite){
  const r = sq >> 3, c = sq & 7, pr = byWhite ? r+1 : r-1;
  for (const dc of [-1,1]) if (pr>=0 && pr<8 && c+dc>=0 && c+dc<8 && b[pr*8+c+dc] === (byWhite?"P":"p")) return true;
  for (const [dr,dc] of KN){const rr=r+dr,cc=c+dc; if(rr>=0&&rr<8&&cc>=0&&cc<8&&b[rr*8+cc]===(byWhite?"N":"n"))return true;}
  for (const [dr,dc] of KG){const rr=r+dr,cc=c+dc; if(rr>=0&&rr<8&&cc>=0&&cc<8&&b[rr*8+cc]===(byWhite?"K":"k"))return true;}
  for (const [dirs,ps] of [[BD,"BQ"],[RD,"RQ"]]) for (const [dr,dc] of dirs){
    let rr=r+dr, cc=c+dc;
    while(rr>=0&&rr<8&&cc>=0&&cc<8){
      const p=b[rr*8+cc];
      if(p!=="."){ if(ps.includes(p.toUpperCase()) && isWhite(p)===byWhite) return true; break; }
      rr+=dr; cc+=dc;
    }
  }
  return false;
}
function pseudo(b, white){
  const out = [];
  for (let i=0;i<64;i++){
    const p=b[i]; if(p==="."||isWhite(p)!==white) continue;
    const r=i>>3,c=i&7,t=p.toUpperCase();
    if(t==="P"){
      const d=white?-1:1, start=white?6:1, last=white?0:7, rr=r+d;
      if(rr>=0&&rr<8){
        if(b[rr*8+c]==="."){
          const tos=[rr*8+c]; if(r===start&&b[(r+2*d)*8+c]===".") tos.push((r+2*d)*8+c);
          for(const to of tos){ if((to>>3)===last) for(const pr of "QRBN") out.push({f:i,t:to,pr}); else out.push({f:i,t:to,pr:null}); }
        }
        for(const dc of [-1,1]) if(c+dc>=0&&c+dc<8){
          const to=rr*8+c+dc,q=b[to];
          if(q!=="."&&isWhite(q)!==white){ if(rr===last) for(const pr of "QRBN") out.push({f:i,t:to,pr}); else out.push({f:i,t:to,pr:null}); }
          else if(SPECIAL && q==="." && EP_SQ===to) out.push({f:i,t:to,pr:null,ep:true});
        }
      }
    } else if(t==="N"||t==="K"){
      for(const [dr,dc] of (t==="N"?KN:KG)){const rr=r+dr,cc=c+dc;
        if(rr>=0&&rr<8&&cc>=0&&cc<8){const q=b[rr*8+cc]; if(q==="."||isWhite(q)!==white) out.push({f:i,t:rr*8+cc,pr:null});}}
    } else {
      const dirs = t==="B"?BD : t==="R"?RD : BD.concat(RD);
      for(const [dr,dc] of dirs){
        let rr=r+dr,cc=c+dc;
        while(rr>=0&&rr<8&&cc>=0&&cc<8){
          const q=b[rr*8+cc];
          if(q===".") out.push({f:i,t:rr*8+cc,pr:null});
          else { if(isWhite(q)!==white) out.push({f:i,t:rr*8+cc,pr:null}); break; }
          rr+=dr; cc+=dc;
        }
      }
    }
  }
  if(SPECIAL){
    const base=white?56:0, K=white?"K":"k", R=white?"R":"r";
    if(b[base+4]===K && !attacked(b,base+4,!white)){
      if(b[base+7]===R && b[base+5]==="." && b[base+6]==="." && !attacked(b,base+5,!white) && !attacked(b,base+6,!white))
        out.push({f:base+4,t:base+6,pr:null,castle:"K"});
      if(b[base]===R && b[base+1]==="." && b[base+2]==="." && b[base+3]==="." && !attacked(b,base+3,!white) && !attacked(b,base+2,!white))
        out.push({f:base+4,t:base+2,pr:null,castle:"Q"});
    }
  }
  return out;
}
function applyMove(b, m){
  const nb=b.slice(), p=nb[m.f]; nb[m.f]=".";
  nb[m.t] = m.pr ? (isWhite(p)?m.pr:m.pr.toLowerCase()) : p;
  if(m.castle){ const base=m.f-4; if(m.castle==="K"){ nb[base+5]=nb[base+7]; nb[base+7]="."; } else { nb[base+3]=nb[base]; nb[base]="."; } }
  if(m.ep) nb[(m.f>>3)*8+(m.t&7)]=".";
  return nb;
}
function kingSq(b, white){ return b.indexOf(white?"K":"k"); }
function inCheck(b, white){ const k=kingSq(b,white); return k>=0 && attacked(b,k,!white); }
function legalMoves(b, white){ return pseudo(b,white).filter(m=>!inCheck(applyMove(b,m),white)); }
function isMated(b, white){ return inCheck(b,white) && legalMoves(b,white).length===0; }
function sanOf(b, m, white){
  const p=b[m.f].toUpperCase(), cap=b[m.t]!=="."||!!m.ep;
  let s;
  if(m.castle) s = m.castle==="K" ? "O-O" : "O-O-O";
  else if(p==="P") s=(cap?FILES[m.f&7]+"x":"")+sqName(m.t)+(m.pr?"="+m.pr:"");
  else {
    const others=legalMoves(b,white).filter(o=>o.t===m.t&&b[o.f]===b[m.f]&&o.f!==m.f);
    let dis="";
    if(others.length){
      if(others.every(o=>(o.f&7)!==(m.f&7))) dis=FILES[m.f&7];
      else if(others.every(o=>(o.f>>3)!==(m.f>>3))) dis=String(8-(m.f>>3));
      else dis=sqName(m.f);
    }
    s=p+dis+(cap?"x":"")+sqName(m.t);
  }
  const nb=applyMove(b,m);
  if(inCheck(nb,!white)) s += isMated(nb,!white) ? "#" : "+";
  return s;
}
const stripSan = s => s.replace(/[+#!?]/g,"");
function moveFromSan(b, white, san){
  const target=stripSan(san);
  const found = legalMoves(b,white).find(m=>stripSan(sanOf(b,m,white))===target);
  if(found) return found;
  const ep = target.match(/^([a-h])x([a-h])([1-8])$/);          // prise en passant citée par le livre
  if(ep){
    const t=(8-+ep[3])*8+FILES.indexOf(ep[2]), row=white?3:4, f=row*8+FILES.indexOf(ep[1]);
    if(b[t]==="." && b[f]===(white?"P":"p") && b[row*8+(t&7)]===(white?"p":"P") && ((t>>3)===(white?2:5))){
      const m={f,t,pr:null,ep:true};
      if(!inCheck(applyMove(b,m),white)) return m;
    }
  }
  return null;
}
/* Y a-t-il un mat forcé en n coups pour le camp 'white' (au trait) ? */
function mateIn(b, white, n){
  for(const m of legalMoves(b,white)){
    const nb=applyMove(b,m);
    if(isMated(nb,!white)) return true;
    if(n>1){
      const reps=legalMoves(nb,!white);
      if(reps.length && reps.every(r=>mateIn(applyMove(nb,r),white,n-1))) return true;
    }
  }
  return false;
}
