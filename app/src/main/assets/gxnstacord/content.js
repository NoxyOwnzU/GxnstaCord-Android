(function(){
'use strict';
const DC_ASSET_BASE=document.currentScript?.dataset?.assetBase||window.__DC_ASSET_BASE||'';
if(window.__KC_V11__)return;
window.__KC_V11__=true;

/* ============================================================
   FAKE MUTE / DEAFEN — 3-layer intercept
============================================================ */
window.KCFakeMute=false;window.KCFakeDeafen=false;
const _origEnabledDesc=Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype,'enabled');
if(_origEnabledDesc){
  Object.defineProperty(MediaStreamTrack.prototype,'enabled',{
    get(){return _origEnabledDesc.get.call(this);},
    set(v){if(!v&&(window.KCFakeMute||window.KCFakeDeafen))return;_origEnabledDesc.set.call(this,v);},
    configurable:true,enumerable:true,
  });
}
if(window.RTCRtpSender){
  const _rt=RTCRtpSender.prototype.replaceTrack;
  RTCRtpSender.prototype.replaceTrack=function(t){
    if(t===null&&(window.KCFakeMute||window.KCFakeDeafen))return Promise.resolve();
    return _rt.call(this,t);
  };
}
if(window.MediaStream&&MediaStream.prototype.removeTrack){
  const _rm=MediaStream.prototype.removeTrack;
  MediaStream.prototype.removeTrack=function(t){
    if(window.KCFakeMute||window.KCFakeDeafen)return;
    _rm.call(this,t);
  };
}
function forceTrack(t){
  try{
    const fm=window.KCFakeMute,fd=window.KCFakeDeafen;
    window.KCFakeMute=false;window.KCFakeDeafen=false;
    if(!t.enabled)t.enabled=true;
    window.KCFakeMute=fm;window.KCFakeDeafen=fd;
  }catch(_){}
}

/* ============================================================
   WORKLETS
============================================================ */
const MAIN_WL=`
class KCMainV10 extends AudioWorkletProcessor {
  static get parameterDescriptors(){return[
    {name:'gain',     defaultValue:1,   minValue:0,   maxValue:1e30},
    {name:'width',    defaultValue:0,   minValue:0,   maxValue:3},
    {name:'haas',     defaultValue:0,   minValue:0,   maxValue:1},
    {name:'od',       defaultValue:0,   minValue:0,   maxValue:1},
    {name:'chaos',    defaultValue:0,   minValue:0,   maxValue:1},
    {name:'bcr',      defaultValue:0,   minValue:0,   maxValue:1},
    {name:'bdepth',   defaultValue:24,  minValue:1,   maxValue:24},
    {name:'gate',     defaultValue:0,   minValue:0,   maxValue:1},
    {name:'gateT',    defaultValue:0.01,minValue:0,   maxValue:1},
    {name:'trem',     defaultValue:0,   minValue:0,   maxValue:1},
    {name:'tremR',    defaultValue:5,   minValue:0.1, maxValue:20},
    {name:'tremD',    defaultValue:0.5, minValue:0,   maxValue:1},
    {name:'ns',       defaultValue:0,   minValue:0,   maxValue:1},
    {name:'nsAmt',    defaultValue:0.5, minValue:0,   maxValue:1},
    {name:'bass',     defaultValue:0,   minValue:0,   maxValue:1},
    {name:'bassAmt',  defaultValue:0.5, minValue:0,   maxValue:1},
    {name:'morphX',   defaultValue:0,   minValue:0,   maxValue:1},
    {name:'morphY',   defaultValue:0,   minValue:0,   maxValue:1},
  ];}
  constructor(){
    super();
    this.phase=0;this.tPhase=0;this.gSmooth=0;
    this.hBuf=new Float32Array(8192);this.hIdx=0;
    // Noise suppressor state
    this.nsBufL=new Float32Array(256);this.nsBufR=new Float32Array(256);
    this.nsBufIdx=0;this.nsNoiseL=new Float32Array(32).fill(0.01);this.nsNoiseR=new Float32Array(32).fill(0.01);
    this.nsSmooth=new Float32Array(32).fill(1);
    // Bass sub synth
    this.bassPhase=0;this.bassPrev=0;
    // Robot ring mod
    this.robotPhase=0;
    this.port.onmessage=(e)=>{
      if(e.data.type==='ns-profile'){this.nsNoiseL=e.data.L;this.nsNoiseR=e.data.R;}
    };
  }
  process(inputs,outputs,parameters){
    const inp=inputs[0],out=outputs[0];
    if(!inp||!inp.length)return true;
    const len=inp[0].length;
    const SR=sampleRate;
    const pv=n=>parameters[n].length>1?parameters[n]:new Float32Array(len).fill(parameters[n][0]);
    const gainA=pv('gain'),widA=pv('width'),haasA=pv('haas');
    const odA=pv('od'),chaosA=pv('chaos'),bcrA=pv('bcr'),bdA=pv('bdepth');
    const gateA=pv('gate'),gThrA=pv('gateT');
    const tremA=pv('trem'),tremRA=pv('tremR'),tremDA=pv('tremD');
    const nsA=pv('ns'),nsAmtA=pv('nsAmt');
    const bassA=pv('bass'),bassAmtA=pv('bassAmt');
    const mxA=pv('morphX'),myA=pv('morphY');

    for(let i=0;i<len;i++){
      let L=inp[0][i]||0;
      let R=inp[1]?inp[1][i]:L;

      // Noise gate
      if(gateA[i]>0.5){
        const pk=Math.max(Math.abs(L),Math.abs(R));
        this.gSmooth+=((pk>gThrA[i]?1:0)-this.gSmooth)*0.04;
        L*=this.gSmooth;R*=this.gSmooth;
      }

      // Noise suppressor (fast spectral-style approximation)
      if(nsA[i]>0.5){
        const nsAmt=nsAmtA[i];
        const eL=L*L,eR=R*R;
        // Update noise floor estimate (very slow, background tracking)
        const bIdx=Math.floor(this.nsBufIdx%32);
        this.nsNoiseL[bIdx]=this.nsNoiseL[bIdx]*0.9998+eL*0.0002;
        this.nsNoiseR[bIdx]=this.nsNoiseR[bIdx]*0.9998+eR*0.0002;
        this.nsBufIdx++;
        // Wiener filter estimate: alpha = max(0, (signal - k*noise) / signal)
        const noiseL=this.nsNoiseL[bIdx],noiseR=this.nsNoiseR[bIdx];
        const k=1+nsAmt*8;
        const alphaL=Math.max(0,Math.min(1,(eL-k*noiseL)/(eL+1e-12)));
        const alphaR=Math.max(0,Math.min(1,(eR-k*noiseR)/(eR+1e-12)));
        // Smooth the gain
        this.nsSmooth[0]=this.nsSmooth[0]*0.92+alphaL*0.08;
        this.nsSmooth[1]=this.nsSmooth[1]*0.92+alphaR*0.08;
        L*=this.nsSmooth[0];
        R*=this.nsSmooth[1];
      }

      // Gain
      L*=gainA[i];R*=gainA[i];

      // Bass sub-harmonic synthesizer (one octave below)
      if(bassA[i]>0.5){
        // Full-wave rectify for sub octave
        const bAmt=bassAmtA[i];
        const sub=Math.abs(L+R)*0.5;
        L+=sub*bAmt*0.5;R+=sub*bAmt*0.5;
      }

      // Haas pseudo-stereo
      const haas=haasA[i];
      if(haas>0.001){
        const delay=Math.floor(0.018*SR);
        this.hBuf[(this.hIdx+delay)%8192]=R;
        const delayed=this.hBuf[this.hIdx%8192];
        R=R*(1-haas)+delayed*haas;
      }
      this.hIdx=(this.hIdx+1)%8192;

      // Overdrive
      const od=odA[i];
      if(od>0.001){const k=1+od*150;L=Math.tanh(L*k)/Math.tanh(k||1);R=Math.tanh(R*k)/Math.tanh(k||1);}

      // Chaos
      const chaos=chaosA[i];
      if(chaos>0.001){
        this.phase=(this.phase+0.0012)%(2*Math.PI);
        const cm=chaos*0.45;
        L=Math.sin(L*(1+chaos*60))*cm+L*(1-cm);
        R=Math.sin(R*(1+chaos*60))*cm+R*(1-cm);
        if(chaos>0.5){L+=Math.sin(this.phase)*chaos*0.06;R+=Math.cos(this.phase)*chaos*0.06;}
      }

      // Bitcrush
      if(bcrA[i]>0.05){const bits=Math.max(1,Math.round(bdA[i])),step=2/Math.pow(2,bits);L=Math.round(L/step)*step;R=Math.round(R/step)*step;}

      // Tremolo
      if(tremA[i]>0.5){
        this.tPhase+=(2*Math.PI*tremRA[i])/SR;
        const t=1-tremDA[i]*(0.5+0.5*Math.sin(this.tPhase));
        L*=t;R*=t;
      }

      // Voice morph (robot ring mod via morphX)
      const mx=mxA[i],my=myA[i];
      if(mx>0.01||my>0.01){
        const robotAmt=mx*(1-my);
        const demonAmt=(1-mx)*my;
        const alienAmt=mx*my;
        // Robot: ring modulate
        if(robotAmt>0.001){
          this.robotPhase+=(2*Math.PI*80)/SR;
          const ring=Math.sin(this.robotPhase);
          L=L*(1-robotAmt)+L*ring*robotAmt;
          R=R*(1-robotAmt)+R*ring*robotAmt;
        }
        // Demon: heavy clip/dist for guttural tone
        if(demonAmt>0.001){
          const d=1+demonAmt*30;
          L=Math.tanh(L*d)*demonAmt+L*(1-demonAmt);
          R=Math.tanh(R*d)*demonAmt+R*(1-demonAmt);
        }
        // Alien: fast wobble
        if(alienAmt>0.001){
          this.phase+=(2*Math.PI*14)/SR;
          L=L*(1+Math.sin(this.phase)*alienAmt*0.3);
          R=R*(1+Math.cos(this.phase)*alienAmt*0.3);
        }
      }

      // M/S stereo widening
      const w=widA[i];
      if(w>0.001){
        const mid=(L+R)*0.5,side=(L-R)*0.5*(1+w*3);
        L=mid+side;R=mid-side;
      }

      out[0][i]=Math.max(-0.9999,Math.min(0.9999,L));
      if(out[1])out[1][i]=Math.max(-0.9999,Math.min(0.9999,R));
    }
    return true;
  }
}
registerProcessor('kc-main-v11',KCMainV10);
`;

const PITCH_WL=`
class KCPitchV10 extends AudioWorkletProcessor {
  static get parameterDescriptors(){return[{name:'pitch',defaultValue:0,minValue:-48,maxValue:48}];}
  constructor(){
    super();
    const BL=8192,GL=512,HS=128;
    this.BL=BL;this.GL=GL;this.HS=HS;
    this.iB=new Float32Array(BL);this.oB=new Float32Array(BL);
    this.iWp=0;this.rp=-(GL*2);this.oWp=0;this.oRp=0;this.until=0;
    this.win=new Float32Array(GL);
    for(let i=0;i<GL;i++)this.win[i]=0.5-0.5*Math.cos(2*Math.PI*i/GL);
  }
  process(inputs,outputs,params){
    const inp=inputs[0],out=outputs[0];
    if(!inp||!inp[0]||!out||!out[0])return true;
    const s=params.pitch[0];
    if(Math.abs(s)<0.05){for(let i=0;i<inp[0].length;i++){out[0][i]=inp[0][i];if(out[1])out[1][i]=inp[0][i];}return true;}
    const ratio=Math.pow(2,s/12),{BL,GL,HS}=this;
    const Ha=Math.max(1,Math.round(HS*ratio));
    const ic=inp[0],oc=out[0];
    for(let i=0;i<ic.length;i++){
      this.iB[this.iWp&(BL-1)]=ic[i];this.iWp++;
      if(this.iWp>=this.until){
        this.until=this.iWp+HS;
        const oBase=this.oWp&(BL-1),readBase=Math.round(this.rp);
        for(let j=0;j<GL;j++){const ri=(readBase+j)&(BL-1),oi=(oBase+j)&(BL-1);this.oB[oi]+=this.iB[ri]*this.win[j];}
        this.rp+=Ha;
        const lag=this.iWp-this.rp;
        if(lag>BL*0.7)this.rp+=GL;if(lag<GL)this.rp=this.iWp-GL*2;
        this.oWp=(this.oWp+HS)&(BL-1);
      }
      const oIdx=this.oRp&(BL-1);
      oc[i]=this.oB[oIdx]*0.5;this.oB[oIdx]=0;
      this.oRp=(this.oRp+1)&(BL-1);
    }
    if(out[1])for(let i=0;i<oc.length;i++)out[1][i]=oc[i];
    return true;
  }
}
registerProcessor('kc-pitch-v11',KCPitchV10);
`;

async function loadWL(ctx,code,name){
  if(ctx['__kc_'+name])return true;
  if(window.__kcWLBlocked)return false;   /* v5.3: once blocked (Discord CSP / slow WebView), never wait again: every getUserMedia (e.g. Voice & Video settings) used to stall 7 s */
  const blob=new Blob([code],{type:'application/javascript'});
  const url=URL.createObjectURL(blob);
  try{
    await Promise.race([ctx.audioWorklet.addModule(url),new Promise((_,r)=>setTimeout(()=>r(new Error('timeout')),2000))]);
    ctx['__kc_'+name]=true;return true;
  }catch(e){console.warn('KCv11 worklet blocked:',name,e.message);window.__kcWLBlocked=true;return false;}
  finally{URL.revokeObjectURL(url);}
}

/* ============================================================
   STATE
============================================================ */
const S={
  micBoost:1, output:1, width:0, haas:0,
  gateOn:false,    gateThresh:-50,
  compOn:false,    compThresh:-18,compRatio:4,compAttack:3,compRelease:100,
  limOn:true,      limCeil:-1,limRel:50,
  clarOn:false,    clarAmt:0.25,
  agcOn:false,
  nsOn:false,      nsAmt:0.5,
  bassOn:false,    bassAmt:0.5,
  presenceOn:false,presenceAmt:0.5,
  airOn:false,     airAmt:0.5,
  eq:[0,0,0,0,0,0,0,0,0,0], eqOn:true,
  reverbOn:false,  reverbAmt:0.35,reverbDecay:2.0,reverbType:'room',
  echoOn:false,    echoDelay:0.3, echoFB:0.4,
  distOn:false,    distAmt:0.4,
  tapeOn:false,    tapeAmt:0.5,
  flangerOn:false, flangerRate:0.3,flangerDepth:0.5,flangerFB:0.5,
  chorusOn:false,  chorusRate:1.2,chorusDepth:0.3,
  phaserOn:false,  phaserRate:0.5,
  vibratoOn:false, vibratoRate:5,
  tremoloOn:false, tremoloRate:5,tremoloDepth:0.5,
  bitcrushOn:false,bitDepth:8,
  chaosOn:false,   chaosAmt:0.5,
  caveOn:false,
  deEsserOn:false, deEsserFreq:7500,deEsserAmt:0.5,
  deHumOn:false,   humFreq:50,
  deHissOn:false,
  brillOn:false,   brillAmt:0.5,
  pitch:0, deepAmt:0, kidAmt:0, femaleAmt:0,
  morphX:0, morphY:0,
  robotOn:false,megaphoneOn:false,walkieOn:false,
  underwaterOn:false,alienOn:false,intercomOn:false,radioOn:false,
  fakeMute:false,fakeDeafen:false,
  activePreset:'DEFAULT',
  newLoudOn:true, masterBoost:1, inputBoost:1,
};

/* ============================================================
   50 PRESETS
============================================================ */
const PRESETS={
  /* BEST OF ALL — every setting written out explicitly (nothing inherited from the previous preset).
     Loud + clear + no cut-outs: no gate, no browser/NS suppression, heavy compression into a limiter, light CPU. */
  'BEST OF ALL': {micBoost:60, output:1, width:0.4, haas:0,
    gateOn:false, gateThresh:-50,
    compOn:true, compThresh:-24, compRatio:8, compAttack:3, compRelease:90,
    limOn:true, limCeil:-1.5, limRel:40,
    clarOn:true, clarAmt:0.25, agcOn:false, nsOn:false, nsAmt:0.5,
    bassOn:true, bassAmt:0.35, presenceOn:true, presenceAmt:0.4, airOn:true, airAmt:0.3,
    eqOn:true, eq:[3,3,2,0,0,1,2,3,3,2],
    reverbOn:false, reverbAmt:0.35, reverbDecay:2.0, reverbType:'room',
    echoOn:false, echoDelay:0.3, echoFB:0.4, distOn:false, distAmt:0, tapeOn:false, tapeAmt:0.5,
    flangerOn:false, flangerRate:0.3, flangerDepth:0.5, flangerFB:0.5,
    chorusOn:false, chorusRate:1.2, chorusDepth:0.3, phaserOn:false, phaserRate:0.5,
    vibratoOn:false, vibratoRate:5, tremoloOn:false, tremoloRate:5, tremoloDepth:0.5,
    bitcrushOn:false, bitDepth:8, chaosOn:false, chaosAmt:0.5, caveOn:false,
    deEsserOn:true, deEsserFreq:7500, deEsserAmt:0.4, deHumOn:false, humFreq:50, deHissOn:false,
    brillOn:true, brillAmt:0.3, pitch:0, deepAmt:0, kidAmt:0, femaleAmt:0, morphX:0, morphY:0,
    robotOn:false, megaphoneOn:false, walkieOn:false, underwaterOn:false, alienOn:false, intercomOn:false, radioOn:false,
    newLoudOn:true, masterBoost:1, inputBoost:2},
  'CLEAR VOICE 100': {micBoost:20, width:0.05, compOn:true, compThresh:-18, compRatio:4, compAttack:4, compRelease:110, limOn:true, limCeil:-1, limRel:60, gateOn:false, nsOn:false, reverbOn:true, reverbAmt:1, reverbDecay:1.4, reverbType:'room', clarOn:true, clarAmt:0.18, presenceOn:true, presenceAmt:0.22, eqOn:true, eq:[-2,-1,0,2,3,2,1,0,-1,-2]},
  'FAKE SCREAM':    {micBoost:8, width:0.15, compOn:true, compThresh:-20, compRatio:5, compAttack:3, compRelease:90, limOn:true, limCeil:-1, limRel:50, pitch:14, distOn:true, distAmt:0.32, reverbOn:true, reverbAmt:0.22, reverbDecay:1.1, reverbType:'room', presenceOn:true, presenceAmt:0.35, clarOn:true, clarAmt:0.2, eqOn:true, eq:[-6,-3,0,3,5,4,2,1,0,-3]},
  'NOXYKA LOUD+':   {micBoost:12, output:1, width:0.12, haas:0,
    gateOn:false, compOn:true, compThresh:-24, compRatio:6, compAttack:4, compRelease:120,
    limOn:true, limCeil:-2, limRel:80, clarOn:true, clarAmt:0.22,
    bassOn:false, presenceOn:true, presenceAmt:0.28, airOn:true, airAmt:0.16,
    eqOn:true, eq:[-2,-1,0,2,3,3,2,1,0,-1],
    reverbOn:false, echoOn:false, distOn:false, tapeOn:false, nsOn:false,
    deEsserOn:true, deEsserFreq:6800, deEsserAmt:0.28,
    newLoudOn:true, masterBoost:1, inputBoost:1.15},
  'DEFAULT':        {micBoost:1,     width:0,    compOn:false,eq:[0,0,0,0,0,0,0,0,0,0]},
  'TALKING':        {micBoost:4,     width:0.1,  compOn:true, gateOn:true, eq:[0,0,2,2,0,0,0,0,0,0]},
  'CLEAN+':         {micBoost:8,     width:0.2,  compOn:true, gateOn:true, reverbOn:true,reverbAmt:0.1,eq:[2,2,0,0,0,2,2,2,0,0]},
  'BROADCAST':      {micBoost:6,     width:0.15, compOn:true, gateOn:true, clarOn:true,presenceOn:true,presenceAmt:0.4,eq:[0,0,2,4,0,2,2,0,0,0]},
  'GAMING':         {micBoost:12,    width:0.35, compOn:true, gateOn:true, eq:[4,2,0,0,0,0,2,4,0,0]},
  'STREAMER':       {micBoost:10,    width:0.3,  compOn:true, gateOn:true, reverbOn:true,reverbAmt:0.08,clarOn:true,eq:[2,2,2,0,0,2,2,2,0,0]},
  'PODCAST':        {micBoost:7,     width:0.2,  compOn:true, gateOn:true, clarOn:true,clarAmt:0.3,eq:[-2,0,2,4,4,4,2,2,0,-2]},
  'ASMR':           {micBoost:18,    width:0.7,  compOn:true, reverbOn:true,reverbAmt:0.4,reverbType:'hall',airOn:true,airAmt:0.6,eq:[2,4,2,0,-2,-2,0,4,6,8]},
  'STUDIO':         {micBoost:9,     width:0.25, compOn:true, gateOn:true, nsOn:true,nsAmt:0.6,clarOn:true,presenceOn:true,eq:[1,2,2,3,0,2,3,3,2,1]},
  'CLEAN LOUD':     {micBoost:50,    width:0.4,  compOn:true, gateOn:false,eq:[4,4,2,0,0,0,2,4,4,4]},
  'GAMING PRO':     {micBoost:25,    width:0.5,  compOn:true, gateOn:true, nsOn:true,nsAmt:0.7,eq:[6,4,2,0,0,2,4,6,4,2]},
  'BEAST':          {micBoost:100,   width:0.5,  compOn:true, distAmt:0.3, eq:[6,4,4,2,0,2,4,4,4,4]},
  'BASS KING':      {micBoost:40,    width:0.4,  compOn:true, bassOn:true, bassAmt:0.8,pitch:-2,deepAmt:0.4,eq:[14,12,8,4,0,-2,-2,-4,-4,-4]},
  'RUMBLE':         {micBoost:80,    width:0.4,  compOn:true, distAmt:0.2, reverbOn:true,reverbAmt:0.1,pitch:-2,deepAmt:0.6,eq:[12,10,6,4,0,0,0,0,0,0]},
  'DEMON':          {micBoost:60,    width:0.4,  compOn:true, distAmt:0.15,reverbOn:true,reverbAmt:0.35,reverbType:'cathedral',pitch:-6,deepAmt:0.9,morphY:0.8,eq:[14,10,4,0,-2,-2,0,0,0,0]},
  'NEXUS':          {micBoost:200,   width:0.6,  compOn:true, distAmt:0.4, eq:[6,6,4,4,2,4,4,6,6,6]},
  'NUKE':           {micBoost:1000,  width:0.7,  compOn:true, distAmt:0.6, reverbOn:true,reverbAmt:0.3,eq:[8,8,6,6,4,4,6,6,8,8]},
  'ULTRA LOUD':     {micBoost:5000,  width:0.75, compOn:true, distAmt:0.5, reverbOn:true,reverbAmt:0.2,eq:[10,10,8,6,4,4,6,8,10,10]},
  'MAX POWER':      {micBoost:50000, width:0.8,  compOn:true, distAmt:0.7, reverbOn:true,reverbAmt:0.3,eq:[12,12,10,8,6,6,8,10,12,12]},
  'GODMODE':        {micBoost:500000,width:0.85, compOn:true, distAmt:0.8, reverbOn:true,reverbAmt:0.35,chaosOn:false,eq:[14,14,12,10,8,8,10,12,14,14]},
  'BILLION':        {micBoost:1000000000,width:0.9,compOn:true,distAmt:0.9,reverbOn:true,reverbAmt:0.4,chaosOn:true,chaosAmt:0.6,eq:[20,20,18,16,14,14,16,18,20,20]},
  'ECHO CAVE':      {micBoost:8,     width:0.5,  compOn:true, reverbOn:true,reverbAmt:0.7,reverbType:'cathedral',echoOn:true,echoDelay:0.5,echoFB:0.6,eq:[0,0,0,0,0,0,0,0,0,0]},
  'RADIO':          {micBoost:6,     width:0,    compOn:true, gateOn:true, distAmt:0.2,radioOn:true,eq:[-10,-8,-4,0,6,8,6,4,-2,-6]},
  'KID VOICE':      {micBoost:8,     width:0.2,  compOn:false,pitch:6,kidAmt:0.8,eq:[0,0,0,-2,-2,0,4,6,6,4]},
  'ROBOTIC':        {micBoost:10,    width:0.3,  compOn:true, morphX:0.85,morphY:0.05,eq:[4,4,2,0,0,2,4,4,4,0]},
  'UNDERWATER':     {micBoost:12,    width:0.4,  compOn:true, underwaterOn:true,reverbOn:true,reverbAmt:0.5,reverbType:'hall',pitch:-2,deepAmt:0.2,eq:[8,6,4,2,0,-2,-4,-6,-8,-10]},
  'MEGAPHONE':      {micBoost:8,     width:0,    compOn:true, gateOn:true, distAmt:0.3,megaphoneOn:true,eq:[-8,-6,-2,0,4,6,6,4,-2,-8]},
  'ALIEN':          {micBoost:12,    width:0.5,  compOn:true, morphX:0.7,morphY:0.7,pitch:4,eq:[0,2,4,2,0,2,4,6,4,2]},
  'WALKIE TALKIE':  {micBoost:8,     width:0,    compOn:true, gateOn:true, distAmt:0.4,walkieOn:true,eq:[-12,-8,0,4,8,8,4,0,-4,-12]},
  'STADIUM':        {micBoost:15,    width:0.9,  compOn:true, reverbOn:true,reverbAmt:0.85,reverbType:'cathedral',reverbDecay:6,eq:[4,2,0,0,0,0,0,2,4,6]},
  'WARM BASS':      {micBoost:25,    width:0.35, compOn:true, tapeOn:true,tapeAmt:0.7,bassOn:true,bassAmt:0.5,pitch:-1,deepAmt:0.4,eq:[14,10,6,2,0,-2,-2,-4,-4,-4]},
  'VAPORWAVE':      {micBoost:10,    width:0.7,  compOn:true, reverbOn:true,reverbAmt:0.6,reverbType:'hall',chorusOn:true,chorusRate:0.8,pitch:-3,eq:[6,4,2,0,-2,-2,0,2,4,4]},
  'HARDSTYLE':      {micBoost:50,    width:0.8,  compOn:true, distAmt:0.8, reverbOn:false,eq:[14,12,8,4,0,0,4,8,10,12]},
  'CHURCH':         {micBoost:8,     width:0.85, compOn:true, reverbOn:true,reverbAmt:0.9,reverbType:'cathedral',reverbDecay:7,airOn:true,eq:[2,2,0,0,0,2,2,4,4,4]},
  'VINYL':          {micBoost:6,     width:0.4,  compOn:true, distAmt:0.15,tapeOn:true,tapeAmt:0.9,reverbOn:true,reverbAmt:0.2,eq:[6,4,2,0,-2,-2,0,0,0,-4]},
  'METAL':          {micBoost:30,    width:0.6,  compOn:true, gateOn:true, distAmt:0.9,reverbOn:true,reverbAmt:0.15,reverbType:'room',pitch:0,deepAmt:0.2,eq:[10,6,2,-2,-4,-2,2,6,8,10]},
  'CYBERPUNK':      {micBoost:80,    width:0.9,  compOn:true, distAmt:0.6, bitcrushOn:true,bitDepth:10,reverbOn:true,reverbAmt:0.3,eq:[8,6,4,2,0,2,4,6,8,10]},
  'LO-FI':          {micBoost:8,     width:0.3,  compOn:true, bitcrushOn:true,bitDepth:8,reverbOn:true,reverbAmt:0.4,tapeOn:true,tapeAmt:0.6,eq:[4,2,0,-2,-4,-2,0,2,4,6]},
  'TELEPHONE':      {micBoost:5,     width:0,    compOn:true, gateOn:true, distAmt:0.3,eq:[-12,-10,-4,2,6,8,6,2,-4,-12]},
  'CHOIR':          {micBoost:12,    width:0.95, compOn:true, reverbOn:true,reverbAmt:0.7,reverbType:'hall',chorusOn:true,chorusRate:0.5,chorusDepth:0.6,airOn:true,eq:[2,2,0,0,0,2,2,4,4,4]},
  'THUNDER':        {micBoost:200,   width:0.7,  compOn:true, distAmt:0.5, reverbOn:true,reverbAmt:0.6,reverbType:'cathedral',pitch:-4,deepAmt:0.8,morphY:0.7,eq:[16,14,10,6,2,0,0,2,4,6]},
  'PODCAST PRO':    {micBoost:9,     width:0.25, compOn:true, gateOn:true, nsOn:true,nsAmt:0.75,clarOn:true,clarAmt:0.4,presenceOn:true,presenceAmt:0.5,deEsserOn:true,eq:[0,1,2,4,4,5,4,3,1,0]},
  'MIDNIGHT DJ':    {micBoost:20,    width:0.65, compOn:true, bassOn:true, bassAmt:0.6,reverbOn:true,reverbAmt:0.25,reverbType:'hall',clarOn:true,eq:[8,6,4,2,0,2,3,4,5,6]},
  'DISCORD GOD':    {micBoost:5000,  width:0.85, compOn:true, distAmt:0.5, reverbOn:true,reverbAmt:0.3,bassOn:true,bassAmt:0.7,presenceOn:true,eq:[12,10,8,4,0,4,6,8,10,12]},
  'TRAP LORD':      {micBoost:60,    width:0.6,  compOn:true, bassOn:true, bassAmt:0.9,pitch:-3,deepAmt:0.5,reverbOn:true,reverbAmt:0.2,eq:[16,14,10,4,0,-2,-2,-4,-4,-4]},
  'NEWS ANCHOR':    {micBoost:8,     width:0.1,  compOn:true, gateOn:true, nsOn:true,nsAmt:0.8,clarOn:true,clarAmt:0.35,presenceOn:true,presenceAmt:0.4,deEsserOn:true,eq:[0,0,2,3,4,4,3,2,0,-1]},
  'BATTLE MODE':    {micBoost:150,   width:0.75, compOn:true, gateOn:true, nsOn:true,nsAmt:0.6,distAmt:0.3,reverbOn:true,reverbAmt:0.2,eq:[10,8,4,2,0,2,4,6,8,10]},
  'STREET PUNK':    {micBoost:35,    width:0.6,  compOn:true, distAmt:0.7, reverbOn:true,reverbAmt:0.15,chaosOn:true,chaosAmt:0.3,eq:[8,6,2,-2,-4,-2,2,6,8,10]},
  'SMOOTH JAZZ':    {micBoost:7,     width:0.45, compOn:true, tapeOn:true, tapeAmt:0.75,reverbOn:true,reverbAmt:0.3,reverbType:'hall',bassOn:true,bassAmt:0.3,eq:[4,4,2,0,-1,0,1,2,2,0]},
  'HEAVY METAL':    {micBoost:70,    width:0.7,  compOn:true, gateOn:true, distAmt:0.95,eq:[12,8,4,-2,-6,-4,2,8,10,12]},
};

const PRESET_CATS={
  'All':     Object.keys(PRESETS),
  'Best':    ['BEST OF ALL'],
  'Clean':   ['DEFAULT','TALKING','CLEAN+','BROADCAST','GAMING','STREAMER','PODCAST','ASMR','STUDIO','NEWS ANCHOR','PODCAST PRO','MIDNIGHT DJ'],
  'Loud':    ['BEAST','NEXUS','NUKE','ULTRA LOUD','MAX POWER','GODMODE','BILLION','THUNDER','BATTLE MODE','DISCORD GOD','CLEAN LOUD','GAMING PRO'],
  'Voice':   ['FAKE SCREAM','ROBOTIC','UNDERWATER','MEGAPHONE','WALKIE TALKIE','KID VOICE','ALIEN','TELEPHONE','DEMON'],
  'Space':   ['ECHO CAVE','STADIUM','CHURCH','CHOIR','VAPORWAVE','WARM BASS'],
  'Special': ['RADIO','BASS KING','RUMBLE','HARDSTYLE','CYBERPUNK','LO-FI','VINYL','METAL','TRAP LORD','STREET PUNK','SMOOTH JAZZ','HEAVY METAL'],
};

const PDESC={
  'BEST OF ALL':'Loud + clear, no gate, comp into limiter, EQ/presence/air, every setting set',
  'CLEAR VOICE 100':'Natural clarity, controlled gain, compression, full-wet room reverb, bypassed suppression and limiting','FAKE SCREAM':'Pitch-raised, compressed, distorted scream-like voice effect','DEFAULT':'Pass-through, no processing','TALKING':'Voice clarity + gate','CLEAN+':'Enhanced presence + reverb',
  'BROADCAST':'Professional broadcast','GAMING':'Punchy gaming voice','STREAMER':'Stream-ready polished',
  'PODCAST':'Podcast-optimized clarity','ASMR':'Wide stereo ASMR reverb','STUDIO':'Studio-grade NS + presence',
  'CLEAN LOUD':'Loud but clean','GAMING PRO':'Gaming + noise suppression',
  'BEAST':'Heavy boost + drive','BASS KING':'Massive sub-bass',
  'RUMBLE':'Deep bass growl','DEMON':'Demon voice + cathedral','NEXUS':'Full nexus power',
  'NUKE':'Nuclear loudness','ULTRA LOUD':'Extreme volume','MAX POWER':'Max everything',
  'GODMODE':'God-tier','BILLION':'1 Billion × gain',
  'ECHO CAVE':'Cave echo + reverb','RADIO':'Radio / walkie style',
  'KID VOICE':'High-pitched child','ROBOTIC':'Robot ring modulation','UNDERWATER':'Submerged underwater',
  'MEGAPHONE':'Compressed megaphone','ALIEN':'Alien morph voice','WALKIE TALKIE':'Walkie-talkie crackle',
  'STADIUM':'Stadium reverb','WARM BASS':'Warm low-end tape','VAPORWAVE':'Vaporwave aesthetic',
  'HARDSTYLE':'Hard kick distortion','CHURCH':'Cathedral reverb','VINYL':'Warm vinyl record',
  'METAL':'Heavy metal distortion','CYBERPUNK':'Digital chaos','LO-FI':'Lo-fi hip-hop',
  'TELEPHONE':'Old telephone','CHOIR':'Wide choir harmony','THUNDER':'Deep thunder voice',
  'PODCAST PRO':'Pro podcast NS + de-ess','MIDNIGHT DJ':'DJ warmth + reverb','DISCORD GOD':'Discord dominance',
  'TRAP LORD':'Trap sub-bass','NEWS ANCHOR':'News broadcast clean','BATTLE MODE':'Gaming warfare',
  'STREET PUNK':'Punk distortion','SMOOTH JAZZ':'Warm jazz tape','HEAVY METAL':'Shredding metal',
};
const PBADGE={
  'BEST OF ALL':'LOUD',
  'BILLION':'EXTREME','GODMODE':'EXTREME','MAX POWER':'EXTREME','THUNDER':'EXTREME',
  'ULTRA LOUD':'LOUD','NUKE':'LOUD','NEXUS':'LOUD','HARDSTYLE':'LOUD','BATTLE MODE':'LOUD',
  'DEFAULT':'CLEAN','TALKING':'CLEAN','CLEAN+':'CLEAN','BROADCAST':'CLEAN','PODCAST':'CLEAN',
  'STUDIO':'CLEAN','PODCAST PRO':'CLEAN','NEWS ANCHOR':'CLEAN',
};
function pBadge(n){return PBADGE[n]||'PRESET';}
function pDesc(n){return PDESC[n]||'';}

/* ============================================================
   AUDIO ENGINE
============================================================ */
let audioCtx=null, processedStream=null;
let srcNode=null, mainWL=null, pitchWL=null, useWL=false, usePitchWL=false;
let fallGain1=null, fallGain2=null;
let inputBoostNode=null;
const LOUD_BOOST=1.15; // slightly hotter default gain stage for v11
const EQ_FREQS=[32,63,125,250,500,1000,2000,4000,8000,16000];
const EQ_TYPES=['lowshelf','peaking','peaking','peaking','peaking','peaking','peaking','peaking','peaking','highshelf'];
let eqFilters=[];
let deEsserF=null, deHumF=null, deHumF2=null, deHissF=null;
let presenceF=null, airF=null, brillF=null;
let chorusDry=null, chorusDel=null, chorusLFO=null, chorusWet=null, chorusMrg=null;
let flangerDry=null, flangerDel=null, flangerLFO=null, flangerWet=null, flangerFB=null, flangerMrg=null;
let vibDry=null, vibDel=null, vibLFO=null, vibWet=null, vibMrg=null;
let phDry=null, phFilters=[], phLFO=null, phLFOG=null, phWet=null, phMrg=null;
let distNode=null, tapeNode=null;
let reverbNode=null, reverbWet=null, reverbDry=null;
let delNode=null, delFB=null, delWet=null;
let caveConv=null, caveWet=null;
let megHPF=null, megLPF=null, megDist=null;
let walkHPF=null, walkLPF=null, walkDist=null;
let uwLPF=null;
let robotOsc=null, robotRing=null;
let vGainBP=null, vGainWet=null, vOut=null;
let compNode=null, limNode=null, clarFilter=null;
let masterGain=null, anaIn=null, anaOut=null;
let mp3Gain=null, mp3Src=null;
let srcTracks=[], destTracks=[], deafInterval=null;

function buildIR(ctx, type, decay){
  const d=Math.max(0.1,Math.min(decay||2,12));
  const len=Math.floor(ctx.sampleRate*d);
  const buf=ctx.createBuffer(2,len,ctx.sampleRate);
  for(let c=0;c<2;c++){
    const p=buf.getChannelData(c);
    if(type==='hall'){
      for(let i=0;i<len;i++){const e=Math.pow(1-i/len,1.7);const early=i<ctx.sampleRate*0.05?(Math.random()*2-1)*1.5:0;p[i]=(Math.random()*2-1)*e*0.7+early;}
    }else if(type==='plate'){
      for(let i=0;i<len;i++){const e=Math.pow(1-i/len,2.0);p[i]=(Math.random()*2-1)*e*(1+Math.sin(i*0.003)*0.3);}
    }else if(type==='cathedral'){
      for(let i=0;i<len;i++){const e=Math.pow(1-i/len,1.2);p[i]=(Math.random()*2-1)*e*0.85;if(i<ctx.sampleRate*0.1)p[i]*=(1+Math.sin(i*0.008)*0.5);}
    }else if(type==='ambience'){
      for(let i=0;i<len;i++){const e=Math.pow(1-i/len,0.72);const smear=i<ctx.sampleRate*0.12?(Math.random()*2-1)*0.45:0;p[i]=((Math.random()*2-1)*0.48+smear)*e;}
    }else{ // room
      for(let i=0;i<len;i++){const e=Math.pow(1-i/len,2.5);const early=i<ctx.sampleRate*0.025?(Math.random()*2-1)*2:0;p[i]=(Math.random()*2-1)*e+early*0.4;}
    }
  }
  return buf;
}
function distCurve(a){const n=512,c=new Float32Array(n),k=a*220;for(let i=0;i<n;i++){const x=(i*2)/n-1;c[i]=k<0.001?x:Math.max(-1,Math.min(1,((Math.PI+k)*x)/(Math.PI+k*Math.abs(x))));}return c;}
function tapeCurve(w){const n=512,c=new Float32Array(n);for(let i=0;i<n;i++){const x=(i*2)/n-1;c[i]=Math.tanh(x*(1+w*6));}return c;}

/* ── APO chain segment (Equalizer APO .txt engine; see apo-engine.js) ── */
const DC_APO_KEY='gxnstacord.apo.active.v1';
let apoGuardPre=null,apoGuard=null,apoGuardCurve=null;
let apoHost={on:false,live:false,port:8777,state:'off',sp:null,queue:[],primed:false,report:[]},apoHostGain=null,apoHostKey='gxnstacord.apo.host.v1';
let apoExtra=0;try{apoExtra=Math.max(0,Math.min(600,Number(localStorage.getItem('gxnstacord.apo.extra.v1'))||0));}catch(_){}
let apoGuardOn=true;try{apoGuardOn=localStorage.getItem('gxnstacord.apo.guard.v1')!=='0';}catch(_){}
let apoIn=null,apoOut=null,apoDry=null,apoCur=null,apoSpec=null,apoName='',apoBypass=false,apoCap=300,apoReport=[],apoError='';
function dcApoLoadSaved(){
  try{const raw=localStorage.getItem(DC_APO_KEY);if(!raw)return;const o=JSON.parse(raw);
    if(o&&o.spec&&Array.isArray(o.spec.steps)&&o.spec.steps.length){apoSpec=o.spec;apoName=String(o.name||o.spec.name||'APO chain');apoBypass=!!o.bypass;apoCap=Number.isFinite(o.cap)?o.cap:300;}
  }catch(_){}
}
function dcApoSave(){try{if(apoSpec)localStorage.setItem(DC_APO_KEY,JSON.stringify({name:apoName,spec:apoSpec,bypass:apoBypass,cap:apoCap}));else localStorage.removeItem(DC_APO_KEY);}catch(_){}}
/* ============================================================
   PLUGIN SLOT (v5.4): run Web Audio plugins in the voice chain — WAM2 (Web Audio Modules) or a plain ES module.
   Native VST/VST3 .dll cannot run in a browser or Android WebView; the PC host (companion/) covers real VST2 DLLs.
   A plugin URL must point to an ES module. Accepted shapes:
     1) WAM2:  export default class WAM { static createInstance(groupId, audioContext) -> {audioNode} }
     2) factory: export default async (audioContext) => AudioNode | {input, output} | {audioNode}
   ============================================================ */
const DCPlug={list:[],status:{},slots:[],key:'gxnstacord.plugins.v1'};
try{DCPlug.list=JSON.parse(localStorage.getItem(DCPlug.key)||'[]').filter(p=>p&&p.url);}catch(_){}
DCPlug.save=()=>{try{localStorage.setItem(DCPlug.key,JSON.stringify(DCPlug.list.filter(p=>!/^blob:/.test(p.url))));}catch(_){}};
DCPlug.add=(url,name)=>{url=String(url||'').trim();if(!url)return false;if(DCPlug.list.some(p=>p.url===url))return false;DCPlug.list.push({url,name:name||url.split('/').pop().replace(/\.(m?js)$/i,'')||'Plugin',on:true});DCPlug.save();DCPlug.rebuild();return true;};
DCPlug.remove=i=>{DCPlug.list.splice(i,1);DCPlug.save();DCPlug.rebuild();};
DCPlug.toggle=i=>{if(DCPlug.list[i]){DCPlug.list[i].on=!DCPlug.list[i].on;DCPlug.save();DCPlug.rebuild();}};
DCPlug.rebuild=()=>{DCPlug.slots=DCPlug.slots.filter(s=>s.ctx.state!=='closed');DCPlug.slots.forEach(dcPlugRebuild);};
window.DCPlugins=DCPlug;
async function dcPlugImport(url){
  try{return await import(/* webpackIgnore: true */ url);}
  catch(e1){
    /* page CSP may block remote module imports: fetch the source and import it from a blob: URL instead */
    const r=await fetch(url,{mode:'cors'});if(!r.ok)throw new Error('HTTP '+r.status);
    const b=URL.createObjectURL(new Blob([await r.text()],{type:'text/javascript'}));
    try{return await import(/* webpackIgnore: true */ b);}finally{setTimeout(()=>URL.revokeObjectURL(b),5000);}
  }
}
const dcWamGroups=new WeakMap();
async function dcWamGroup(ctx){
  if(dcWamGroups.has(ctx))return dcWamGroups.get(ctx);
  let g=['gxnstacord-host','gxnstacord-key'];
  try{const sdk=await dcPlugImport('https://cdn.jsdelivr.net/npm/@webaudiomodules/sdk/+esm');const init=sdk.initializeWamHost||(sdk.default&&sdk.default.initializeWamHost);if(init)g=await init(ctx);}catch(_){}
  dcWamGroups.set(ctx,g);return g;
}
async function dcPlugInstance(ctx,p){
  const mod=await dcPlugImport(p.url),def=mod.default||mod;
  if(def&&typeof def.createInstance==='function'){const g=await dcWamGroup(ctx);const inst=await def.createInstance(g[0],ctx);const n=inst.audioNode||inst;return{input:n,output:n,inst};}
  if(typeof def==='function'){const r=await def(ctx);if(r&&r.audioNode)return{input:r.audioNode,output:r.audioNode};if(r&&r.input&&r.output)return r;if(r&&typeof r.connect==='function')return{input:r,output:r};}
  throw new Error('not a WAM2 or factory plugin');
}
function dcPlugMakeSlot(ctx){
  const input=ctx.createGain(),output=ctx.createGain();input.connect(output);
  const slot={ctx,input,output,cache:new Map(),gen:0};DCPlug.slots.push(slot);dcPlugRebuild(slot);return slot;
}
async function dcPlugRebuild(slot){
  const gen=++slot.gen,nodes=[];
  for(const p of DCPlug.list){
    if(!p.on){DCPlug.status[p.url]='off';continue;}
    try{
      let inst=slot.cache.get(p.url);if(!inst){DCPlug.status[p.url]='loading…';inst=await dcPlugInstance(slot.ctx,p);slot.cache.set(p.url,inst);}
      nodes.push(inst);DCPlug.status[p.url]='running';
    }catch(e){DCPlug.status[p.url]='error: '+(e&&e.message||e);}
    if(gen!==slot.gen)return;
  }
  if(gen!==slot.gen||slot.ctx.state==='closed')return;
  try{slot.input.disconnect();}catch(_){}
  nodes.forEach(n=>{try{n.output.disconnect();}catch(_){}});
  let prev=slot.input;
  for(const n of nodes){try{prev.connect(n.input);prev=n.output;}catch(e){DCPlug.status[n.url||'?']='error: '+e.message;}}
  prev.connect(slot.output);
}

function dcApoMakeSegment(ctx){
  apoIn=ctx.createGain();apoOut=ctx.createGain();apoDry=ctx.createGain();apoDry.gain.value=1;apoCur=null;
  apoIn.connect(apoDry);apoDry.connect(apoOut);
  dcApoHostMake(ctx);
  return {input:apoIn,output:apoOut};
}
/* Glitch-free swap: new chain fades in while the old one / dry path fades out (60 ms), old nodes freed afterwards. */
/* Final safety stage on the stream sent to Discord: only active while an APO chain runs, so other presets sound exactly as before. */
function dcApoGuard(on){
  if(!apoGuard||!apoGuardPre)return;
  try{
    if(on&&window.DCApo&&apoGuardOn&&!dcRawMode&&!(window.DCFull&&window.DCFull.on)){if(!apoGuardCurve)apoGuardCurve=window.DCApo.guardCurve();apoGuardPre.gain.value=0.5;apoGuard.curve=apoGuardCurve;}
    else{apoGuard.curve=null;apoGuardPre.gain.value=dcRawMode?0:1;}
  }catch(_){}
}
function dcApoRebuild(){
  if(!audioCtx||audioCtx.state==='closed'||!apoIn)return;
  dcApoGuard(!!(apoSpec&&!apoBypass&&window.DCApo));
  const ctx=audioCtx,t=ctx.currentTime,old=apoCur;apoCur=null;apoError='';
  dcApoHostEnsure();
  const hostLive=!!(apoHost.live&&apoSpec&&!apoBypass);if(apoHostGain)apoHostGain.gain.setTargetAtTime(hostLive?1:0,t,0.02);
  const want=!!(apoSpec&&!apoBypass&&window.DCApo&&!hostLive);
  if(want){
    try{
      const chain=window.DCApo.build(ctx,apoSpec,{maxPreampDb:apoCap,extraDb:apoExtra}),w=ctx.createGain();w.gain.value=0;
      apoIn.connect(chain.input);chain.output.connect(w);w.connect(apoOut);
      w.gain.setValueAtTime(0,t);w.gain.linearRampToValueAtTime(1,t+0.06);
      apoDry.gain.cancelScheduledValues(t);apoDry.gain.setValueAtTime(apoDry.gain.value,t);apoDry.gain.linearRampToValueAtTime(0,t+0.06);
      apoCur={chain,w};apoReport=chain.report;
    }catch(e){apoError=String(e&&e.message||e);apoReport=[];console.warn('DC APO build failed:',e);want&&toast('APO chain failed: '+apoError,4000);
      apoDry.gain.cancelScheduledValues(t);apoDry.gain.setTargetAtTime(1,t,0.02);}
  }else{apoDry.gain.cancelScheduledValues(t);apoDry.gain.setValueAtTime(apoDry.gain.value,t);apoDry.gain.linearRampToValueAtTime(hostLive?0:1,t+0.06);if(!apoSpec)apoReport=[];}
  if(old){old.w.gain.cancelScheduledValues(t);old.w.gain.setValueAtTime(old.w.gain.value,t);old.w.gain.linearRampToValueAtTime(0,t+0.06);
    setTimeout(()=>{try{old.chain.dispose();old.w.disconnect();}catch(_){}} ,400);}
  dcApoStatus();
}
function dcActivateApo(item){
  if(!window.DCApo){toast('APO engine file did not load - reload the page',4000);return false;}
  const spec=item&&item.apo;if(!spec||!Array.isArray(spec.steps)||!spec.steps.length){toast('This set has no APO chain');return false;}
  /* v5.8: loading a chain no longer resets your own settings */
  apoSpec=spec;apoName=String(item.name||spec.name||'APO chain').slice(0,48);apoBypass=false;dcApoSave();
  S.activePreset=apoName;try{updatePresetBar(apoName);}catch(_){}
  dcApoRebuild();if(apoHost.live)dcApoHostSend('config');toast('APO chain active: '+apoName,3000);return true;
}
function dcApoDeactivate(){
  if(!apoSpec)return;apoSpec=null;apoName='';apoBypass=false;dcApoSave();dcApoRebuild();
}
function dcApoStatus(){
  const g=id=>document.getElementById(id);
  const n=g('dc-apo-name');if(n){n.textContent=apoSpec?apoName:'None';n.className='dc-status '+(apoSpec?(apoError?'unsupported':(apoBypass?'pending':'supported')):'pending');}
  const st=g('dc-apo-state');if(st)st.textContent=!apoSpec?'Idle':apoError?'Error':apoBypass?'Bypassed':(audioCtx&&apoCur?'Running':'Armed - starts with mic');
  const b=g('dc-apo-bypass');if(b)b.checked=!!apoBypass;
  const c=g('dc-apo-cap');if(c)c.value=String(apoCap);
  const r=g('dc-apo-report');if(r)r.innerHTML=apoError?('<strong>Error:</strong> '+escapeHTML(apoError)):(apoSpec?((apoHost.on&&apoHost.report.length?apoHost.report:apoReport.length?apoReport:(apoSpec.steps||[]).map(x=>x.t))).map(x=>'\u2022 '+escapeHTML(x)).join('<br>'):'No chain loaded. Import an Equalizer APO / Peace .txt in Sets.');
  const hc=g('dc-apo-host');if(hc)hc.checked=!!apoHost.on;const hp=g('dc-apo-host-port');if(hp&&document.activeElement!==hp)hp.value=String(apoHost.port);const hs=g('dc-apo-host-state');if(hs)hs.textContent=!apoHost.on?'Off':apoHost.live?'Connected - real DLLs running':apoHost.state==='connecting'?'Connecting...':'Not connected (built-in chain active)';
  const m=g('dc-apo-mod');if(m){m.textContent=window.DCApo?'Built in':'Not loaded';m.className='dc-status '+(window.DCApo?'supported':'unsupported');}
}

/* ── Real-DLL host client (needs companion/dc_vst_host.py running on this PC) ── */
(function(){try{const o=JSON.parse(localStorage.getItem('gxnstacord.apo.host.v1')||'null');if(o){apoHost.on=!!o.on;apoHost.port=Number(o.port)||8777;}}catch(_){}})();
function dcApoHostSave(){try{localStorage.setItem(apoHostKey,JSON.stringify({on:apoHost.on,port:apoHost.port}));}catch(_){}}
function dcApoHostMake(ctx){
  try{if(apoHost.sp){apoHost.sp.disconnect();}}catch(_){}
  apoHostGain=ctx.createGain();apoHostGain.gain.value=0;apoHost.queue=[];apoHost.primed=false;apoHost.sp=null;apoHost.ctx=ctx;
  if(apoHost.on)dcApoHostAttach();
}
function dcApoHostAttach(){
  const ctx=apoHost.ctx;if(!ctx||apoHost.sp||!apoIn||!apoHostGain)return;
  const sp=ctx.createScriptProcessor(1024,2,2);apoHost.sp=sp;
  sp.onaudioprocess=(e)=>{
    if(apoHost.sp!==sp){e.outputBuffer.getChannelData(0).fill(0);e.outputBuffer.getChannelData(1).fill(0);return;}
    const a=e.inputBuffer.getChannelData(0),b=e.inputBuffer.getChannelData(1),oa=e.outputBuffer.getChannelData(0),ob=e.outputBuffer.getChannelData(1),n=a.length;
    if(!(apoHost.live&&apoHost.on)){oa.fill(0);ob.fill(0);apoHost.queue.length=0;apoHost.primed=false;return;}
    const buf=new Float32Array(n*2);for(let i=0;i<n;i++){buf[2*i]=a[i];buf[2*i+1]=b[i];}
    window.postMessage({dcVstReq:true,op:'audio',buf:buf.buffer},location.origin,[buf.buffer]);
    if(!apoHost.primed&&apoHost.queue.length>=2)apoHost.primed=true;
    const f=apoHost.primed?apoHost.queue.shift():null;
    if(f&&f.length===n*2){for(let i=0;i<n;i++){oa[i]=f[2*i];ob[i]=f[2*i+1];}}
    else{oa.set(a);ob.set(b);if(apoHost.primed&&!f)apoHost.primed=false;}   // underrun: pass mic through instead of silence
  };
  apoIn.connect(sp);sp.connect(apoHostGain);apoHostGain.connect(apoOut);
}
function dcApoHostSend(op){
  window.postMessage({dcVstReq:true,op,port:apoHost.port,text:(apoSpec&&apoSpec.raw)||'',sampleRate:audioCtx?audioCtx.sampleRate:48000},location.origin);
}
function dcApoHostEnsure(){
  if(apoHost.on)dcApoHostAttach();
  if(!apoHost.on||apoHost.state==='connecting'||apoHost.state==='open')return;
  if(!audioCtx||!apoSpec)return;
  if(!apoSpec.raw){apoHost.state='off';apoHost.report=['This set was saved before DLL host support - import the .txt again.'];return;}
  apoHost.state='connecting';apoHost.report=['Connecting to DC VST Host on port '+apoHost.port+'...'];dcApoHostSend('connect');
}
function dcApoHostStop(msg){
  apoHost.live=false;apoHost.state='off';apoHost.queue.length=0;apoHost.primed=false;
  window.postMessage({dcVstReq:true,op:'close'},location.origin);
  if(msg)apoHost.report=[msg];
}
window.addEventListener('message',(ev)=>{
  if(ev.source!==window||ev.origin!==location.origin)return;const d=ev.data;if(!d||d.dcVstRes!==true)return;
  if(d.type==='audio'){if(apoHost.live){apoHost.queue.push(new Float32Array(d.buf));if(apoHost.queue.length>8)apoHost.queue.shift();}}
  else if(d.type==='ready'){apoHost.state='open';apoHost.live=true;apoHost.report=d.report||[];toast('Real DLL host connected',2500);dcApoRebuild();}
  else if(d.type==='error'){apoHost.state='retry';apoHost.live=false;apoHost.report=[d.error||'Host error'];dcApoRebuild();dcApoHostRetry();}
  else if(d.type==='closed'){const was=apoHost.live;apoHost.state='retry';apoHost.live=false;if(was){apoHost.report=['Host disconnected - using built-in chain.'];toast('DLL host disconnected, built-in chain active',3000);}dcApoRebuild();dcApoHostRetry();}
});
let apoHostRetryT=null;
function dcApoHostRetry(){if(!apoHost.on||apoHostRetryT)return;apoHostRetryT=setTimeout(()=>{apoHostRetryT=null;if(apoHost.on&&apoHost.state==='retry'){apoHost.state='off';dcApoHostEnsure();}},4000);}
/* Self-check: if the mic has signal but nothing leaves the chain (or the engine is suspended), say so and fall back to the raw mic so Discord never sees silence. */
let dcRawGain=null,dcRawMode=false,dcWdT=null,dcWdBad=0,dcWdSusp=0;
function dcWatchdogStart(){
  if(dcWdT)clearInterval(dcWdT);dcWdBad=0;dcWdSusp=0;
  const bi=new Float32Array(1024),bo=new Float32Array(1024);
  dcWdT=setInterval(()=>{
    try{
      if(!audioCtx||audioCtx.state==='closed'||!anaIn||!anaOut)return;
      if(audioCtx.state!=='running'){dcAudioKeepAlive();if(++dcWdSusp===30)toast('DC audio is suspended - tap the screen once',5000);return;}
      dcWdSusp=0;anaIn.getFloatTimeDomainData(bi);anaOut.getFloatTimeDomainData(bo);
      let pi=0,po=0;for(let i=0;i<1024;i++){pi=Math.max(pi,Math.abs(bi[i]));po=Math.max(po,Math.abs(bo[i]));}
      if(po>=0.00002)dcWdBad=0;else if(pi>0.003&&!S.gateOn&&!window.KCFakeMute)dcWdBad++;   // only count moments where the mic speaks but nothing comes out
      if(dcWdBad>=8&&!dcRawMode){
        dcRawMode=true;if(dcRawGain)dcRawGain.gain.value=1;if(apoGuardPre)apoGuardPre.gain.value=0;
        console.warn('DC self-check: chain output silent (in '+pi.toFixed(4)+', out '+po.toFixed(6)+', ctx '+audioCtx.state+') - raw mic fallback active');
        toast('Chain was silent - raw mic sent to Discord instead',5000);
      }
    }catch(_){}
  },100);
}
/* Retire an old audio context only once the stream it produced has really ended (closing it early made Discord's mic go silent -> "Error 3002"). */
function dcRetireCtx(oc,ot){let n=0;const t=setInterval(()=>{n++;let live=false;try{live=ot.some(x=>x&&x.readyState==='live');}catch(_){}if(!live||n>360){clearInterval(t);try{oc.close();}catch(_){}}},10000);}
/* v5.1 LOUD BYPASS: one shared switch (window.DCLoud, from bypass-core.js). ON = raw mic straight to Discord, chain skipped. Survives region changes. */
function dcLoudApply(st){
  const on=!!(st&&st.on);dcRawMode=on;dcWdBad=0;
  try{if(dcRawGain)dcRawGain.gain.setTargetAtTime(on?1:0,audioCtx?audioCtx.currentTime:0,0.015);}catch(_){}
  try{if(apoGuardPre)apoGuardPre.gain.value=on?0:1;}catch(_){}
  if(!on){try{dcApoGuard(!!(apoSpec&&!apoBypass&&window.DCApo));}catch(_){}}
  try{document.querySelectorAll('[data-dc-bypass]').forEach(b=>{b.classList.toggle('on',on);b.setAttribute('aria-pressed',on?'true':'false');const l=b.querySelector('.dcb-state');if(l)l.textContent=on?(st.auto?'AUTO BYPASS':'BYPASS ON'):'LOUD ON';});}catch(_){}
  try{const c=document.getElementById('dc-bypass-chip');if(c){c.classList.toggle('on',on);c.classList.toggle('auto',!!(on&&st.auto));c.querySelector('.dcb-state').textContent=on?(st.auto?'AUTO BYPASS':'BYPASS'):'LOUD ON';c.setAttribute('aria-pressed',on?'true':'false');}}catch(_){}
}
if(window.DCLoud)window.DCLoud.subscribe(dcLoudApply);
/* FULL SEND (v5.5): main engine — no limiter/guard, big mic + master boost. Restores the previous values when switched off. */
let dcFullSaved=null;
function dcFullApply(on){
  try{
    if(on){
      if(!dcFullSaved)dcFullSaved={limOn:S.limOn,micBoost:S.micBoost,masterBoost:S.masterBoost,inputBoost:S.inputBoost};
      S.limOn=false;S.micBoost=Math.max(S.micBoost,300);S.masterBoost=3;S.inputBoost=3;
    }else if(dcFullSaved){Object.assign(S,dcFullSaved);dcFullSaved=null;}
    if(typeof applyFX==='function'&&audioCtx)applyFX();
    dcApoGuard(!!(apoSpec&&!apoBypass&&window.DCApo));
    document.querySelectorAll('[data-dc-full]').forEach(b=>{b.classList.toggle('on',!!on);const l=b.querySelector('.dcb-state');if(l)l.textContent=on?'NO CEILING':'TAP';});
  }catch(_){}
}
if(window.DCFull)window.DCFull.subscribe(dcFullApply);
/* load an Equalizer-APO style text (incl. VSTPlugin lines) as the active chain */
window.DCApoLoadText=function(text,name){try{const r=dcParseTxt(text,name||'Imported set');return dcActivateApo(r.items[0]);}catch(e){toast('Could not load chain: '+(e&&e.message||e),4000);return false;}};
/* shared hook for the GOD panel: change main-engine settings (Wider / Reverb on both engines) */
window.DCMain={set(p){try{dcApplyConfig(p,true);if(typeof safeApplyFX==='function')safeApplyFX();}catch(e){}},get(){return Object.assign({},S);}};
/* NO LIMIT: every slider of the main panel gets a number box — type any value, the slider range stretches */
(function(){
  function add(r){
    if(r.dataset.dcnum||r.classList.contains('dg-range')||r.classList.contains('dg-bothr')||r.closest('#pane-god'))return;r.dataset.dcnum='1';
    const n=document.createElement('input');n.type='number';n.step='any';n.className='dc-num';n.value=r.value;n.setAttribute('aria-label','exact value');
    n.addEventListener('change',()=>{const v=parseFloat(n.value);if(!isFinite(v))return;if(v>+r.max)r.max=v;if(v<+r.min)r.min=v;r.step='any';r.value=v;r.dispatchEvent(new Event('input',{bubbles:true}));r.dispatchEvent(new Event('change',{bubbles:true}));});
    r.addEventListener('input',()=>{if(document.activeElement!==n)n.value=r.value;});
    r.insertAdjacentElement('afterend',n);
  }
  function scan(){try{document.querySelectorAll('#kc-widget input[type=range]').forEach(add);}catch(_){}}
  try{new MutationObserver(()=>{clearTimeout(scan._t);scan._t=setTimeout(scan,200);}).observe(document.documentElement,{childList:true,subtree:true});}catch(_){}
  setTimeout(scan,1500);
})();
window.__dcMicOut=()=>{const t=destTracks&&destTracks[0];return t&&t.readyState==='live'?t.clone():null;};
if(window.DCRtc&&!window.DCRtc.micProvider)window.DCRtc.micProvider=()=>{const t=destTracks&&destTracks[0];return t&&t.readyState==='live'?t.clone():null;};
/* Android browsers keep the context suspended until a touch: resume on any user gesture. */
['pointerdown','touchstart','touchend','click','keydown'].forEach(ev=>window.addEventListener(ev,()=>dcAudioKeepAlive(),{capture:true,passive:true}));
/* Keep the audio clock alive: mobile browsers / Discord can suspend the context, which sounds like the mic "cutting out". */
function dcAudioKeepAlive(){try{if(audioCtx&&(audioCtx.state==='suspended'||audioCtx.state==='interrupted'))audioCtx.resume().catch(()=>{});}catch(_){}}
setInterval(dcAudioKeepAlive,1500);
document.addEventListener('visibilitychange',dcAudioKeepAlive);
window.addEventListener('focus',dcAudioKeepAlive);
dcApoLoadSaved();

/* ── initAudio ── */
async function initAudio(stream){
  if(audioCtx){dcRetireCtx(audioCtx,[...destTracks]);}   // never kill a context whose stream Discord may still be using
  if(deafInterval){clearInterval(deafInterval);deafInterval=null;}

  audioCtx=new(window.AudioContext||window.webkitAudioContext)({latencyHint:'interactive',sampleRate:48000});
  if(audioCtx.state!=='running')audioCtx.resume().catch(()=>{});
  audioCtx.onstatechange=dcAudioKeepAlive;

  useWL=await loadWL(audioCtx,MAIN_WL,'mainv11');
  usePitchWL=useWL?await loadWL(audioCtx,PITCH_WL,'pitchv11'):false;

  anaIn=audioCtx.createAnalyser();anaIn.fftSize=2048;anaIn.smoothingTimeConstant=0.8;
  anaOut=audioCtx.createAnalyser();anaOut.fftSize=2048;anaOut.smoothingTimeConstant=0.8;

  srcNode=audioCtx.createMediaStreamSource(stream);
  srcNode.connect(anaIn);

  inputBoostNode=audioCtx.createGain();
  inputBoostNode.gain.value=S.newLoudOn?S.inputBoost:1;
  srcNode.connect(inputBoostNode);

  let chain;
  if(useWL){
    mainWL=new AudioWorkletNode(audioCtx,'kc-main-v11',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]});
    inputBoostNode.connect(mainWL);chain=mainWL;
  }else{
    fallGain1=audioCtx.createGain();fallGain2=audioCtx.createGain();
    const g=Math.sqrt(Math.max(1,S.micBoost*LOUD_BOOST));
    fallGain1.gain.value=g;fallGain2.gain.value=g;
    inputBoostNode.connect(fallGain1);fallGain1.connect(fallGain2);chain=fallGain2;
  }

  // 10-band EQ
  eqFilters=EQ_FREQS.map((f,i)=>{const n=audioCtx.createBiquadFilter();n.type=EQ_TYPES[i];n.frequency.value=f;n.Q.value=(i===0||i===9)?0.707:1.41;n.gain.value=0;return n;});
  chain.connect(eqFilters[0]);for(let i=0;i<eqFilters.length-1;i++)eqFilters[i].connect(eqFilters[i+1]);chain=eqFilters[eqFilters.length-1];

  // De-esser
  deEsserF=audioCtx.createBiquadFilter();deEsserF.type='peaking';deEsserF.frequency.value=7500;deEsserF.Q.value=2;deEsserF.gain.value=0;
  chain.connect(deEsserF);chain=deEsserF;

  // De-hum (dual notch)
  deHumF=audioCtx.createBiquadFilter();deHumF.type='notch';deHumF.frequency.value=50;deHumF.Q.value=12;
  deHumF2=audioCtx.createBiquadFilter();deHumF2.type='notch';deHumF2.frequency.value=100;deHumF2.Q.value=10;
  chain.connect(deHumF);deHumF.connect(deHumF2);chain=deHumF2;

  // De-hiss
  deHissF=audioCtx.createBiquadFilter();deHissF.type='highshelf';deHissF.frequency.value=8000;deHissF.gain.value=0;
  chain.connect(deHissF);chain=deHissF;

  // Presence (2-5kHz)
  presenceF=audioCtx.createBiquadFilter();presenceF.type='peaking';presenceF.frequency.value=3000;presenceF.Q.value=0.8;presenceF.gain.value=0;
  chain.connect(presenceF);chain=presenceF;

  // Air (16kHz+)
  airF=audioCtx.createBiquadFilter();airF.type='highshelf';airF.frequency.value=14000;airF.gain.value=0;
  chain.connect(airF);chain=airF;

  // Brilliance
  brillF=audioCtx.createBiquadFilter();brillF.type='highshelf';brillF.frequency.value=9000;brillF.gain.value=0;
  chain.connect(brillF);chain=brillF;

  // CHORUS — dry=1 always, wet=0 when off
  chorusDry=audioCtx.createGain();chorusDry.gain.value=1;
  chorusWet=audioCtx.createGain();chorusWet.gain.value=0;
  chorusDel=audioCtx.createDelay(0.1);chorusDel.delayTime.value=0.025;
  chorusLFO=audioCtx.createOscillator();chorusLFO.frequency.value=S.chorusRate;
  const chorusLFOG=audioCtx.createGain();chorusLFOG.gain.value=0.012;
  chorusLFO.connect(chorusLFOG);chorusLFOG.connect(chorusDel.delayTime);
  chain.connect(chorusDry);chain.connect(chorusDel);chorusDel.connect(chorusWet);chorusLFO.start();
  chorusMrg=audioCtx.createGain();chorusMrg.gain.value=1;
  chorusDry.connect(chorusMrg);chorusWet.connect(chorusMrg);chain=chorusMrg;

  // FLANGER — dry=1 always, wet=0 when off
  flangerDry=audioCtx.createGain();flangerDry.gain.value=1;
  flangerWet=audioCtx.createGain();flangerWet.gain.value=0;
  flangerDel=audioCtx.createDelay(0.02);flangerDel.delayTime.value=0.004;
  flangerFB=audioCtx.createGain();flangerFB.gain.value=0;
  flangerLFO=audioCtx.createOscillator();flangerLFO.frequency.value=S.flangerRate;
  const flLFOG=audioCtx.createGain();flLFOG.gain.value=0.003;
  flangerLFO.connect(flLFOG);flLFOG.connect(flangerDel.delayTime);
  chain.connect(flangerDry);chain.connect(flangerDel);flangerDel.connect(flangerFB);flangerFB.connect(flangerDel);flangerDel.connect(flangerWet);flangerLFO.start();
  flangerMrg=audioCtx.createGain();flangerMrg.gain.value=1;
  flangerDry.connect(flangerMrg);flangerWet.connect(flangerMrg);chain=flangerMrg;

  // VIBRATO — dry=1 always, wet=0 when off
  vibDry=audioCtx.createGain();vibDry.gain.value=1;
  vibWet=audioCtx.createGain();vibWet.gain.value=0;
  vibDel=audioCtx.createDelay(0.02);vibDel.delayTime.value=0.005;
  vibLFO=audioCtx.createOscillator();vibLFO.frequency.value=S.vibratoRate;
  const vibG=audioCtx.createGain();vibG.gain.value=0;
  vibLFO.connect(vibG);vibG.connect(vibDel.delayTime);
  chain.connect(vibDry);chain.connect(vibDel);vibDel.connect(vibWet);vibLFO.start();
  vibMrg=audioCtx.createGain();vibMrg.gain.value=1;
  vibDry.connect(vibMrg);vibWet.connect(vibMrg);chain=vibMrg;

  // PHASER — dry=1 always, wet=0 when off
  phDry=audioCtx.createGain();phDry.gain.value=1;
  phWet=audioCtx.createGain();phWet.gain.value=0;
  phFilters=[300,600,900,1200].map(f=>{const n=audioCtx.createBiquadFilter();n.type='allpass';n.frequency.value=f;n.Q.value=0.5;return n;});
  for(let i=0;i<phFilters.length-1;i++)phFilters[i].connect(phFilters[i+1]);
  phLFO=audioCtx.createOscillator();phLFO.frequency.value=S.phaserRate;
  phLFOG=audioCtx.createGain();phLFOG.gain.value=0;
  phLFO.connect(phLFOG);phFilters.forEach(f=>phLFOG.connect(f.frequency));
  chain.connect(phDry);chain.connect(phFilters[0]);phFilters[phFilters.length-1].connect(phWet);phLFO.start();
  phMrg=audioCtx.createGain();phMrg.gain.value=1;
  phDry.connect(phMrg);phWet.connect(phMrg);chain=phMrg;

  // Distortion + Tape
  distNode=audioCtx.createWaveShaper();distNode.curve=null;distNode.oversample='4x';
  tapeNode=audioCtx.createWaveShaper();tapeNode.curve=null;tapeNode.oversample='2x';
  chain.connect(distNode);distNode.connect(tapeNode);chain=tapeNode;

  // REVERB — dry=1 always, wet=0 when off
  reverbNode=audioCtx.createConvolver();reverbNode.buffer=buildIR(audioCtx,S.reverbType,S.reverbDecay);
  reverbDry=audioCtx.createGain();reverbDry.gain.value=1;
  reverbWet=audioCtx.createGain();reverbWet.gain.value=0;
  chain.connect(reverbDry);chain.connect(reverbNode);reverbNode.connect(reverbWet);

  // ECHO — wet=0 when off
  delNode=audioCtx.createDelay(3.0);delNode.delayTime.value=S.echoDelay;
  delFB=audioCtx.createGain();delFB.gain.value=S.echoFB;
  delWet=audioCtx.createGain();delWet.gain.value=0;
  chain.connect(delNode);delNode.connect(delFB);delFB.connect(delNode);delNode.connect(delWet);

  // CAVE — wet=0 when off
  caveConv=audioCtx.createConvolver();caveConv.buffer=buildIR(audioCtx,'cathedral',5);
  caveWet=audioCtx.createGain();caveWet.gain.value=0;
  chain.connect(caveConv);caveConv.connect(caveWet);

  // Pre-comp merge
  const preCmp=audioCtx.createGain();preCmp.gain.value=1;
  reverbDry.connect(preCmp);reverbWet.connect(preCmp);delWet.connect(preCmp);caveWet.connect(preCmp);

  // COMPRESSOR — bypass: ratio=1 (NEVER threshold hack)
  compNode=audioCtx.createDynamicsCompressor();
  compNode.threshold.value=S.compThresh;compNode.ratio.value=S.compOn?S.compRatio:1;
  compNode.attack.value=S.compAttack/1000;compNode.release.value=S.compRelease/1000;compNode.knee.value=10;
  preCmp.connect(compNode);

  // Voice FX nodes
  megHPF=audioCtx.createBiquadFilter();megHPF.type='highpass';megHPF.frequency.value=600;
  megLPF=audioCtx.createBiquadFilter();megLPF.type='lowpass';megLPF.frequency.value=3200;
  megDist=audioCtx.createWaveShaper();megDist.curve=distCurve(0.5);
  megHPF.connect(megLPF);megLPF.connect(megDist);
  walkHPF=audioCtx.createBiquadFilter();walkHPF.type='highpass';walkHPF.frequency.value=800;
  walkLPF=audioCtx.createBiquadFilter();walkLPF.type='bandpass';walkLPF.frequency.value=1500;walkLPF.Q.value=2;
  walkDist=audioCtx.createWaveShaper();walkDist.curve=distCurve(0.7);
  walkHPF.connect(walkLPF);walkLPF.connect(walkDist);
  uwLPF=audioCtx.createBiquadFilter();uwLPF.type='lowpass';uwLPF.frequency.value=600;uwLPF.Q.value=2;
  robotOsc=audioCtx.createOscillator();robotOsc.frequency.value=60;
  robotRing=audioCtx.createGain();robotRing.gain.value=0.001;
  robotOsc.connect(robotRing.gain);robotOsc.start();

  // Pitch
  let pitchOut;
  if(usePitchWL){pitchWL=new AudioWorkletNode(audioCtx,'kc-pitch-v11');pitchWL.parameters.get('pitch').value=S.pitch;compNode.connect(pitchWL);pitchOut=pitchWL;}
  else pitchOut=compNode;

  vGainBP=audioCtx.createGain();vGainBP.gain.value=1;
  vGainWet=audioCtx.createGain();vGainWet.gain.value=0;
  vOut=audioCtx.createGain();vOut.gain.value=1;
  pitchOut.connect(vGainBP);
  pitchOut.connect(megHPF);megDist.connect(vGainWet);
  pitchOut.connect(walkHPF);walkDist.connect(vGainWet);
  pitchOut.connect(uwLPF);uwLPF.connect(vGainWet);
  pitchOut.connect(robotRing);robotRing.connect(vGainWet);
  vGainBP.connect(vOut);vGainWet.connect(vOut);

  // Clarity exciter
  clarFilter=audioCtx.createBiquadFilter();clarFilter.type='highshelf';clarFilter.frequency.value=4000;clarFilter.gain.value=0;

  // LIMITER — bypass: ratio=1
  limNode=audioCtx.createDynamicsCompressor();
  limNode.threshold.value=S.limOn?S.limCeil:0;limNode.ratio.value=S.limOn?20:1;
  limNode.attack.value=0.001;limNode.release.value=0.05;limNode.knee.value=0;

  masterGain=audioCtx.createGain();masterGain.gain.value=S.output;
  mp3Gain=audioCtx.createGain();mp3Gain.gain.value=0;

  const apoSeg=dcApoMakeSegment(audioCtx);const plugSlot=dcPlugMakeSlot(audioCtx);vOut.connect(apoSeg.input);apoSeg.output.connect(plugSlot.input);plugSlot.output.connect(clarFilter);clarFilter.connect(limNode);limNode.connect(masterGain);
  masterGain.connect(anaOut);mp3Gain.connect(masterGain);

  const dest=audioCtx.createMediaStreamDestination();
  apoGuardPre=audioCtx.createGain();apoGuard=audioCtx.createWaveShaper();apoGuard.oversample='none';apoGuardCurve=null;
  masterGain.connect(apoGuardPre);apoGuardPre.connect(apoGuard);apoGuard.connect(dest);
  dcRawGain=audioCtx.createGain();try{dcRawGain.channelCount=2;dcRawGain.channelCountMode='explicit';dcRawGain.channelInterpretation='speakers';}catch(_){}srcNode.connect(dcRawGain);dcRawGain.connect(dest);dcRawMode=!!(window.DCLoud&&window.DCLoud.get().on);dcRawGain.gain.value=dcRawMode?1:0;if(dcRawMode&&apoGuardPre)apoGuardPre.gain.value=0;
  processedStream=dest.stream;
  stream.getVideoTracks().forEach(t=>processedStream.addTrack(t));

  srcTracks=stream.getAudioTracks();
  destTracks=processedStream.getAudioTracks();
  [...srcTracks,...destTracks].forEach(guardT);
  deafInterval=setInterval(()=>[...srcTracks,...destTracks].forEach(forceTrack),200);

  applyFX();dcApoRebuild();startMeters();updateStatus(true);dcWatchdogStart();
  const srEl=document.getElementById('kc-sr');if(srEl)srEl.textContent='48 000 Hz';
  const wlEl=document.getElementById('kc-wlt');if(wlEl)wlEl.textContent=useWL?'Loaded (Full)':'Fallback GainNode';
  return processedStream;
}

function guardT(t){
  try{
    const d=_origEnabledDesc||Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t),'enabled');
    if(!d)return;
    Object.defineProperty(t,'enabled',{get(){return d.get.call(t);},set(v){if(!v&&(window.KCFakeMute||window.KCFakeDeafen))return;d.set.call(t,v);},configurable:true,enumerable:true});
  }catch(_){}
}

/* ── applyFX — correct bypass everywhere ── */
function applyFX(){
  if(!audioCtx||audioCtx.state==='closed')return;
  const t=audioCtx.currentTime+0.05;

  // Worklet params
  if(mainWL){
    const p=mainWL.parameters;
    p.get('gain').setTargetAtTime(S.micBoost*LOUD_BOOST,t,0.06);
    p.get('width').setTargetAtTime(S.width,t,0.06);
    p.get('haas').setTargetAtTime(S.haas,t,0.06);
    p.get('od').setTargetAtTime(S.distOn?S.distAmt*0.7:0,t,0.06);
    p.get('chaos').setTargetAtTime(S.chaosOn?S.chaosAmt:0,t,0.06);
    p.get('bcr').setTargetAtTime(S.bitcrushOn?1:0,t,0.06);
    p.get('bdepth').setTargetAtTime(S.bitDepth,t,0.06);
    p.get('gate').setTargetAtTime(S.gateOn?1:0,t,0.06);
    p.get('gateT').setTargetAtTime(Math.pow(10,S.gateThresh/20),t,0.06);
    p.get('trem').setTargetAtTime(S.tremoloOn?1:0,t,0.06);
    p.get('tremR').setTargetAtTime(S.tremoloRate,t,0.06);
    p.get('tremD').setTargetAtTime(S.tremoloDepth,t,0.06);
    p.get('ns').setTargetAtTime(S.nsOn?1:0,t,0.06);
    p.get('nsAmt').setTargetAtTime(S.nsAmt,t,0.06);
    p.get('bass').setTargetAtTime(S.bassOn?1:0,t,0.06);
    p.get('bassAmt').setTargetAtTime(S.bassAmt,t,0.06);
    p.get('morphX').setTargetAtTime(S.morphX,t,0.08);
    p.get('morphY').setTargetAtTime(S.morphY,t,0.08);
  } else if(fallGain1){
    const gLoud=Math.sqrt(Math.max(1,S.micBoost*LOUD_BOOST));
    fallGain1.gain.setTargetAtTime(gLoud,t,0.08);fallGain2.gain.setTargetAtTime(gLoud,t,0.08);
  }

  // EQ
  if(eqFilters.length)eqFilters.forEach((f,i)=>f.gain.setTargetAtTime(S.eqOn?(S.eq[i]||0):0,t,0.05));

  // Clean
  if(deEsserF)deEsserF.gain.setTargetAtTime(S.deEsserOn?-S.deEsserAmt*14:0,t,0.05);
  if(deHumF)deHumF.frequency.setTargetAtTime(S.humFreq,t,0.05);
  if(deHumF2)deHumF2.frequency.setTargetAtTime(S.humFreq*2,t,0.05);
  if(deHissF)deHissF.gain.setTargetAtTime(S.deHissOn?-12:0,t,0.05);
  if(presenceF)presenceF.gain.setTargetAtTime(S.presenceOn?S.presenceAmt*12:0,t,0.05);
  if(airF)airF.gain.setTargetAtTime(S.airOn?S.airAmt*10:0,t,0.05);
  if(brillF)brillF.gain.setTargetAtTime(S.brillOn?S.brillAmt*12:0,t,0.05);

  // Modulation — chorus dry=1 always, wet only changes
  if(chorusWet)chorusWet.gain.setTargetAtTime(S.chorusOn?0.55:0,t,0.06);
  if(chorusDry)chorusDry.gain.setTargetAtTime(1,t,0.06);
  if(chorusLFO)try{chorusLFO.frequency.setTargetAtTime(S.chorusRate,t,0.06);}catch(_){}

  // Flanger — dry=1 always
  if(flangerWet)flangerWet.gain.setTargetAtTime(S.flangerOn?0.5:0,t,0.06);
  if(flangerDry)flangerDry.gain.setTargetAtTime(1,t,0.06);
  if(flangerFB)flangerFB.gain.setTargetAtTime(S.flangerOn?Math.min(0.9,S.flangerFB*0.9):0,t,0.06);
  if(flangerLFO)try{flangerLFO.frequency.setTargetAtTime(S.flangerRate,t,0.06);}catch(_){}

  // Vibrato — dry=1 always
  if(vibWet)vibWet.gain.setTargetAtTime(S.vibratoOn?0.5:0,t,0.06);
  if(vibDry)vibDry.gain.setTargetAtTime(1,t,0.06);

  // Phaser — dry=1 always
  if(phWet)phWet.gain.setTargetAtTime(S.phaserOn?0.5:0,t,0.06);
  if(phDry)phDry.gain.setTargetAtTime(1,t,0.06);
  if(phLFOG)phLFOG.gain.setTargetAtTime(S.phaserOn?600:0,t,0.06);

  // Distortion + tape
  if(distNode)distNode.curve=S.distOn?distCurve(S.distAmt):null;
  if(tapeNode)tapeNode.curve=S.tapeOn?tapeCurve(S.tapeAmt):null;

  // Reverb — dry=1 always, wet=0 when off
  if(reverbWet)reverbWet.gain.setTargetAtTime(S.reverbOn?S.reverbAmt:0,t,0.06);
  if(reverbDry)reverbDry.gain.setTargetAtTime(1,t,0.06);
  if(S.reverbOn&&reverbNode&&(!reverbNode._t||reverbNode._t!==S.reverbType||Math.abs((reverbNode._d||0)-S.reverbDecay)>0.2)){
    reverbNode.buffer=buildIR(audioCtx,S.reverbType,S.reverbDecay);
    reverbNode._t=S.reverbType;reverbNode._d=S.reverbDecay;
  }

  // Echo
  if(delNode)delNode.delayTime.setTargetAtTime(Math.max(0.01,S.echoDelay),t,0.05);
  if(delFB)delFB.gain.setTargetAtTime(Math.min(0.92,S.echoFB),t,0.05);
  if(delWet)delWet.gain.setTargetAtTime(S.echoOn?0.5:0,t,0.06);

  // Cave
  if(caveWet)caveWet.gain.setTargetAtTime(S.caveOn?0.85:0,t,0.06);

  // Compressor — ratio=1 when off
  if(compNode){
    compNode.threshold.setTargetAtTime(S.compThresh,t,0.05);
    compNode.ratio.setTargetAtTime(S.compOn?S.compRatio:1,t,0.05);
    compNode.attack.setTargetAtTime(S.compAttack/1000,t,0.05);
    compNode.release.setTargetAtTime(S.compRelease/1000,t,0.05);
  }

  // Voice
  const anyVoice=S.megaphoneOn||S.walkieOn||S.underwaterOn||S.robotOn||S.alienOn||S.intercomOn;
  if(vGainBP)vGainBP.gain.setTargetAtTime(anyVoice?0:1,t,0.07);
  if(vGainWet)vGainWet.gain.setTargetAtTime(anyVoice?1:0,t,0.07);
  if(robotRing)robotRing.gain.setTargetAtTime(S.robotOn?0.9:0.001,t,0.07);

  // Pitch
  if(pitchWL){
    let p=S.pitch;
    if(S.deepAmt>0)p-=S.deepAmt*8;
    if(S.kidAmt>0)p+=S.kidAmt*8;
    if(S.femaleAmt>0)p+=S.femaleAmt*5;
    pitchWL.parameters.get('pitch').setTargetAtTime(p,t,0.08);
  }

  // Clarity
  if(clarFilter)clarFilter.gain.setTargetAtTime(S.clarOn?S.clarAmt*18:0,t,0.05);

  // Limiter — ratio=1 when off
  if(limNode){
    limNode.threshold.setTargetAtTime(S.limOn?S.limCeil:0,t,0.05);
    limNode.ratio.setTargetAtTime(S.limOn?20:1,t,0.05);
  }

  // Master
  if(masterGain)masterGain.gain.setTargetAtTime(S.output*(S.newLoudOn?S.masterBoost:1),t,0.05);
  if(inputBoostNode)inputBoostNode.gain.setTargetAtTime(S.newLoudOn?S.inputBoost:1,t,0.06);

  // Fake mute/deafen
  window.KCFakeMute=S.fakeMute;window.KCFakeDeafen=S.fakeDeafen;
}

function safeApplyFX(){
  if(!audioCtx||audioCtx.state==='closed')return;
  if(audioCtx.state==='suspended')audioCtx.resume().catch(()=>{});
  applyFX();
}

/* ============================================================
   METERS / SPECTRUM / VISUALS
============================================================ */
let animFrame=null,sessionStart=Date.now(),clipCount=0,peakDb=-Infinity;
let specInCtx=null,specOutCtx=null,eqCtx=null;
const specInCanvas=()=>document.getElementById('kc-spec-in');
const specOutCanvas=()=>document.getElementById('kc-spec-out');
const eqCanvas=()=>document.getElementById('kc-eq-canvas');

function calcRMS(d){let s=0;for(let i=0;i<d.length;i++){const v=(d[i]/128)-1;s+=v*v;}return Math.sqrt(s/d.length);}
function rmsDb(r){return r<0.00001?-Infinity:20*Math.log10(r);}

function drawSpec(canvas,data,ctx2d,col){
  if(!canvas)return;
  const W=canvas.offsetWidth||canvas.width||300,H=canvas.height||80;
  if(canvas.width!==W)canvas.width=W;
  if(!ctx2d){ctx2d=canvas.getContext('2d');if(canvas.id==='kc-spec-in')specInCtx=ctx2d;else specOutCtx=ctx2d;}
  ctx2d.clearRect(0,0,W,H);
  const bars=70,bw=W/bars;
  for(let i=0;i<bars;i++){
    const idx=Math.floor((i/bars)*data.length*0.55);
    const v=data[idx]/255;const h=v*H;
    ctx2d.fillStyle=col?`rgba(${col[0]},${col[1]},${col[2]},${0.12+v*0.75})`:`rgba(200,210,255,${0.1+v*0.7})`;
    ctx2d.fillRect(i*bw+1,H-h,bw-2,h);
  }
}
function drawIdle(canvas,ctx2d,col){
  if(!canvas)return;
  const W=canvas.offsetWidth||canvas.width||300,H=canvas.height||80;
  if(canvas.width!==W)canvas.width=W;
  if(!ctx2d){ctx2d=canvas.getContext('2d');if(canvas.id==='kc-spec-in')specInCtx=ctx2d;else specOutCtx=ctx2d;}
  ctx2d.clearRect(0,0,W,H);
  const bars=70,bw=W/bars,tk=Date.now()/1000;
  for(let i=0;i<bars;i++){
    const v=Math.max(0,Math.sin(i*0.25+tk*0.7)*0.1+Math.sin(i*0.07+tk*0.4)*0.06)*0.35;
    const h=v*H;ctx2d.fillStyle=`rgba(200,210,255,${0.06+v*0.35})`;
    ctx2d.fillRect(i*bw+1,H-h,bw-2,h);
  }
}

function drawEQCurve(){
  const canvas=eqCanvas();if(!canvas)return;
  if(!eqCtx)eqCtx=canvas.getContext('2d');
  const W=canvas.offsetWidth||canvas.width||600,H=canvas.height||64;
  if(canvas.width!==W)canvas.width=W;
  eqCtx.clearRect(0,0,W,H);
  eqCtx.strokeStyle='rgba(32,33,36,0.12)';eqCtx.lineWidth=1;
  eqCtx.beginPath();eqCtx.moveTo(0,H/2);eqCtx.lineTo(W,H/2);eqCtx.stroke();
  eqCtx.strokeStyle='rgba(214,40,40,0.9)';eqCtx.lineWidth=2;
  eqCtx.beginPath();
  const lMin=Math.log10(20),lMax=Math.log10(20000);
  for(let px=0;px<W;px++){
    const lf=lMin+(px/W)*(lMax-lMin),f=Math.pow(10,lf);
    let db=0;
    EQ_FREQS.forEach((cf,i)=>{const dist=Math.abs(Math.log2(f/cf));db+=S.eq[i]*Math.max(0,1-dist*1.5);});
    const y=H/2-(db/20)*(H*0.44);
    px===0?eqCtx.moveTo(px,y):eqCtx.lineTo(px,y);
  }
  eqCtx.stroke();
  eqCtx.fillStyle='rgba(214,40,40,0.07)';
  eqCtx.lineTo(W,H/2);eqCtx.lineTo(0,H/2);eqCtx.closePath();eqCtx.fill();
}

function updateVU(id,db){
  const el=document.getElementById(id);if(!el)return;
  const bars=el.querySelectorAll('.kc-vu-bar');
  const levels=[-60,-48,-36,-24,-18,-12,-9,-6,-3,-1];
  bars.forEach((b,i)=>{
    const thr=levels[i]??-60+(i/bars.length)*60;
    b.classList.toggle('l',db>thr);b.classList.toggle('w',db>thr&&db>-6);b.classList.toggle('c',db>thr&&db>-1);
  });
}
function updateDbTxt(id,db){const e=document.getElementById(id);if(e)e.textContent=isFinite(db)?db.toFixed(1)+' dB':'-∞';}

function updateDial(){
  const pEl=document.getElementById('kc-dial-pct');const dbEl=document.getElementById('kc-dial-db');const arc=document.getElementById('kc-dial-arc');
  if(!pEl)return;
  const db=20*Math.log10(Math.max(1,S.micBoost));
  const pct=Math.round(Math.min(100,(db/180)*100));
  pEl.textContent=pct+'%';
  if(dbEl)dbEl.textContent=(db>0?'+':'')+db.toFixed(1)+' dB';
  if(arc){
    const R=68,circ=2*Math.PI*R,sweep=circ*(270/360);
    const filled=Math.max(0,Math.min(sweep,(pct/100)*sweep));
    arc.setAttribute('stroke-dasharray',`${filled} ${circ-filled}`);
    arc.setAttribute('stroke',pct>85?'#ef4444':pct>55?'#f59e0b':'rgba(255,255,255,0.9)');
  }
  const gEl=document.getElementById('kc-stat-gain');if(gEl)gEl.textContent=fmtDb(S.micBoost);
}

function startMeters(){
  if(animFrame)cancelAnimationFrame(animFrame);
  const iData=new Uint8Array(anaIn.frequencyBinCount);
  const oData=new Uint8Array(anaOut.frequencyBinCount);
  const fIn=new Uint8Array(anaIn.frequencyBinCount);
  const fOut=new Uint8Array(anaOut.frequencyBinCount);
  let lastMeter=0;
  function tick(){
    animFrame=requestAnimationFrame(tick);
    /* Audio-dropout fix: the voice engines run on the main thread, so the UI must not hog it.
       ~15 fps max, and no spectrum/DOM work at all while the panel is closed or the tab hidden. */
    const now=performance.now();if(now-lastMeter<66)return;lastMeter=now;
    const cv=specOutCanvas();
    if(document.hidden||!cv||cv.offsetParent===null){
      anaOut.getByteTimeDomainData(oData);const o=rmsDb(calcRMS(oData));if(o>peakDb)peakDb=o;if(o>-1)clipCount++;return;
    }
    anaIn.getByteTimeDomainData(iData);anaOut.getByteTimeDomainData(oData);
    anaIn.getByteFrequencyData(fIn);anaOut.getByteFrequencyData(fOut);
    const inDb=rmsDb(calcRMS(iData)),outDb=rmsDb(calcRMS(oData));
    if(outDb>peakDb)peakDb=outDb;
    if(outDb>-1)clipCount++;
    updateVU('kc-vu-in',inDb);updateVU('kc-vu-out',outDb);
    updateDbTxt('kc-in-db',inDb);updateDbTxt('kc-out-db',outDb);
    drawSpec(specInCanvas(),fIn,specInCtx,[180,200,255]);
    drawSpec(specOutCanvas(),fOut,specOutCtx,[255,255,255]);
    updateDial();updateStats();
  }
  tick();
}

function startIdle(){
  if(animFrame)cancelAnimationFrame(animFrame);
  let lastIdle=0;
  function draw(){animFrame=requestAnimationFrame(draw);const n=performance.now();if(n-lastIdle<66||document.hidden)return;lastIdle=n;drawIdle(specInCanvas(),specInCtx);drawIdle(specOutCanvas(),specOutCtx);updateDial();}
  draw();
}

function updateStats(){
  const s=Math.floor((Date.now()-sessionStart)/1000);
  const sEl=document.getElementById('kc-stat-sess');const pEl=document.getElementById('kc-stat-peak');const cEl=document.getElementById('kc-stat-clips');
  const ctxEl=document.getElementById('kc-ctx-state');
  if(sEl)sEl.textContent=String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
  if(pEl)pEl.textContent=isFinite(peakDb)?peakDb.toFixed(1)+' dB':'-∞';
  if(cEl)cEl.textContent=clipCount;
  if(ctxEl&&audioCtx)ctxEl.textContent=audioCtx.state;
}

function updateStatus(on){
  const d=document.getElementById('kc-bar-dot'),p=document.getElementById('kc-status-pill'),l=document.getElementById('kc-status-lbl');
  if(d)d.classList.toggle('on',on);if(p)p.classList.toggle('on',on);if(l)l.textContent=on?'ACTIVE':'INACTIVE';
}

/* ============================================================
   getUserMedia INTERCEPT
============================================================ */
function interceptGUM(){
  if(!navigator.mediaDevices?.getUserMedia||navigator.mediaDevices.__kcv11)return;
  navigator.mediaDevices.__kcv11=true;
  const _orig=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia=async function(constraints){
    const hasAudio=constraints&&(constraints.audio===true||(typeof constraints.audio==='object'&&constraints.audio!==null));
    let fixedConstraints=constraints;
    if(hasAudio){
      // Disable the browser's own AGC/echo-cancel/noise-suppress on the raw mic —
      // otherwise it fights our manual gain and causes pumping/cracking + periodic dropouts.
      const audioConstraint=typeof constraints.audio==='object'&&constraints.audio!==null?constraints.audio:{};
      fixedConstraints={...constraints,audio:{...audioConstraint,echoCancellation:false,noiseSuppression:false,autoGainControl:false}};
    }
    const stream=await _orig(fixedConstraints);
    if(hasAudio)try{return await initAudio(stream);}catch(e){console.warn('KCv11:',e);}
    return stream;
  };
}
interceptGUM();

/* ============================================================
   BOOT
============================================================ */

function showVoidIntro(){
  let alreadyEntered=false;try{alreadyEntered=sessionStorage.getItem('gxnstacord.void.entered')==='1';}catch(_){}
  if(document.getElementById('dc-void-intro')||alreadyEntered)return;
  const layer=document.createElement('div');layer.id='dc-void-intro';
  const asset=(name)=>DC_ASSET_BASE?DC_ASSET_BASE+name:name;
  layer.innerHTML=`<div class="dc-void-art"><img class="dc-void-bg" src="${asset('dc-intro.webp')}" alt=""><img class="dc-void-hands" src="${asset('bg-hands.jpg')}" alt=""><img class="dc-void-gif" src="${asset('enter.gif')}" alt="DC intro animation"></div><div class="dc-void-mark"><img src="${asset('logo.jpg')}" alt=""></div><div class="dc-void-title">ENTER THE VOID</div><div class="dc-void-sub">DC AUDIO ENGINE</div><button type="button" id="dc-void-enter">ENTER DC</button><button type="button" id="dc-void-skip">SKIP INTRO</button>`;
  document.body.appendChild(layer);
  const dismiss=()=>{try{sessionStorage.setItem('gxnstacord.void.entered','1');}catch(_){}layer.classList.add('out');setTimeout(()=>layer.remove(),350);};
  layer.querySelector('#dc-void-enter')?.addEventListener('click',dismiss);
  layer.querySelector('#dc-void-skip')?.addEventListener('click',dismiss);
}
function showBoot(){
  if(document.getElementById('kc-boot'))return;
  const el=document.createElement('div');el.id='kc-boot';
  el.innerHTML=`
<div id="kc-boot-ring">
  <svg viewBox="0 0 120 120"><circle class="kc-boot-track" cx="60" cy="60" r="54"/><circle class="kc-boot-arc" cx="60" cy="60" r="54" transform="rotate(-135 60 60)"/></svg>
  <div id="kc-boot-inner"><div id="kc-boot-logo"><img src="${DC_ASSET_BASE}logo.jpg" alt=""></div><div id="kc-boot-ver">v5.2.0</div></div>
</div>
<div id="kc-boot-title">DC</div>
<div id="kc-boot-sub">AUDIO FX ENGINE</div>
<div id="kc-boot-status">INITIALIZING...</div>
<div id="kc-boot-feat">
  <span>1B× GAIN</span><span>NOISE SUPPRESS</span><span>51 PRESETS</span><span>MORPH PAD</span><span>DUAL SPECTRUM</span>
</div>
<div id="kc-boot-credit">DC</div>`;
  document.body.appendChild(el);
  const msgs=['INITIALIZING...','LOADING AUDIO API...','BUILDING EQ CHAIN...','MOUNTING EFFECTS...','WIRING NEXUS CORE...','NOISE SUPPRESSOR ONLINE...','MORPH PAD READY...','SYSTEM ONLINE'];
  let mi=0;
  const st=el.querySelector('#kc-boot-status');
  const tmr=setInterval(()=>{
    mi=Math.min(mi+1,msgs.length-1);
    if(st){st.style.opacity='0';setTimeout(()=>{if(st){st.textContent=msgs[mi];st.style.opacity='1';}},150);}
    if(mi>=msgs.length-1)clearInterval(tmr);
  },480);
  setTimeout(()=>{el.classList.add('out');setTimeout(()=>{el.remove();showVoidIntro();},700);},4200);
}
if(document.body)showBoot();else document.addEventListener('DOMContentLoaded',showBoot);

/* ============================================================
   ICONS + HELPERS
============================================================ */
const IC={
  mic:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2a4 4 0 0 1 4 4v6a4 4 0 0 1-8 0V6a4 4 0 0 1 4-4z"/><path d="M6 11a6 6 0 0 0 12 0"/><line x1="12" y1="17" x2="12" y2="21"/><line x1="8" y1="21" x2="16" y2="21"/></svg>`,
  spk:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  eq:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><line x1="4" y1="6" x2="4" y2="18"/><line x1="8" y1="3" x2="8" y2="18"/><line x1="12" y1="8" x2="12" y2="18"/><line x1="16" y1="4" x2="16" y2="18"/><line x1="20" y1="10" x2="20" y2="18"/><rect x="2" y="5" width="4" height="3" rx="1"/><rect x="6" y="2" width="4" height="3" rx="1"/><rect x="10" y="7" width="4" height="3" rx="1"/><rect x="14" y="3" width="4" height="3" rx="1"/><rect x="18" y="9" width="4" height="3" rx="1"/></svg>`,
  fx:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  vox:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>`,
  star:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  stats:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`,
  snd:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
  clean:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><path d="M8 12l3 3 5-5"/></svg>`,
  wave:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12 Q5 6 8 12 Q11 18 14 12 Q17 6 20 12 Q22 15 24 12"/></svg>`,
  dist:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12Q6 2 10 12Q14 22 18 12Q22 2 22 12"/></svg>`,
  wid:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 9l4 3-4 3"/><path d="M21 9l-4 3 4 3"/><rect x="8" y="8" width="8" height="8" rx="2"/></svg>`,
  x:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  minus:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  noise:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M1 6h2l3 12 4-16 4 16 3-12h2"/><path d="M18 2l4 10-4 10"/></svg>`,
  dyn:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="8" width="20" height="8" rx="2"/><line x1="8" y1="12" x2="16" y2="12"/><circle cx="8" cy="12" r="2" fill="currentColor"/><circle cx="16" cy="12" r="2" fill="currentColor"/></svg>`,
  tape:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="6" width="20" height="12" rx="3"/><circle cx="7" cy="12" r="2"/><circle cx="17" cy="12" r="2"/><path d="M9 12h6"/></svg>`,
};
function tog(id,checked){return`<label class="kc-tog"><input type="checkbox" id="${id}"${checked?' checked':''}><span class="kc-tog-track"></span><span class="kc-tog-thumb"></span></label>`;}
function sRow(id,name,sub,ico,min,max,step,val,unit,vid){
  return`<div class="kc-sr"><div class="kc-sr-top"><span class="kc-sr-label"><span class="kc-ico">${IC[ico]||''}</span><span class="kc-sr-text"><span class="kc-sr-name">${name}</span><span class="kc-sr-sub">${sub}</span></span></span><span class="kc-sv" id="${vid||id+'-v'}">${val}${unit}</span></div><input type="range" class="kc-rng" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"></div>`;
}
function fmtG(v){if(v>=1e9)return(v/1e9).toFixed(0)+'B×';if(v>=1e6)return(v/1e6).toFixed(v>=1e7?0:1)+'M×';if(v>=1e3)return(v/1e3).toFixed(v>=1e4?0:1)+'K×';if(v>=10)return Math.round(v)+'×';return v.toFixed(v<2?1:0)+'×';}
function fmtDb(v){if(v<=0)return'-∞';const db=20*Math.log10(v);return(db>=0?'+':'')+db.toFixed(1)+'dB';}
function knob(id,lbl,val,on){
  const R=22,c=2*Math.PI*R,sw=c*(270/360);
  return`<div class="kc-knob-card${on?' on':''}" id="${id}-card"><svg class="kc-knob-svg" viewBox="0 0 52 52"><circle cx="26" cy="26" r="${R}" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="5" stroke-dasharray="${sw} ${c-sw}" stroke-dashoffset="${-(c*(225/360))}" stroke-linecap="round"/><circle cx="26" cy="26" r="${R}" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="5" stroke-dasharray="0 ${c}" stroke-dashoffset="${-(c*(225/360))}" stroke-linecap="round" id="${id}-arc"/></svg><div class="kc-knob-v" id="${id}-kv">${val}</div><div class="kc-knob-lbl">${lbl}</div></div>`;
}

/* ============================================================
   BUILD WIDGET
============================================================ */
function buildWidget(){
  const bar=document.createElement('div');bar.id='kc-bar';
  bar.innerHTML=`<div id="kc-bar-logo"><img src="${DC_ASSET_BASE}logo.jpg" alt=""></div><div id="kc-bar-sep"></div><span id="kc-bar-name">DC</span><div id="kc-bar-live"><div id="kc-bar-dot"></div><span>LIVE</span></div>`;
  document.body.appendChild(bar);

  const overlay=document.createElement('div');overlay.id='kc-overlay';
  document.body.appendChild(overlay);

  const w=document.createElement('div');w.id='kc-widget';
  const R=68,c=2*Math.PI*R,sw=c*(270/360);

  w.innerHTML=`
<div id="kc-header">
  <div id="kc-header-left">
    <div id="kc-logo"><img src="${DC_ASSET_BASE}logo.jpg" alt=""></div>
    <div><div id="kc-title">DC</div><div id="kc-subtitle">Gxnsta Audio Engine</div></div>
  </div>
  <div id="kc-header-right">
    <div id="kc-status-pill"><span class="dot"></span><span id="kc-status-lbl">INACTIVE</span></div>
    <button class="kc-hbtn" id="kc-min-btn">${IC.minus}</button>
    <button class="kc-hbtn" id="kc-close-btn">${IC.x}</button>
  </div>
</div>

<div id="kc-spec-section">
  <div id="kc-spec-row">
    <div class="kc-spec-wrap"><span class="kc-spec-label">INPUT</span><canvas class="kc-spec-canvas" id="kc-spec-in" height="80"></canvas></div>
    <div class="kc-spec-wrap"><span class="kc-spec-label">OUTPUT</span><canvas class="kc-spec-canvas" id="kc-spec-out" height="80"></canvas></div>
  </div>
</div>

<div id="kc-gain-sec">
  <div class="kc-vu">
    <div class="kc-vu-lbl">INPUT</div>
    <div class="kc-vu-db" id="kc-in-db">-∞</div>
    <div class="kc-vu-bars" id="kc-vu-in">${Array(12).fill('<div class="kc-vu-bar"></div>').join('')}</div>
    <div class="kc-vu-scale"><span>-60</span><span>-36</span><span>-18</span><span>0</span></div>
  </div>
  <div id="kc-dial-wrap">
    <svg id="kc-dial-svg" viewBox="0 0 180 148">
      <circle cx="90" cy="86" r="${R}" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="11" stroke-dasharray="${sw} ${c-sw}" stroke-dashoffset="${-(c*(225/360))}" stroke-linecap="round"/>
      <circle cx="90" cy="86" r="${R}" fill="none" stroke="rgba(255,255,255,0.9)" stroke-width="11" stroke-dasharray="0 ${c}" stroke-dashoffset="${-(c*(225/360))}" stroke-linecap="round" id="kc-dial-arc" style="filter:drop-shadow(0 0 12px rgba(255,255,255,0.55));transition:stroke .4s"/>
      <text x="90" y="74" text-anchor="middle" font-family="Inter,sans-serif" font-size="9" font-weight="700" fill="rgba(255,255,255,0.28)" letter-spacing="3">GAIN</text>
      <text x="90" y="100" text-anchor="middle" font-family="Inter,sans-serif" font-size="30" font-weight="800" fill="#fff" id="kc-dial-pct">0%</text>
      <text x="90" y="118" text-anchor="middle" font-family="Inter,sans-serif" font-size="11" font-weight="600" fill="#22c55e" id="kc-dial-db">0.0 dB</text>
    </svg>
  </div>
  <div class="kc-vu r">
    <div class="kc-vu-lbl" style="text-align:right">OUTPUT</div>
    <div class="kc-vu-db" id="kc-out-db" style="text-align:right">-∞</div>
    <div class="kc-vu-bars" id="kc-vu-out">${Array(12).fill('<div class="kc-vu-bar"></div>').join('')}</div>
    <div class="kc-vu-scale"><span>-60</span><span>-36</span><span>-18</span><span>0</span></div>
  </div>
</div>

<div class="dc-main-nav" role="tablist" aria-label="Main navigation">
  <button class="dc-main-tab active" data-section="audio" type="button">Audio Control</button>
  <button class="dc-main-tab" data-section="library" type="button">Library</button>
  <button class="dc-main-tab" data-section="settings" type="button">Settings</button>
</div>

<div id="kc-tabs">
  <button class="kc-tab active" data-tab="sound">${IC.mic}SOUND</button>
  <button class="kc-tab" data-tab="fx">${IC.fx}EFFECTS</button>
  <button class="kc-tab" data-tab="voice">${IC.vox}VOICE</button>
  <button class="kc-tab" data-tab="clean">${IC.clean}CLEAN</button>
  <button class="kc-tab" data-tab="presets">${IC.star}PRESETS<span class="kc-tab-badge">51</span></button>
  <button class="kc-tab" data-tab="mp3">${IC.snd}MP3</button>
  <button class="kc-tab" data-tab="stats">${IC.stats}STATS</button>
  
</div>

<div id="kc-content">

  <!-- ── SOUND ── -->
  <div class="kc-pane active" id="pane-sound">
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.mic} MIC BOOST — UP TO 1 BILLION ×</div>${tog('kc-boost-on',true)}</div>
      <div class="kc-card-body">
        ${sRow('kc-boost','Mic Gain','Up to +250dB max gain (extreme mode)','mic',1,3162277660168,1000,1,'','kc-boost-v')}
        ${sRow('kc-output','Output Level','Master output multiplier','spk',0.05,5,0.05,1,'×','kc-output-v')}
        ${sRow('kc-width','Stereo Width','M/S stereo enhancement','wid',0,3,0.01,0,'','kc-width-v')}
        ${sRow('kc-haas','Haas Effect','Delay-based pseudo-stereo (mono mic)','wid',0,1,0.01,0,'','kc-haas-v')}
      </div>
    </div>
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.fx} GXNSTA MASTER</div>${tog('kc-newloud-on',true)}</div>
      <div class="kc-card-body">
        ${sRow('kc-beast','Master Boost','Extra master loudness — up to +40dB','spk',0,100,0.5,1,'','kc-beast-v')}
        ${sRow('kc-inboost','Input Boost','Pre-gain boost on raw mic input — up to +40dB','mic',0,100,0.5,1,'','kc-inboost-v')}
      </div>
    </div>
  <!-- ── EFFECTS ── -->
  <div class="kc-pane" id="pane-fx">
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.wave} REVERB & SPACE</div>${tog('kc-reverb-on',false)}</div>
      <div class="kc-card-body">
        <div class="kc-label">ROOM TYPE</div>
        <div class="kc-room-grid">
          <button class="kc-room-btn active" data-room="room">ROOM</button>
          <button class="kc-room-btn" data-room="hall">HALL</button>
          <button class="kc-room-btn" data-room="plate">PLATE</button>
          <button class="kc-room-btn" data-room="cathedral">CATHEDRAL</button>
          <button class="kc-room-btn" data-room="ambience">AMBIENCE</button>
        </div>
        ${sRow('kc-rev-amt','Reverb Mix','Wet/dry ratio','wave',0,1,0.01,0.35,'','kc-rev-amt-v')}
        ${sRow('kc-rev-dec','Reverb Decay','Room size (seconds)','wave',0.1,12,0.1,2.0,'s','kc-rev-dec-v')}
      </div>
    </div>
    <div class="kc-card dc-treble-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.eq} TREBLE BOOST</div>${tog('kc-brill-on',false)}</div>
      <div class="kc-card-body">
        ${sRow('kc-brill-a','Treble boost','High-shelf sparkle (up to +12 dB)','eq',0,1,0.01,0.5,'','kc-brill-a-v')}
        <div class="dc-help">Boost the upper frequencies; keep levels modest to avoid clipping or harshness.</div>
      </div>
    </div>
    <div class="kc-2c">
      <div class="kc-card">
        <div class="kc-card-hdr"><div class="kc-card-title">${IC.wave} ECHO</div>${tog('kc-echo-on',false)}</div>
        <div class="kc-card-body">
          ${sRow('kc-echo-d','Delay Time','','wave',0.05,2,0.01,0.3,'s','kc-echo-d-v')}
          ${sRow('kc-echo-f','Feedback','Repetitions','wave',0,0.95,0.01,0.4,'','kc-echo-f-v')}
        </div>
      </div>
      <div class="kc-card">
        <div class="kc-card-hdr"><div class="kc-card-title">${IC.dist} DISTORTION</div>${tog('kc-dist-on',false)}</div>
        <div class="kc-card-body">
          ${sRow('kc-dist-a','Drive Amount','Overdrive level','dist',0,1,0.01,0.4,'','kc-dist-a-v')}
          ${sRow('kc-tape-a','Tape Warmth','Analog tape sat.','tape',0,1,0.01,0.5,'','kc-tape-a-v')}
          <div style="display:flex;gap:6px;margin-top:4px">
            <div style="flex:1;display:flex;align-items:center;justify-content:space-between;font-size:10px;font-weight:600;color:#fff">Tape Warm${tog('kc-tape-on',false)}</div>
            <div style="flex:1;display:flex;align-items:center;justify-content:space-between;font-size:10px;font-weight:600;color:#fff">Chaos${tog('kc-chaos-on',false)}</div>
          </div>
        </div>
      </div>
    </div>
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.wid} MODULATION</div></div>
      <div class="kc-card-body">
        <div class="kc-fx-grid">
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.wave}<span class="kc-fx-name">Chorus</span></div>${tog('kc-chorus-on',false)}</div>
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.wave}<span class="kc-fx-name">Flanger</span></div>${tog('kc-flanger-on',false)}</div>
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.wave}<span class="kc-fx-name">Phaser</span></div>${tog('kc-phaser-on',false)}</div>
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.wave}<span class="kc-fx-name">Vibrato</span></div>${tog('kc-vibrato-on',false)}</div>
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.wave}<span class="kc-fx-name">Tremolo</span></div>${tog('kc-tremolo-on',false)}</div>
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.dist}<span class="kc-fx-name">Bitcrusher</span></div>${tog('kc-bitcrush-on',false)}</div>
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.wave}<span class="kc-fx-name">Cave Echo</span></div>${tog('kc-cave-on',false)}</div>
          <div class="kc-fx-item"><div class="kc-fx-left">${IC.eq}<span class="kc-fx-name">Air Band</span></div>${tog('kc-air-on',false)}</div>
        </div>
        ${sRow('kc-chorus-r','Chorus Rate','LFO speed','wave',0.1,8,0.1,1.2,'Hz','kc-chorus-r-v')}
        ${sRow('kc-flanger-r','Flanger Rate','Sweep speed','wave',0.05,5,0.05,0.3,'Hz','kc-flanger-r-v')}
        ${sRow('kc-flanger-f','Flanger Feedback','Metallic resonance','wave',0,1,0.01,0.5,'','kc-flanger-f-v')}
        ${sRow('kc-trem-r','Tremolo Rate','Amplitude wobble','wave',0.1,20,0.1,5,'Hz','kc-trem-r-v')}
        ${sRow('kc-trem-d','Tremolo Depth','Modulation depth','wave',0,1,0.01,0.5,'','kc-trem-d-v')}
        ${sRow('kc-bit-d','Bit Depth','Bitcrusher resolution','dist',1,24,1,8,' bit','kc-bit-d-v')}
        ${sRow('kc-chaos-a','Chaos Amount','Sinusoidal destruction','fx',0,1,0.01,0.5,'','kc-chaos-a-v')}
        ${sRow('kc-air-a','Air Amount','16kHz+ air boost','eq',0,1,0.01,0.5,'','kc-air-a-v')}
      </div>
    </div>
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.noise} BASS ENHANCER</div>${tog('kc-bass-on',false)}</div>
      <div class="kc-card-body">
        ${sRow('kc-bass-a','Bass Synth Amount','Sub-harmonic intensity (adds one octave below)','mic',0,1,0.01,0.5,'','kc-bass-a-v')}
        <div style="font-size:9px;color:rgba(255,255,255,0.3);line-height:1.6">
          Synthesizes sub-bass content one octave below your voice for deep rumble. Works best with BASS KING preset.
        </div>
      </div>
    </div>
  </div>

  <!-- ── VOICE ── -->
  <div class="kc-pane" id="pane-voice">
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.vox} PITCH CONTROL</div></div>
      <div class="kc-card-body">
        ${sRow('kc-pitch','Pitch Shift','Semitones (+ up / – down)','vox',-48,48,1,0,' st','kc-pitch-v')}
        ${sRow('kc-deep','Deep Voice','Masculine low-end shift','vox',0,1,0.01,0,'','kc-deep-v')}
        ${sRow('kc-kid','Kid Voice','Child upward shift','vox',0,1,0.01,0,'','kc-kid-v')}
        ${sRow('kc-female','Female Voice','Gentle upward shift','vox',0,1,0.01,0,'','kc-female-v')}
      </div>
    </div>

    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.fx} SONIC MORPH PAD — UNIQUE FEATURE</div></div>
      <div class="kc-card-body" style="gap:4px">
        <div style="font-size:9px;color:rgba(255,255,255,0.35);margin-bottom:2px">Drag to blend between voice modes. X=Robot/Alien · Y=Demon/Alien</div>
        <div id="kc-morph-pad">
          <div class="kc-morph-grid-h"></div>
          <div class="kc-morph-grid-v"></div>
          <span class="kc-morph-label tl">NORMAL</span>
          <span class="kc-morph-label tr">ROBOT</span>
          <span class="kc-morph-label bl">DEMON</span>
          <span class="kc-morph-label br">ALIEN</span>
          <div id="kc-morph-cursor" style="left:0%;top:0%"></div>
        </div>
        <div id="kc-morph-val">NORMAL — drag to morph</div>
      </div>
    </div>

    <div class="kc-label">VOICE PRESETS</div>
    <div class="kc-tone-grid">
      ${[
        {id:'normal',l:'NORMAL',i:'vox'},{id:'robot',l:'ROBOT',i:'fx'},{id:'megaphone',l:'MEGA',i:'spk'},
        {id:'walkie',l:'WALKIE',i:'spk'},{id:'underwater',l:'UNDER',i:'wave'},{id:'alien',l:'ALIEN',i:'vox'},
        {id:'intercom',l:'INTERCOM',i:'dyn'},{id:'radio',l:'RADIO',i:'wave'},
        {id:'cave',l:'CAVE',i:'wave'},{id:'demon',l:'DEMON',i:'dist'},{id:'telephone',l:'PHONE',i:'fx'},{id:'kid',l:'KID',i:'vox'},
      ].map(v=>`<button class="kc-tone-btn${v.id==='normal'?' active':''}" data-tone="${v.id}">${IC[v.i]||''}<span>${v.l}</span></button>`).join('')}
    </div>

    <div class="kc-card" style="margin-top:2px">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.fx} FAKE MUTE / DEAFEN</div></div>
      <div class="kc-card-body">
        <div class="kc-tog-row"><div class="kc-tog-left"><div class="kc-tog-lbl">Fake Mute</div><div class="kc-tog-sub">Appear muted — mic stays active to others</div></div>${tog('kc-fakemute',false)}</div>
        <div class="kc-tog-row"><div class="kc-tog-left"><div class="kc-tog-lbl">Fake Deafen</div><div class="kc-tog-sub">Appear deafened — you still hear everything</div></div>${tog('kc-fakedeaf',false)}</div>
      </div>
    </div>
  </div>

  <!-- ── CLEAN ── -->
  <div class="kc-pane" id="pane-clean">
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.noise} NOISE SUPPRESSOR</div>${tog('kc-ns-on',false)}</div>
      <div class="kc-card-body">
        ${sRow('kc-ns-amt','NS Strength','Higher = more aggressive suppression','noise',0,1,0.01,0.5,'','kc-ns-amt-v')}
        <button id="kc-ns-learn-btn">🎙️ LEARN NOISE PROFILE (hold still, 3 seconds)</button>
        <div id="kc-ns-status"></div>
        <div style="font-size:9px;color:rgba(255,255,255,0.3);line-height:1.7">
          Noise suppressor uses real-time spectral analysis to remove background hum, fan noise, and room noise. Click LEARN to auto-calibrate the noise threshold.
        </div>
      </div>
    </div>
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.clean} AUDIO REPAIR</div></div>
      <div class="kc-card-body">
        ${[
          {id:'kc-deesser-on',l:'De-Esser',s:'Remove harsh "s" and "sh" sibilance'},
          {id:'kc-dehum-on',l:'De-Hum',s:'Remove 50/60 Hz electrical hum'},
          {id:'kc-dehiss-on',l:'De-Hiss',s:'Reduce background hiss'},
          {id:'kc-agc-on',l:'Auto-Gain (AGC)',s:'Automatic volume leveling'},
        ].map(c=>`<div class="kc-tog-row"><div class="kc-tog-left"><div class="kc-tog-lbl">${c.l}</div><div class="kc-tog-sub">${c.s}</div></div>${tog(c.id,false)}</div>`).join('')}
        ${sRow('kc-ess-f','De-Esser Freq','Target sibilance frequency','eq',3000,12000,100,7500,'Hz','kc-ess-f-v')}
        ${sRow('kc-ess-a','De-Esser Amt','Attenuation strength','eq',0,1,0.01,0.5,'','kc-ess-a-v')}
        <div style="display:flex;gap:8px;margin-top:4px">
          <button class="kc-room-btn active" data-hum="50" style="flex:1">50 Hz (EU)</button>
          <button class="kc-room-btn" data-hum="60" style="flex:1">60 Hz (USA)</button>
        </div>
      </div>
    </div>
  </div>

  <!-- ── PRESETS ── -->
  <div class="kc-pane" id="pane-presets">
    <div class="kc-cat-row" id="kc-cats">
      ${Object.keys(PRESET_CATS).map((c,i)=>`<button class="kc-cat-btn${i===0?' active':''}" data-cat="${c}">${c}</button>`).join('')}
    </div>
    <div class="kc-preset-list" id="kc-preset-list">
      ${Object.keys(PRESETS).map(n=>`<div class="kc-preset-item${n==='DEFAULT'?' active':''}" data-preset="${n}"><div class="kc-preset-left"><div class="kc-preset-name">${n}</div><div class="kc-preset-desc">${pDesc(n)}</div></div><span class="kc-preset-badge">${pBadge(n)}</span></div>`).join('')}
    </div>
  </div>

  <!-- ── MP3 ── -->
  <div class="kc-pane" id="pane-mp3">
    <div class="kc-card">
      <div class="kc-card-hdr"><div class="kc-card-title">${IC.snd} MP3 PLAYER — Pipe Music Into Mic</div></div>
      <div class="kc-card-body">
        <label id="kc-mp3-label" for="kc-mp3-inp">${IC.snd}<span id="kc-mp3-name">Click to load audio file…</span></label>
        <input type="file" id="kc-mp3-inp" accept="audio/*" style="display:none">
        <div class="kc-mp3-controls">
          <button class="kc-mp3-btn" id="kc-mp3-play"><svg viewBox="0 0 24 24" fill="#fff"><polygon points="5 3 19 12 5 21 5 3"/></svg></button>
          <button class="kc-mp3-btn" id="kc-mp3-pause"><svg viewBox="0 0 24 24" fill="#fff"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg></button>
          <button class="kc-mp3-btn" id="kc-mp3-stop"><svg viewBox="0 0 24 24" fill="#fff"><rect x="4" y="4" width="16" height="16" rx="2"/></svg></button>
          <button class="kc-mp3-btn" id="kc-mp3-loop"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg></button>
        </div>
        ${sRow('kc-mp3-vol','MP3 Volume','Music level mixed into mic','spk',0,300,1,80,'%','kc-mp3-vol-v')}
        <div class="kc-mp3-prog-wrap"><div class="kc-mp3-prog" id="kc-mp3-prog"></div></div>
      </div>
    </div>
  </div>

  <!-- ── STATS ── -->
  <div class="kc-pane" id="pane-stats">
    <div class="kc-stat-grid">
      <div class="kc-stat-card"><div class="kc-stat-v" id="kc-stat-sess">00:00</div><div class="kc-stat-l">SESSION</div></div>
      <div class="kc-stat-card"><div class="kc-stat-v" id="kc-stat-peak">-∞</div><div class="kc-stat-l">PEAK dB</div></div>
      <div class="kc-stat-card"><div class="kc-stat-v" id="kc-stat-clips">0</div><div class="kc-stat-l">CLIPS</div></div>
      <div class="kc-stat-card"><div class="kc-stat-v" id="kc-stat-gain">1×</div><div class="kc-stat-l">GAIN</div></div>
      <div class="kc-stat-card"><div class="kc-stat-v">${Object.keys(PRESETS).length}</div><div class="kc-stat-l">PRESETS</div></div>
    </div>
    <div class="kc-info-blk">
      <h3>ENGINE STATUS</h3>
      <div style="font-size:11px;line-height:2.2;color:rgba(255,255,255,0.4)">
        AudioContext: <span id="kc-ctx-state" style="color:#fff">Not started</span><br>
        Sample Rate: <span id="kc-sr" style="color:#fff">48 000 Hz</span><br>
        Worklets: <span id="kc-wlt" style="color:#fff">Pending</span><br>
        NS Engine: <span id="kc-ns-eng" style="color:#fff">Ready</span>
      </div>
    </div>
    <div class="kc-info-blk" style="margin-top:6px">
      <h3>DC v4.7.0 VOID EDITION</h3>
      <div class="kc-credit">DC</div>
      <div style="font-size:10px;color:rgba(255,255,255,0.3);margin-top:8px;line-height:1.8">
        1 Billion× Gain · Noise Suppressor · Sonic Morph Pad<br>
        Dual Spectrum Analyzer · 4 Reverb Types · 10-Band EQ<br>
        Chorus · Flanger · Phaser · Vibrato · Tremolo · Bass Synth<br>
        50 Presets · MP3 Player · Fake Mute/Deafen · Air Band
      </div>
    </div>
  </div>


  <div class="kc-pane" id="pane-library">
    <div class="dc-lib-nav" role="tablist" aria-label="Library sections">
      <button class="dc-lib-tab active" data-lib="sets" type="button">Sets</button>
      <button class="dc-lib-tab" data-lib="loads" type="button">Loads</button>
      <button class="dc-lib-tab" data-lib="modules" type="button">Modules</button>
      <button class="dc-lib-tab" data-lib="plugins" type="button">Plugins</button>
    </div>
    <section class="dc-lib-pane active" id="dc-lib-sets">
      <div class="kc-card">
        <div class="kc-card-hdr"><div class="kc-card-title">Configuration sets</div><span class="dc-meta" id="dc-set-count">0 saved</span></div>
        <div class="kc-card-body">
          <div class="dc-inline-form">
            <input id="dc-set-name" type="text" maxlength="48" placeholder="Name this set" aria-label="Set name">
            <button id="dc-save-set" class="dc-primary" type="button">Save current</button>
          </div>
          <div class="dc-action-row">
            <button id="dc-import-set" type="button">Import TXT / JSON</button>
            <button id="dc-export-set" type="button">Export JSON</button><button id="dc-export-txt" type="button">Export TXT</button>
            <button id="dc-download-set" type="button">Download backup</button>
          </div>
          <input id="dc-file" type="file" accept=".json,.txt,application/json,text/plain" hidden>
          <div id="dc-import-status" class="dc-help" role="status">Import validates every setting before applying it.</div>
          <div id="dc-set-list" class="dc-set-list"></div>
        </div>
      </div>
      <div class="kc-card" id="dc-apo-card">
        <div class="kc-card-hdr"><div class="kc-card-title">APO chain engine</div><span class="dc-meta" id="dc-apo-state">Idle</span></div>
        <div class="kc-card-body">
          <p class="dc-help">Import an Equalizer APO / Peace <b>.txt</b> above and it runs live on your mic through a native Web Audio chain: filters, preamp, Wider, Haas, reverbs, basiQ. The chain is swapped with a 60 ms crossfade and ends in a soft limiter, so it never hard-clips or cuts out.</p>
          <div class="dc-status-row"><strong>Active chain</strong><span id="dc-apo-name" class="dc-status pending">None</span></div>
          <div class="dc-setting-row"><div><strong>Bypass chain</strong><div class="dc-help">Hear the mic without the chain.</div></div><label class="dc-switch"><input id="dc-apo-bypass" type="checkbox"><span></span></label></div>
          <div class="dc-setting-row"><div><strong>Preamp ceiling</strong><div class="dc-help">Huge preamps (like +300 dB) are capped here and soft-saturated in stages. Anything past ~+80 dB sounds identical.</div></div><select id="dc-apo-cap"><option value="40">+40 dB</option><option value="60">+60 dB</option><option value="80">+80 dB</option><option value="120">+120 dB</option><option value="300">Full value (default)</option></select></div>
          <div class="dc-setting-row"><div><strong>Extra gain (dB)</strong><div class="dc-help">Added after the whole chain, 0 to 600 dB (300 dB = 1 followed by 15 zeros). Anything past about +80 dB just turns the signal into a full-scale square wave, and room noise becomes full volume too.</div></div><input id="dc-apo-extra" type="number" min="0" max="600" step="10" value="0" style="width:90px"></div>
          <div class="dc-setting-row"><div><strong>Clip guard</strong><div class="dc-help">Transparent below about -2 dB, then a smooth ceiling just under 0 dBFS, so loud presets (like +20 dB preamp) do not hard-clip and crackle. Turn off for a raw, unlimited signal.</div></div><label class="dc-switch"><input id="dc-apo-guard" type="checkbox" checked><span></span></label></div>
          <div class="dc-setting-row"><div><strong>Use real DLL host</strong><div class="dc-help">Runs your actual .dll plugins via the DC VST Host program on this PC (see companion folder). Falls back to the built-in chain if it is not running. <span id="dc-apo-host-state"></span></div></div><label class="dc-switch"><input id="dc-apo-host" type="checkbox"><span></span></label></div>
          <div class="dc-setting-row"><div><strong>Host port</strong></div><input id="dc-apo-host-port" type="number" min="1024" max="65535" value="8777" style="width:90px"></div>
          <div id="dc-apo-report" class="dc-help" role="status"></div>
          <div class="dc-action-row"><button id="dc-apo-off" type="button" class="dc-danger">Turn chain off</button></div>
        </div>
      </div>
    </section>
    <section class="dc-lib-pane" id="dc-lib-loads">
      <div class="kc-card">
        <div class="kc-card-hdr"><div class="kc-card-title">Loads</div><span class="dc-meta" id="dc-load-active">DEFAULT active</span></div>
        <div class="kc-card-body">
          <p class="dc-help">Built-in DC presets are retained. Select a load to preview its settings, then apply it.</p>
          <div class="dc-inline-form">
            <input id="dc-load-name" type="text" maxlength="48" placeholder="Save current as a load">
            <button id="dc-save-load" class="dc-primary" type="button">Save load</button>
          </div>
          <div class="dc-action-row">
            <button id="dc-load-export" type="button">Export loads</button>
            <button id="dc-load-import" type="button">Import loads</button>
          </div>
          <input id="dc-load-file" type="file" accept=".json,.txt,application/json,text/plain" hidden>
          <div id="dc-load-list" class="dc-set-list"></div>
        </div>
      </div>
    </section>
    <section class="dc-lib-pane" id="dc-lib-modules">
      <div class="kc-card"><div class="kc-card-hdr"><div class="kc-card-title">Engine modules</div><span class="dc-meta">Source-verified</span></div>
        <div class="kc-card-body"><p class="dc-help">These entries correspond to processing paths present in the supplied DC source. Browser capability and an active microphone stream determine runtime availability.</p><div id="dc-module-list" class="dc-module-list"></div><button id="dc-open-reverb" type="button" class="dc-primary" style="margin-top:12px">Open Reverb &amp; Ambience controls</button></div>
      </div>
    </section>
    <section class="dc-lib-pane" id="dc-lib-plugins">
      <div class="kc-card"><div class="kc-card-hdr"><div class="kc-card-title">Plugin management</div><span class="dc-meta">No host bundled</span></div>
        <div class="kc-card-body">
          <div class="dc-status-row"><strong>APO chain engine</strong><span id="dc-apo-mod" class="dc-status supported">Built in</span></div>
          <div class="dc-status-row"><strong>Native VST DLLs</strong><span class="dc-status unsupported">Cannot run in a browser</span></div>
          <p class="dc-help">The supplied project contains no VST/VST3 host, plugin runtime, or plugin packages. Native Windows VST/VST3 DLL hosting is not available inside Android browsers or ordinary Chromium extension pages. No plugins are listed as installed or active.</p>
          <div class="dc-status-row"><strong>WebAssembly plugins</strong><span class="dc-status unsupported">Runtime not bundled</span></div>
          <p class="dc-help">A compatible WebAssembly plugin ABI and host would need to be integrated and tested before plugin loading can be enabled. Importing an arbitrary plugin file is therefore disabled rather than presenting a non-functional activation control.</p>
        </div>
      </div>
    </section>
  </div>

  <div class="kc-pane" id="pane-settings">
    <div class="kc-card"><div class="kc-card-hdr"><div class="kc-card-title">Interface</div></div><div class="kc-card-body">
      <div class="dc-setting-row"><div><strong>Floating launcher</strong><div class="dc-help">Show or hide the DC launcher.</div></div><label class="dc-switch"><input id="dc-launcher-toggle" type="checkbox" checked><span></span></label></div>
      <div class="dc-setting-row"><div><strong>Theme</strong><div class="dc-help">Choose the interface appearance.</div></div><select id="dc-theme-select"><option value="light">White / Red</option><option value="dark">Dark</option></select></div>
    </div></div>
    <div class="kc-card"><div class="kc-card-hdr"><div class="kc-card-title">Compatibility & status</div></div><div class="kc-card-body">
      <div class="dc-status-row"><strong>Web Audio API</strong><span id="dc-audio-api-status" class="dc-status">Checking…</span></div>
      <div class="dc-status-row"><strong>AudioContext</strong><span id="dc-audio-context-status" class="dc-status">Not started</span></div>
      <div class="dc-status-row"><strong>Microphone permission</strong><span id="dc-mic-permission-status" class="dc-status">Checking…</span></div>
      <div class="dc-status-row"><strong>Microphone stream</strong><span id="dc-mic-stream-status" class="dc-status">No active stream</span></div>
      <div class="dc-status-row"><strong>Discord page</strong><span id="dc-discord-status" class="dc-status">Checking…</span></div>
      <p class="dc-help">Mobile browsers may restrict microphone capture, audio routing, AudioWorklet modules, and background execution. DC processes streams only when the browser grants access and the audio engine initializes successfully.</p>
    </div></div>
    <div class="kc-card"><div class="kc-card-hdr"><div class="kc-card-title">Configuration & recovery</div></div><div class="kc-card-body">
      <div class="dc-action-row"><button id="dc-backup" type="button">Export configuration backup</button><button id="dc-restore" type="button">Restore backup</button><button id="dc-reset" type="button" class="dc-danger">Reset audio settings</button></div>
      <input id="dc-restore-file" type="file" accept=".json,application/json" hidden>
      <div id="dc-settings-status" class="dc-help" role="status"></div>
      <div class="dc-status-row"><strong>Last runtime error</strong><span id="dc-error-status" class="dc-status">No captured errors</span></div>
      <div class="dc-version">DC v4.7.0 VOID EDITION · Browser audio engine · Native VST hosting unavailable</div>
    </div></div>
  </div>
</div>

<div id="kc-btm-bar">
  <div>
    <div id="kc-btm-preset-label">ACTIVE PRESET</div>
    <div id="kc-btm-preset">DEFAULT</div>
  </div>
  <div style="display:flex;align-items:center;gap:8px">
    <span id="kc-btm-badge">PRESET</span>
    <span id="kc-by">GXNSTA AUDIO</span>
  </div>
</div>
<div id="kc-resize"><svg viewBox="0 0 10 10" stroke="rgba(255,255,255,0.4)" fill="none" stroke-width="1.2"><path d="M8 2L2 8M5 2L2 5M8 5L5 8"/></svg></div>
<div id="kc-toast"></div>
`;
  document.body.appendChild(w);
  w.style.top=window.innerWidth<=600?'8px':'50px';w.style.right=window.innerWidth<=600?'5px':'8px';w.style.left='auto';
  bindAll(bar,overlay,w);
  startIdle();updateDial();updatePresetBar('DEFAULT');
}

/* ============================================================
   EVENT BINDING
============================================================ */
function bindSlider(id,cb,fmt){
  const el=document.getElementById(id);if(!el)return;
  const ve=document.getElementById(id+'-v');
  function upd(){
    const v=parseFloat(el.value);
    const pct=((v-parseFloat(el.min))/(parseFloat(el.max)-parseFloat(el.min)))*100;
    el.style.background=`linear-gradient(90deg,rgba(255,255,255,0.9) ${pct}%,rgba(255,255,255,0.07) ${pct}%)`;
    if(ve)ve.textContent=fmt?fmt(v):v;
    cb(v);
  }
  el.addEventListener('input',upd);
  const pct0=((parseFloat(el.value)-parseFloat(el.min))/(parseFloat(el.max)-parseFloat(el.min)))*100;
  el.style.background=`linear-gradient(90deg,rgba(255,255,255,0.9) ${pct0}%,rgba(255,255,255,0.07) ${pct0}%)`;
}
function bindTog(id,cb){const el=document.getElementById(id);if(el)el.addEventListener('change',()=>cb(el.checked));}
function setSlider(id,val){
  const el=document.getElementById(id);if(!el)return;el.value=val;
  const pct=((val-parseFloat(el.min))/(parseFloat(el.max)-parseFloat(el.min)))*100;
  el.style.background=`linear-gradient(90deg,rgba(255,255,255,0.9) ${pct}%,rgba(255,255,255,0.07) ${pct}%)`;
  const ve=document.getElementById(id+'-v');if(ve)ve.textContent=val;
}
function setTog(id,v){const el=document.getElementById(id);if(el)el.checked=v;}

function toast(msg,dur=2500){
  const t=document.getElementById('kc-toast');if(!t)return;
  t.textContent=msg;t.classList.add('show');
  clearTimeout(t._to);t._to=setTimeout(()=>t.classList.remove('show'),dur);
}


/* ============================================================
   DC LIBRARY + CONFIGURATION IO
============================================================ */
const DC_STORE_KEY='gxnstacord.library.v1';
const DC_LOAD_KEY='gxnstacord.loads.v1';
const DC_UI_KEY='gxnstacord.ui.v1';
const DC_CONFIG_KEYS=new Set(Object.keys(S));
const DC_DEFAULT_CONFIG=JSON.parse(JSON.stringify(S));
const DC_SLIDERS={
  micBoost:'kc-boost',output:'kc-output',width:'kc-width',haas:'kc-haas',masterBoost:'kc-beast',
  inputBoost:'kc-inboost',gateThresh:'kc-gate-t',compThresh:'kc-comp-t',compRatio:'kc-comp-r',
  compAttack:'kc-comp-a',compRelease:'kc-comp-rel',limCeil:'kc-lim-c',clarAmt:'kc-clar-a',
  presenceAmt:'kc-pres-a',reverbAmt:'kc-rev-amt',reverbDecay:'kc-rev-dec',echoDelay:'kc-echo-d',
  echoFB:'kc-echo-f',distAmt:'kc-dist-a',tapeAmt:'kc-tape-a',chaosAmt:'kc-chaos-a',
  chorusRate:'kc-chorus-r',flangerRate:'kc-flanger-r',flangerFB:'kc-flanger-f',tremoloRate:'kc-trem-r',
  tremoloDepth:'kc-trem-d',bitDepth:'kc-bit-d',airAmt:'kc-air-a',bassAmt:'kc-bass-a',
  pitch:'kc-pitch',deepAmt:'kc-deep',kidAmt:'kc-kid',femaleAmt:'kc-female',nsAmt:'kc-ns-amt',
  deEsserFreq:'kc-ess-f',deEsserAmt:'kc-ess-a'
};
const DC_TOGGLES={
  eqOn:'dc-eq-enable',
  gateOn:'kc-gate-card',compOn:'kc-comp-card',limOn:'kc-lim-card',clarOn:'kc-clar-card',presenceOn:'kc-pres-card',
  reverbOn:'kc-reverb-on',echoOn:'kc-echo-on',distOn:'kc-dist-on',tapeOn:'kc-tape-on',chaosOn:'kc-chaos-on',
  bitcrushOn:'kc-bitcrush-on',chorusOn:'kc-chorus-on',flangerOn:'kc-flanger-on',phaserOn:'kc-phaser-on',
  vibratoOn:'kc-vibrato-on',tremoloOn:'kc-tremolo-on',caveOn:'kc-cave-on',airOn:'kc-air-on',
  brillOn:'kc-brill-on',bassOn:'kc-bass-on',nsOn:'kc-ns-on',deEsserOn:'kc-deesser-on',
  deHumOn:'kc-dehum-on',deHissOn:'kc-dehiss-on',agcOn:'kc-agc-on',fakeMute:'kc-fakemute',
  fakeDeafen:'kc-fakedeaf',newLoudOn:'kc-newloud-on'
};
// Storage resilience: localStorage first, IndexedDB persistent fallback, then memory cache.
const DC_MEMORY_STORE=new Map();
let DC_IDB_READY=false,DC_IDB_DB=null;
function dcStorage(){try{return typeof window!=='undefined'?window.localStorage:null;}catch(_){return null;}}
function dcIDBOpen(){return new Promise((resolve,reject)=>{try{if(!window.indexedDB)return reject(new Error('IndexedDB unavailable'));const req=indexedDB.open('DCFallback',1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('values'))req.result.createObjectStore('values');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||new Error('IndexedDB open failed'));}catch(e){reject(e);}});}
function dcIDBGet(db,key){return new Promise((resolve,reject)=>{try{const r=db.transaction('values','readonly').objectStore('values').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}catch(e){reject(e);}});}
function dcIDBSet(db,key,value){return new Promise((resolve,reject)=>{try{const t=db.transaction('values','readwrite');t.objectStore('values').put(value,key);t.oncomplete=()=>resolve(true);t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error);}catch(e){reject(e);}});}
async function dcStorageBootstrap(){
  try{DC_IDB_DB=await dcIDBOpen();for(const key of [DC_STORE_KEY,DC_LOAD_KEY,DC_UI_KEY,'gxnstacord.eqpresets.v1']){const v=await dcIDBGet(DC_IDB_DB,key);if(v!==undefined)DC_MEMORY_STORE.set(key,v);}}catch(e){console.warn('DC fallback storage:',e?.message||e);}
  DC_IDB_READY=true;
}
function dcReadStore(key,fallback=[]){
  try{const st=dcStorage();if(st){const raw=st.getItem(key);if(raw!==null){const v=JSON.parse(raw);if(Array.isArray(v)){DC_MEMORY_STORE.set(key,v);return v;}}}}catch(_){}
  const v=DC_MEMORY_STORE.get(key);return Array.isArray(v)?v:fallback;
}
function dcWriteStore(key,value){
  DC_MEMORY_STORE.set(key,value);
  try{const st=dcStorage();if(st){st.setItem(key,JSON.stringify(value));return true;}}catch(_){}
  if(DC_IDB_DB){dcIDBSet(DC_IDB_DB,key,value).then(()=>toast('Set saved using fallback storage')).catch(e=>toast('Save failed: '+(e?.message||e)));return true;}
  toast('Storage is initializing; changes kept temporarily');return DC_IDB_READY;
}
function dcCloneConfig(config=S){return JSON.parse(JSON.stringify(config));}
function dcValidateConfig(raw,allowEmpty=false){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Configuration must be a JSON object.');
  const clean={};
  for(const [key,value] of Object.entries(raw)){
    if(!DC_CONFIG_KEYS.has(key))continue;
    const current=S[key];
    if(Array.isArray(current)){
      if(key==='eq'){
        // Recover imported EQ data: pad missing bands, ignore invalid entries, clamp supported range.
        const src=Array.isArray(value)?value:[];
        clean[key]=Array.from({length:10},(_,i)=>{
          const n=Number(src[i]);
          return Number.isFinite(n)?Math.max(-20,Math.min(20,n)):0;
        });
      }else{
        if(!Array.isArray(value)||value.length!==current.length||value.some(n=>!Number.isFinite(Number(n))))
          throw new Error('Invalid array setting: '+key+'.');
        clean[key]=value.map(Number);
      }
    }else if(typeof current==='boolean'){
      if(typeof value!=='boolean')throw new Error('Setting "'+key+'" must be true or false.');
      clean[key]=value;
    }else if(typeof current==='number'){
      if(typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>1e12)throw new Error('Setting "'+key+'" must be a valid finite number.');
      const sliderId=DC_SLIDERS[key],slider=sliderId&&document.getElementById(sliderId);
      if(false&&slider){const min=Number(slider.min),max=Number(slider.max);if(Number.isFinite(min)&&value<min||Number.isFinite(max)&&value>max)throw new Error('Setting "'+key+'" is outside its supported range ('+min+' to '+max+').');}
      if(key==='humFreq'&&![50,60].includes(value))throw new Error('Hum frequency must be 50 or 60 Hz.');
      clean[key]=value;
    }else if(typeof current==='string'){
      if(typeof value!=='string'||value.length>80)throw new Error('Setting "'+key+'" must be text.');
      clean[key]=value;
    }
  }
  if(!Object.keys(clean).length&&!allowEmpty)throw new Error('No recognized DC settings were found.');
  return clean;
}
function dcApplyConfig(raw,keepApo){
  if(!keepApo)dcApoDeactivate();
  const cfg=dcValidateConfig(raw);
  Object.assign(S,cfg);
  for(const [key,id] of Object.entries(DC_SLIDERS)){
    if(Object.prototype.hasOwnProperty.call(cfg,key))setSlider(id,S[key]);
  }
  for(const [key,id] of Object.entries(DC_TOGGLES)){
    if(!Object.prototype.hasOwnProperty.call(cfg,key))continue;
    if(id.endsWith('-card')){
      const card=document.getElementById(id);if(card)card.classList.toggle('on',!!S[key]);
      const arc=document.getElementById(id.replace('-card','-arc'));if(arc)arc.setAttribute('stroke',S[key]?'#d62828':'#c5c5c5');
    }else setTog(id,!!S[key]);
  }
  if(cfg.eq){
    cfg.eq.forEach((v,i)=>{const el=document.getElementById('kc-eq'+i);if(el)el.value=v;const val=document.getElementById('kc-eq'+i+'-v');if(val)val.textContent=(v>0?'+':'')+v;});
  }
  if(cfg.reverbType)document.querySelectorAll('.kc-room-btn[data-room]').forEach(b=>b.classList.toggle('active',b.dataset.room===S.reverbType));
  if(cfg.humFreq)document.querySelectorAll('[data-hum]').forEach(b=>b.classList.toggle('active',Number(b.dataset.hum)===S.humFreq));
  S.activePreset='CUSTOM';
  updatePresetBar('CUSTOM');updateDial();drawEQCurve();safeApplyFX();
}
function dcDownload(filename,content,type='application/json'){
  const blob=new Blob([content],{type});const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function dcSetStatus(msg){const el=document.getElementById('dc-import-status');if(el)el.textContent=msg;}
function dcTxtKey(rawKey){
  const key=String(rawKey||'').trim().replace(/^kc-/i,'').replace(/[^a-z0-9]/gi,'').toLowerCase();
  const aliases={
    micboost:'micBoost',micgain:'micBoost',boost:'micBoost',gain:'micBoost',output:'output',outputlevel:'output',mastervolume:'output',mastergain:'output',
    stereowidth:'width',width:'width',haas:'haas',haaseffect:'haas',masterboost:'masterBoost',deltamaster:'newLoudOn',inputboost:'inputBoost',preamp:'inputBoost',
    gatethreshold:'gateThresh',gatethresh:'gateThresh',gate:'gateOn',gateenabled:'gateOn',compthreshold:'compThresh',compressorthreshold:'compThresh',compratio:'compRatio',
    compattack:'compAttack',compressorattack:'compAttack',comprelease:'compRelease',compressorrelease:'compRelease',limiterceiling:'limCeil',limiter:'limOn',
    clarity:'clarOn',clarityamount:'clarAmt',presence:'presenceOn',presenceamount:'presenceAmt',reverb:'reverbOn',reverbon:'reverbOn',reverbmix:'reverbAmt',reverbamount:'reverbAmt',
    reverbdecay:'reverbDecay',reverbtype:'reverbType',delay:'echoOn',echo:'echoOn',echotime:'echoDelay',delaytime:'echoDelay',echofeedback:'echoFB',feedback:'echoFB',
    distortion:'distOn',drive:'distAmt',driveamount:'distAmt',tape:'tapeOn',tapewarmth:'tapeAmt',chaos:'chaosOn',chaosamount:'chaosAmt',
    chorus:'chorusOn',chorusrate:'chorusRate',flanger:'flangerOn',flangerrate:'flangerRate',flangerfeedback:'flangerFB',phaser:'phaserOn',vibrato:'vibratoOn',
    tremolo:'tremoloOn',tremolorate:'tremoloRate',tremolodepth:'tremoloDepth',bitcrusher:'bitcrushOn',bitcrush:'bitcrushOn',bitdepth:'bitDepth',caveecho:'caveOn',
    air:'airOn',airband:'airOn',airamount:'airAmt',brilliance:'brillOn',bass:'bassOn',bassenhancer:'bassOn',bassamount:'bassAmt',pitch:'pitch',deepvoice:'deepAmt',kidvoice:'kidAmt',
    noisegate:'gateOn',noisesuppression:'nsOn',noisesuppressor:'nsOn',noiseamount:'nsAmt',nsstrength:'nsAmt',deesser:'deEsserOn',deesserfrequency:'deEsserFreq',deesseramount:'deEsserAmt',
    dehum:'deHumOn',dehiss:'deHissOn',autogain:'agcOn',fakemute:'fakeMute',fakedeafen:'fakeDeafen',newloud:'newLoudOn',
    eqenabled:'eqOn',eqon:'eqOn',humfrequency:'humFreq'
  };
  if(aliases[key])return aliases[key];
  const direct=Object.keys(S).find(k=>k.toLowerCase()===key);
  if(direct)return direct;
  const sliderId=Object.entries(DC_SLIDERS||{}).find(([k,id])=>id.replace(/^kc-/,'').replace(/[^a-z0-9]/gi,'').toLowerCase()===key);
  return sliderId?.[0]||null;
}
function dcTxtValue(raw,key){
  let v=String(raw??'').trim().replace(/[;,]$/,'').trim();
  if(!v)return '';
  if(/^\[.*\]$/.test(v)){try{return JSON.parse(v.replace(/'/g,'"'));}catch(_){return v.slice(1,-1).split(/[;,\s]+/).filter(Boolean).map(Number);}}
  if(/^(true|yes|on|enabled)$/i.test(v))return true;
  if(/^(false|no|off|disabled)$/i.test(v))return false;
  if(key==='eq'&&/[;,\s]/.test(v))return v.split(/[;,\s]+/).filter(Boolean).map(x=>Number(x.replace(/dB$/i,'')));
  const num=v.match(/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i);
  if(num&&Number.isFinite(Number(num[0])))return Number(num[0]);
  try{return JSON.parse(v);}catch(_){return v;}
}
function dcTxtKey(rawKey){
  const key=String(rawKey||'').trim().replace(/^kc-/i,'').replace(/[^a-z0-9]/gi,'').toLowerCase();
  const aliases={micboost:'micBoost',micgain:'micBoost',boost:'micBoost',gain:'micBoost',output:'output',outputlevel:'output',mastervolume:'output',mastergain:'output',stereowidth:'width',width:'width',haas:'haas',haaseffect:'haas',masterboost:'masterBoost',inputboost:'inputBoost',preamp:'inputBoost',gatethreshold:'gateThresh',gatethresh:'gateThresh',gate:'gateOn',gateenabled:'gateOn',compthreshold:'compThresh',compressorthreshold:'compThresh',compratio:'compRatio',compattack:'compAttack',compressorattack:'compAttack',comprelease:'compRelease',compressorrelease:'compRelease',limiterceiling:'limCeil',limiter:'limOn',clarity:'clarOn',clarityamount:'clarAmt',presence:'presenceOn',presenceamount:'presenceAmt',reverb:'reverbOn',reverbon:'reverbOn',reverbmix:'reverbAmt',reverbamount:'reverbAmt',reverbdecay:'reverbDecay',reverbtype:'reverbType',delay:'echoOn',echo:'echoOn',echotime:'echoDelay',delaytime:'echoDelay',echofeedback:'echoFB',feedback:'echoFB',distortion:'distOn',drive:'distAmt',driveamount:'distAmt',tape:'tapeOn',tapewarmth:'tapeAmt',chaos:'chaosOn',chaosamount:'chaosAmt',chorus:'chorusOn',chorusrate:'chorusRate',flanger:'flangerOn',flangerrate:'flangerRate',flangerfeedback:'flangerFB',phaser:'phaserOn',vibrato:'vibratoOn',tremolo:'tremoloOn',tremolorate:'tremoloRate',tremolodepth:'tremoloDepth',bitcrusher:'bitcrushOn',bitcrush:'bitcrushOn',bitdepth:'bitDepth',caveecho:'caveOn',air:'airOn',airband:'airOn',airamount:'airAmt',brilliance:'brillOn',bass:'bassOn',bassenhancer:'bassOn',bassamount:'bassAmt',pitch:'pitch',deepvoice:'deepAmt',kidvoice:'kidAmt',noisegate:'gateOn',noisesuppression:'nsOn',noisesuppressor:'nsOn',noiseamount:'nsAmt',nsstrength:'nsAmt',deesser:'deEsserOn',deesserfrequency:'deEsserFreq',deesseramount:'deEsserAmt',dehum:'deHumOn',dehiss:'deHissOn',autogain:'agcOn',fakemute:'fakeMute',fakedeafen:'fakeDeafen',newloud:'newLoudOn',eqenabled:'eqOn',eqon:'eqOn',humfrequency:'humFreq'};
  if(aliases[key])return aliases[key];
  return Object.keys(S).find(k=>k.toLowerCase()===key)||null;
}
function dcTxtValue(raw,key){
  const v=String(raw??'').trim().replace(/[;,]$/,'').trim();if(!v)return '';
  if(/^(true|yes|on|enabled)$/i.test(v))return true;if(/^(false|no|off|disabled)$/i.test(v))return false;
  if(key==='eq')return v.replace(/[\[\]]/g,'').split(/[;,\s]+/).filter(Boolean).map(x=>Number(x.replace(/dB$/i,'')));
  const num=v.match(/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i);if(num&&Number.isFinite(Number(num[0])))return Number(num[0]);
  try{return JSON.parse(v);}catch(_){return v.replace(/^['"]|['"]$/g,'');}
}
function dcParseTxt(text,filename='Imported set'){
  const source=String(text||'').replace(/^\uFEFF/,'').trim();if(!source)throw new Error('TXT file is empty.');
  if((source.startsWith('{')&&source.endsWith('}'))||(source.startsWith('[')&&source.endsWith(']'))){try{const obj=JSON.parse(source);const n=dcNormalizeImport(obj,filename);return {items:n.items};}catch(_){/* Continue as tolerant text; preserve malformed lines below. */}}
  if(window.DCApo&&window.DCApo.isApoText(source)){const spec=window.DCApo.parse(source,filename);return {items:[{name:spec.name||'APO chain',config:{},unknownLines:spec.notes.slice(),apo:spec}]};}
  const items=[];let current={name:filename.replace(/\.[^.]+$/,'')||'Imported set',config:{},unknownLines:[]};
  const flush=()=>{if(Object.keys(current.config).length||current.unknownLines.length)items.push(current);current={name:(filename.replace(/\.[^.]+$/,'')||'Imported set')+(items.length?' '+(items.length+1):''),config:{},unknownLines:[]};};
  const freq=['32','63','125','250','500','1000','2000','4000','8000','16000'];
  let preampSeen=false, preampValue=0, filterSeen=false, reverbChunks=0, widerSeen=false, haasSeen=false;
  for(const rawLine of source.split(/\r?\n/)){
    const line=rawLine.trim();if(!line)continue;
    if(/^#\s*SET\b/i.test(line)||/^\[\s*(?:set|preset)(?:\s+\d+)?\s*\]/i.test(line)){flush();preampSeen=false;preampValue=0;filterSeen=false;reverbChunks=0;widerSeen=false;haasSeen=false;continue;}
    // Parse common ReaEQ-style filters into nearest native EQ band (approximation).
    const fm=line.match(/^Filter:\s*ON\s+(PK|LS|HS)\s+Fc\s+([\d.]+)\s*Hz\s+Gain\s+([-+]?\d+(?:\.\d+)?)\s*dB(?:\s+Q\s+([\d.]+))?/i);
    if(fm){const f=Number(fm[2]),g=Number(fm[3]);if(Number.isFinite(f)&&Number.isFinite(g)){if(!Array.isArray(current.config.eq))current.config.eq=Array(10).fill(0);const idx=freq.map(Number).reduce((best,x,i,a)=>Math.abs(x-f)<Math.abs(a[best]-f)?i:best,0);current.config.eq[idx]=Math.max(-20,Math.min(20,current.config.eq[idx]+g));current.config.eqOn=true;filterSeen=true;}current.unknownLines.push('# Imported filter approximated to native EQ: '+rawLine);continue;}
    // Preserve but translate high preamp requests to the extension's accepted 0-100 range.
    const pm=line.match(/^Preamp:\s*([-+]?\d+(?:\.\d+)?)\s*dB/i);
    if(pm){const n=Number(pm[1]);if(Number.isFinite(n)){preampValue=Math.max(preampValue,n);preampSeen=true;current.unknownLines.push('# Original '+rawLine+' (mapped/clamped to DC inputBoost 0-100)');}continue;}
    if(/^VSTPlugin:\s*Library\s+ReverbSolo\.dll/i.test(line)){reverbChunks++;current.unknownLines.push('# VST reverb chunk retained as reference; native reverb approximated');continue;}
    if(/^VSTPlugin:\s*Library\s+Wider\.dll/i.test(line)){widerSeen=true;current.unknownLines.push('# VST width chunk retained as reference; native width approximated');continue;}
    if(/^VSTPlugin:\s*Library\s+(?:QuickHaas|kHs Haas)\.dll/i.test(line)){haasSeen=true;current.unknownLines.push('# VST Haas chunk retained as reference; native Haas approximated');continue;}
    if(/^(#|;|\/\/)/.test(line)||/^\[.+\]$/.test(line)){current.unknownLines.push(rawLine);continue;}
    const m=line.match(/^\s*["']?([A-Za-z][\w .()\-/]*)["']?\s*(?:[:=]|\s+-\s+)\s*(.*?)\s*$/);
    if(!m){current.unknownLines.push(rawLine);continue;}
    const rawKey=m[1].trim(),rawVal=m[2].trim();
    if(/^(name|setname|presetname|profile)$/i.test(rawKey)){if(Object.keys(current.config).length)flush();current.name=rawVal.replace(/^['"]|['"]$/g,'').slice(0,48)||current.name;continue;}
    const band=rawKey.match(/^(?:eq\s*)?(32|63|125|250|500|1000|1k|2k|4k|8k|16k)\s*(?:hz)?$/i);
    if(band){const f=band[1].toLowerCase().replace('1k','1000').replace('2k','2000').replace('4k','4000').replace('8k','8000').replace('16k','16000');const i=freq.indexOf(f);if(i>=0){if(!Array.isArray(current.config.eq))current.config.eq=Array(10).fill(0);current.config.eq[i]=Number(rawVal.replace(/dB/ig,'').trim());continue;}}
    const key=/^equalizer$|^eq$/i.test(rawKey)?'eq':dcTxtKey(rawKey);
    if(!key){current.unknownLines.push(rawLine);continue;}
    const value=dcTxtValue(rawVal,key);
    if(key==='reverbType'&&typeof value==='string'&&!['room','hall','plate','cathedral','ambience'].includes(value.toLowerCase())){current.unknownLines.push(rawLine);continue;}
    current.config[key]=key==='reverbType'?String(value).toLowerCase():value;
  }
  // Convert unsupported effect chunks into bounded native approximations, while retaining original lines as reference.
  if(preampSeen)current.config.inputBoost=Math.max(0,Math.min(100,preampValue));
  if(reverbChunks){current.config.reverbOn=true;current.config.reverbAmt=Math.min(1,Math.max(0.25,0.18*reverbChunks));current.config.reverbDecay=2;current.config.reverbType='ambience';}
  if(widerSeen)current.config.width=Math.max(Number(current.config.width||0),0.35);
  if(haasSeen)current.config.haas=0; // avoid delay/phase issues on browser audio paths
  flush();return {items};
}
function dcUnknownConfigLines(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return [];
  return Object.entries(raw).filter(([key])=>!DC_CONFIG_KEYS.has(key)).map(([key,value])=>'Unsupported JSON field '+key+': '+JSON.stringify(value));
}
function dcNormalizeImport(parsed,filename){
  if(typeof parsed==='string')return dcNormalizeImport(JSON.parse(parsed),filename);
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('Unsupported file structure.');
  if(Array.isArray(parsed.sets)){
    const sets=parsed.sets.map((item,i)=>{
      if(!item||typeof item!=='object')throw new Error('Set '+(i+1)+' is not an object.');
      const rawConfig=item.config||item.settings;
      const hasApo=!!(item.apo&&Array.isArray(item.apo.steps)&&item.apo.steps.length);const out={name:String(item.name||('Imported '+(i+1))).slice(0,48),config:dcValidateConfig(rawConfig||{},hasApo),unknownLines:[...(Array.isArray(item.unknownLines)?item.unknownLines:[]),...dcUnknownConfigLines(rawConfig)]};if(hasApo)out.apo=item.apo;return out;
    });
    if(!sets.length)throw new Error('No sets were found in this file.');
    return {kind:'sets',items:sets};
  }
  if(parsed.config||parsed.settings){
    const rawConfig=parsed.config||parsed.settings;
    const cfg=dcValidateConfig(rawConfig);
    return {kind:'sets',items:[{name:String(parsed.name||filename.replace(/\.[^.]+$/,'')||'Imported set').slice(0,48),config:cfg,unknownLines:[...(Array.isArray(parsed.unknownLines)?parsed.unknownLines:[]),...dcUnknownConfigLines(rawConfig)]}]};
  }
  const cfg=dcValidateConfig(parsed);
  return {kind:'sets',items:[{name:filename.replace(/\.[^.]+$/,'')||'Imported set',config:cfg,unknownLines:dcUnknownConfigLines(parsed)}]};
}
async function dcImportFile(file,kind='sets'){
  if(!file)return;
  try{
    const text=await file.text();let normalized;
    if(file.name.toLowerCase().endsWith('.txt')){
      const parsed=dcParseTxt(text,file.name);
      // Unknown TXT formats are retained as a reference set instead of being discarded.
      // Only recognized, validated settings are ever applied to the live audio engine.
      const rawLines=text.replace(/^\uFEFF/,'').split(/\r?\n/);
      const sourceItems=parsed.items.length?parsed.items:[{name:file.name.replace(/\.[^.]+$/,'')||'Imported TXT',config:{},unknownLines:rawLines}];
      normalized={kind:'sets',items:sourceItems.map(item=>({...item,config:dcValidateConfig(item.config,true),unknownLines:Array.isArray(item.unknownLines)?item.unknownLines:[]}))};
    }else normalized=dcNormalizeImport(JSON.parse(text),file.name);
    const storeKey=kind==='loads'?DC_LOAD_KEY:DC_STORE_KEY;
    const old=dcReadStore(storeKey,[]);
    const incoming=normalized.items.map(x=>({...x,name:x.name.slice(0,48)}));
    const names=new Set(old.map(x=>x.name.toLowerCase()));
    const duplicates=incoming.filter(x=>names.has(x.name.toLowerCase()));
    if(duplicates.length&&!confirm('Replace existing set(s): '+duplicates.map(x=>x.name).join(', ')+'?'))return;
    const merged=old.filter(x=>!incoming.some(y=>y.name.toLowerCase()===x.name.toLowerCase())).concat(incoming);
    if(!dcWriteStore(storeKey,merged))return;
    if(kind!=='loads'&&incoming.length===1&&incoming[0].apo){
      if(dcActivateApo(incoming[0]))dcSetStatus('Imported and running "'+incoming[0].name+'": '+incoming[0].apo.steps.length+' chain steps rebuilt natively (Equalizer APO / VST chain).');
    }else if(kind!=='loads'&&incoming.length===1&&Object.keys(incoming[0].config||{}).length){
      try{dcApplyConfig(incoming[0].config);S.activePreset=incoming[0].name;updatePresetBar(incoming[0].name);dcSetStatus('Imported and applied recognized settings from "'+incoming[0].name+'". '+(incoming[0].unknownLines?.length||0)+' unrecognized line(s) retained.');}
      catch(err){dcSetStatus('Imported and preserved, but live apply was blocked: '+err.message);}
    }else dcSetStatus('Imported '+incoming.length+' item(s). Unsupported lines were preserved; sets with no recognized settings remain reference-only and will not be applied.');
    renderDeltaLibrary();
  }catch(err){dcSetStatus('Import failed: '+err.message);toast('Import failed: '+err.message,4000);}
}
function dcExportSets(key=DC_STORE_KEY,filename='gxnstacord-sets.json'){
  const data={format:'DCLibrary',version:1,sets:dcReadStore(key,[])};
  dcDownload(filename,JSON.stringify(data,null,2));
}
function dcExportTxt(){
  const sets=dcReadStore(DC_STORE_KEY,[]);
  const lines=[];
  sets.forEach((item,i)=>{
    lines.push('# SET '+(i+1), 'name='+item.name);
    Object.entries(item.config||{}).forEach(([key,value])=>lines.push(key+'='+JSON.stringify(value)));
    (item.unknownLines||[]).forEach(line=>lines.push(line));
    lines.push('');
  });
  dcDownload('gxnstacord-sets.txt',lines.join('\n'),'text/plain');
}
function renderDeltaLibrary(){
  const sets=dcReadStore(DC_STORE_KEY,[]),loads=dcReadStore(DC_LOAD_KEY,[]);
  const count=document.getElementById('dc-set-count');if(count)count.textContent=sets.length+' saved';
  const list=document.getElementById('dc-set-list');
  if(list)list.innerHTML=sets.length?sets.map((x,i)=>`<div class="dc-set-item"><div class="dc-set-info"><strong>${escapeHTML(x.name)}</strong><small>${x.apo?('APO chain \u00b7 '+x.apo.steps.length+' steps'):(Object.keys(x.config||{}).length+' settings')}${x.unknownLines?.length&&!x.apo?' · '+x.unknownLines.length+' preserved TXT lines':''}</small></div><div class="dc-set-actions"><button data-action="load" data-index="${i}">Load</button><button data-action="rename" data-index="${i}">Rename</button><button data-action="duplicate" data-index="${i}">Duplicate</button><button data-action="delete" data-index="${i}" class="dc-danger">Delete</button></div></div>`).join(''):'<div class="dc-empty">No saved sets yet. Save the current audio configuration to create one.</div>';
  const loadList=document.getElementById('dc-load-list');
  if(loadList){
    const builtins=Object.keys(PRESETS).map(name=>({name,config:PRESETS[name],builtin:true}));
    const all=builtins.concat(loads.map(x=>({...x,builtin:false})));
    loadList.innerHTML=all.map((x,i)=>{const category=Object.keys(PRESET_CATS).find(c=>c!=='All'&&PRESET_CATS[c].includes(x.name))||'Custom';const description=x.builtin?pDesc(x.name):'User-saved configuration';return `<div class="dc-set-item"><div class="dc-set-info"><strong>${escapeHTML(x.name)}</strong><small>${escapeHTML(category)} · ${escapeHTML(description)}</small></div><div class="dc-set-actions"><button data-action="preview" data-index="${i}">Preview</button><button data-action="apply" data-index="${i}">Apply</button>${x.builtin?'':`<button data-action="delete-load" data-index="${i}">Delete</button>`}</div></div>`}).join('');
    loadList._dcItems=all;
  }
  const mods=document.getElementById('dc-module-list');
  if(mods){
    const available=!!(window.AudioContext||window.webkitAudioContext);
    const modules=[
      ['Web Audio graph','Core capture and processing graph',available],
      ['10-band equalizer','Ten biquad filters connected in the processing chain',eqFilters.length===10],
      ['Dynamics','Compressor and limiter nodes',!!(compNode&&limNode)],
      ['Reverb / impulse response','Room, hall, plate and cathedral impulse responses',!!reverbNode],
      ['Delay / echo','Feedback delay processing',!!delNode],
      ['Voice processing','Pitch and voice effect nodes',!!vOut],
      ['AudioWorklet processor','Custom real-time processor, browser permitting',!!useWL],
      ['Spectrum meters','Input/output analysis and VU meters',!!(anaIn&&anaOut)]
    ];
    mods.innerHTML=modules.map(m=>`<div class="dc-module"><div><strong>${m[0]}</strong><small>${m[1]}</small></div><span class="dc-status ${m[2]?'supported':'pending'}">${m[2]?'Available':'Waiting / unsupported'}</span></div>`).join('');
  }
}
function dcRefreshEQPresets(){
  const select=document.getElementById('dc-eq-load');if(!select)return;
  const presets=dcReadStore('gxnstacord.eqpresets.v1',[]);
  select.innerHTML='<option value="">Load saved preset…</option>'+presets.map((p,i)=>`<option value="${i}">${escapeHTML(p.name)}</option>`).join('');
}
function bindDeltaLibrary(){
  document.getElementById('dc-apo-bypass')?.addEventListener('change',e=>{apoBypass=e.target.checked;dcApoSave();dcApoRebuild();});
  document.getElementById('dc-apo-cap')?.addEventListener('change',e=>{apoCap=Number(e.target.value)||300;dcApoSave();dcApoRebuild();});
  const xEl=document.getElementById('dc-apo-extra');if(xEl){xEl.value=String(apoExtra);xEl.addEventListener('change',e=>{apoExtra=Math.max(0,Math.min(600,Number(e.target.value)||0));e.target.value=String(apoExtra);try{localStorage.setItem('gxnstacord.apo.extra.v1',String(apoExtra));}catch(_){}dcApoRebuild();});}
  const gEl=document.getElementById('dc-apo-guard');if(gEl){gEl.checked=apoGuardOn;gEl.addEventListener('change',e=>{apoGuardOn=e.target.checked;try{localStorage.setItem('gxnstacord.apo.guard.v1',apoGuardOn?'1':'0');}catch(_){}dcApoGuard(!!(apoSpec&&!apoBypass&&window.DCApo));});}
  document.getElementById('dc-apo-host')?.addEventListener('change',e=>{apoHost.on=e.target.checked;dcApoHostSave();if(apoHost.on){apoHost.state='off';dcApoHostEnsure();}else{dcApoHostStop('');dcApoRebuild();}dcApoStatus();});
  document.getElementById('dc-apo-host-port')?.addEventListener('change',e=>{const v=Number(e.target.value);if(v>=1024&&v<=65535){apoHost.port=v;dcApoHostSave();if(apoHost.on){dcApoHostStop('');apoHost.state='off';dcApoHostEnsure();}}});
  document.getElementById('dc-apo-off')?.addEventListener('click',()=>{dcApoDeactivate();toast('APO chain off');});
  dcApoStatus();
  const save=document.getElementById('dc-save-set'),name=document.getElementById('dc-set-name');
  if(save)save.addEventListener('click',()=>{
    const n=(name?.value||'').trim();if(!n){dcSetStatus('Enter a name before saving.');name?.focus();return;}
    const sets=dcReadStore(DC_STORE_KEY,[]);const index=sets.findIndex(x=>x.name.toLowerCase()===n.toLowerCase());
    if(index>=0&&!confirm('Overwrite "'+n+'"?'))return;
    const item={name:n.slice(0,48),config:dcCloneConfig(),unknownLines:[]};if(apoSpec)item.apo=apoSpec;
    if(index>=0)sets[index]=item;else sets.push(item);
    if(dcWriteStore(DC_STORE_KEY,sets)){name.value='';dcSetStatus('Saved "'+item.name+'".');renderDeltaLibrary();}
  });
  document.getElementById('dc-set-list')?.addEventListener('click',e=>{
    const b=e.target.closest('button[data-action]');if(!b)return;
    const sets=dcReadStore(DC_STORE_KEY,[]),i=Number(b.dataset.index),item=sets[i];if(!item)return;
    if(b.dataset.action==='load'){if(item.apo){dcActivateApo(item);return;}try{dcApplyConfig(item.config);S.activePreset=item.name;updatePresetBar(item.name);toast('Loaded '+item.name);}catch(err){dcSetStatus('Load blocked: '+err.message);}}
    if(b.dataset.action==='rename'){const n=prompt('New set name',item.name);if(n&&n.trim()){if(sets.some((x,j)=>j!==i&&x.name.toLowerCase()===n.trim().toLowerCase())){dcSetStatus('A set with that name already exists.');return;}sets[i].name=n.trim().slice(0,48);dcWriteStore(DC_STORE_KEY,sets);renderDeltaLibrary();}}
    if(b.dataset.action==='duplicate'){const n=prompt('Name for duplicate',item.name+' copy');if(n&&n.trim()){if(sets.some(x=>x.name.toLowerCase()===n.trim().toLowerCase())){dcSetStatus('That set name already exists.');return;}sets.push({...item,name:n.trim().slice(0,48),config:dcCloneConfig(item.config)});dcWriteStore(DC_STORE_KEY,sets);renderDeltaLibrary();}}
    if(b.dataset.action==='delete'&&confirm('Delete "'+item.name+'"?')){sets.splice(i,1);dcWriteStore(DC_STORE_KEY,sets);renderDeltaLibrary();}
  });
  document.getElementById('dc-import-set')?.addEventListener('click',()=>document.getElementById('dc-file')?.click());
  document.getElementById('dc-file')?.addEventListener('change',e=>{dcImportFile(e.target.files?.[0],'sets');e.target.value='';});
  document.getElementById('dc-export-set')?.addEventListener('click',()=>dcExportSets());
  document.getElementById('dc-export-txt')?.addEventListener('click',dcExportTxt);
  document.getElementById('dc-download-set')?.addEventListener('click',()=>dcExportSets(DC_STORE_KEY,'gxnstacord-backup.json'));
  document.getElementById('dc-save-load')?.addEventListener('click',()=>{
    const input=document.getElementById('dc-load-name'),n=input?.value.trim();if(!n){toast('Enter a load name');return;}
    const loads=dcReadStore(DC_LOAD_KEY,[]),i=loads.findIndex(x=>x.name.toLowerCase()===n.toLowerCase());
    if(i>=0&&!confirm('Overwrite load "'+n+'"?'))return;
    const item={name:n.slice(0,48),config:dcCloneConfig()};
    if(i>=0)loads[i]=item;else loads.push(item);
    if(dcWriteStore(DC_LOAD_KEY,loads)){input.value='';renderDeltaLibrary();toast('Saved load '+n);}
  });
  document.getElementById('dc-load-list')?.addEventListener('click',e=>{
    const b=e.target.closest('button[data-action]');if(!b)return;
    const items=document.getElementById('dc-load-list')._dcItems||[],x=items[Number(b.dataset.index)];if(!x)return;
    if(b.dataset.action==='preview'){const preview=document.getElementById('dc-load-active');if(preview)preview.textContent='Preview: '+x.name+' · '+Object.keys(x.config).length+' settings · gain '+(x.config.micBoost??'unchanged')+'× · EQ '+(Array.isArray(x.config.eq)?x.config.eq.join('/'):'unchanged');}
    if(b.dataset.action==='apply'){try{if(x.apo){dcActivateApo(x);}else if(x.builtin)applyPreset(x.name);else{dcApplyConfig(x.config);S.activePreset=x.name;updatePresetBar(x.name);}const a=document.getElementById('dc-load-active');if(a)a.textContent=x.name+' active';toast('Applied '+x.name);}catch(err){toast('Could not apply load: '+err.message);}}
    if(b.dataset.action==='delete-load'){const loads=dcReadStore(DC_LOAD_KEY,[]),i=Number(b.dataset.index)-Object.keys(PRESETS).length;if(i>=0&&confirm('Delete this custom load?')){loads.splice(i,1);dcWriteStore(DC_LOAD_KEY,loads);renderDeltaLibrary();}}
  });
  document.getElementById('dc-load-export')?.addEventListener('click',()=>dcExportSets(DC_LOAD_KEY,'gxnstacord-loads.json'));
  document.getElementById('dc-load-import')?.addEventListener('click',()=>document.getElementById('dc-load-file')?.click());
  document.getElementById('dc-load-file')?.addEventListener('change',e=>{dcImportFile(e.target.files?.[0],'loads');e.target.value='';});
}
function escapeHTML(value){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function dcGetUI(){try{const st=dcStorage();if(st){const raw=st.getItem(DC_UI_KEY);if(raw)return JSON.parse(raw);}}catch(_){}return DC_MEMORY_STORE.get(DC_UI_KEY)||{};}
function dcSetUI(patch){const v={...dcGetUI(),...patch};DC_MEMORY_STORE.set(DC_UI_KEY,v);try{const st=dcStorage();if(st)st.setItem(DC_UI_KEY,JSON.stringify(v));}catch(_){}if(DC_IDB_DB)dcIDBSet(DC_IDB_DB,DC_UI_KEY,v).catch(()=>{});return v;}
function refreshDeltaSettings(){
  const ui=dcGetUI(),launcher=document.getElementById('dc-launcher-toggle'),theme=document.getElementById('dc-theme-select');
  if(launcher)launcher.checked=ui.launcher!==false;
  if(theme)theme.value=ui.theme||'light';
  const api=document.getElementById('dc-audio-api-status');if(api){api.textContent=(window.AudioContext||window.webkitAudioContext)?'Supported':'Unavailable';api.className='dc-status '+((window.AudioContext||window.webkitAudioContext)?'supported':'unsupported');}
  const ctx=document.getElementById('dc-audio-context-status');if(ctx)ctx.textContent=audioCtx?audioCtx.state:'Not started';
  const micStream=document.getElementById('dc-mic-stream-status');if(micStream){const active=!!(processedStream&&audioCtx&&audioCtx.state==='running');micStream.textContent=active?'Processing':'No active stream';micStream.className='dc-status '+(active?'supported':'pending');}
  const discord=document.getElementById('dc-discord-status');if(discord){const ok=/discord\.com$/i.test(location.hostname);discord.textContent=ok?'Discord detected':'Not on Discord';discord.className='dc-status '+(ok?'supported':'pending');}
  const perm=document.getElementById('dc-mic-permission-status');
  if(perm){perm.textContent='Browser permission state unavailable';perm.className='dc-status pending';}
  if(navigator.permissions?.query){navigator.permissions.query({name:'microphone'}).then(p=>{if(perm){perm.textContent=p.state;perm.className='dc-status '+(p.state==='granted'?'supported':p.state==='denied'?'unsupported':'pending');}}).catch(()=>{});}
}
function bindDeltaSettings(){
  const ui=dcGetUI();
  const errorStatus=document.getElementById('dc-error-status');
  const reportError=message=>{if(errorStatus){errorStatus.textContent=String(message).slice(0,120);errorStatus.className='dc-status unsupported';}};
  window.addEventListener('error',event=>reportError(event.message||'Runtime error'));
  window.addEventListener('unhandledrejection',event=>reportError(event.reason?.message||event.reason||'Unhandled promise rejection'));
  const launcher=document.getElementById('dc-launcher-toggle');
  if(launcher)launcher.addEventListener('change',()=>{dcSetUI({launcher:launcher.checked});const bar=document.getElementById('kc-bar');if(bar)bar.style.display=launcher.checked?'flex':'none';});
  const theme=document.getElementById('dc-theme-select');
  if(theme)theme.addEventListener('change',()=>{dcSetUI({theme:theme.value});document.getElementById('kc-widget')?.classList.toggle('dc-dark',theme.value==='dark');});
  const backup=()=>dcDownload('gxnstacord-config-backup.json',JSON.stringify({format:'DCBackup',version:1,config:dcCloneConfig(),sets:dcReadStore(DC_STORE_KEY,[]),loads:dcReadStore(DC_LOAD_KEY,[])},null,2));
  document.getElementById('dc-backup')?.addEventListener('click',backup);
  document.getElementById('dc-restore')?.addEventListener('click',()=>document.getElementById('dc-restore-file')?.click());
  document.getElementById('dc-restore-file')?.addEventListener('change',async e=>{
    const f=e.target.files?.[0];e.target.value='';if(!f)return;
    try{
      const data=JSON.parse(await f.text());const cfg=dcValidateConfig(data.config||data.settings);
      if(!confirm('Restore audio configuration and included Library data?'))return;
      dcApplyConfig(cfg);
      if(Array.isArray(data.sets))dcWriteStore(DC_STORE_KEY,data.sets);
      if(Array.isArray(data.loads))dcWriteStore(DC_LOAD_KEY,data.loads);
      renderDeltaLibrary();const st=document.getElementById('dc-settings-status');if(st)st.textContent='Backup restored successfully.';
    }catch(err){const st=document.getElementById('dc-settings-status');if(st)st.textContent='Restore failed: '+err.message;}
  });
  document.getElementById('dc-reset')?.addEventListener('click',()=>{
    if(!confirm('Reset all audio settings to DC defaults?'))return;
    dcApplyConfig(DC_DEFAULT_CONFIG);S.activePreset='DEFAULT';updatePresetBar('DEFAULT');const st=document.getElementById('dc-settings-status');if(st)st.textContent='Audio settings reset to DEFAULT.';
  });
  const saved=dcGetUI();if(saved.launcher===false){const bar=document.getElementById('kc-bar');if(bar)bar.style.display='none';}
  if(saved.theme==='dark')document.getElementById('kc-widget')?.classList.add('dc-dark');
}

function bindAll(bar,overlay,w){
  bar.addEventListener('click',toggleWidget);
  overlay.addEventListener('click',closeWidget);
  document.getElementById('kc-close-btn').addEventListener('click',closeWidget);
  document.getElementById('kc-min-btn').addEventListener('click',closeWidget);

  // Tabs
  document.querySelectorAll('.kc-tab').forEach(btn=>{
    btn.addEventListener('click',()=>{
      document.querySelectorAll('.kc-tab').forEach(b=>b.classList.remove('active'));
      document.querySelectorAll('.kc-pane').forEach(p=>p.classList.remove('active'));
      btn.classList.add('active');
      const pane=document.getElementById('pane-'+btn.dataset.tab);
      if(pane)pane.classList.add('active');
      if(btn.dataset.tab==='eq')setTimeout(()=>{eqCtx=null;drawEQCurve();},30);
      if(btn.dataset.tab==='stats')updateStats();
    });
  });

  // SOUND
  bindSlider('kc-boost',v=>{S.micBoost=v;const ve=document.getElementById('kc-boost-v');if(ve)ve.textContent=fmtDb(v);updateDial();safeApplyFX();},fmtDb);
  bindSlider('kc-output',v=>{S.output=v;safeApplyFX();});
  bindSlider('kc-width',v=>{S.width=v;safeApplyFX();});
  bindSlider('kc-haas',v=>{S.haas=v;safeApplyFX();});
  bindTog('kc-boost-on',v=>{if(!v){S.micBoost=1;setSlider('kc-boost',1);const ve=document.getElementById('kc-boost-v');if(ve)ve.textContent=fmtDb(1);updateDial();}safeApplyFX();});

  // GXNSTA MASTER
  bindTog('kc-newloud-on',v=>{S.newLoudOn=v;safeApplyFX();toast(v?'GXNSTA MASTER ON':'GXNSTA MASTER OFF');});
  bindSlider('kc-beast',v=>{S.masterBoost=v;safeApplyFX();},fmtDb);
  bindSlider('kc-inboost',v=>{S.inputBoost=v;safeApplyFX();},fmtDb);
  {const bv=document.getElementById('kc-beast-v');if(bv)bv.textContent=fmtDb(S.masterBoost);}
  {const iv=document.getElementById('kc-inboost-v');if(iv)iv.textContent=fmtDb(S.inputBoost);}
  {const mv=document.getElementById('kc-boost-v');if(mv)mv.textContent=fmtDb(S.micBoost);}

  // Dynamics sliders
  bindSlider('kc-gate-t',v=>{S.gateThresh=v;safeApplyFX();});
  bindSlider('kc-comp-t',v=>{S.compThresh=v;safeApplyFX();});
  bindSlider('kc-comp-r',v=>{S.compRatio=v;safeApplyFX();});
  bindSlider('kc-comp-a',v=>{S.compAttack=v;safeApplyFX();});
  bindSlider('kc-comp-rel',v=>{S.compRelease=v;safeApplyFX();});
  bindSlider('kc-lim-c',v=>{S.limCeil=v;safeApplyFX();});
  bindSlider('kc-clar-a',v=>{S.clarAmt=v;safeApplyFX();});
  bindSlider('kc-pres-a',v=>{S.presenceAmt=v;safeApplyFX();});

  // Knob cards
  const knobs=[
    {id:'kc-gate',g:()=>S.gateOn,s:v=>S.gateOn=v,vf:()=>S.gateThresh+'dB'},
    {id:'kc-comp',g:()=>S.compOn,s:v=>S.compOn=v,vf:()=>S.compRatio+':1'},
    {id:'kc-lim', g:()=>S.limOn, s:v=>S.limOn=v, vf:()=>S.limCeil+'dB'},
    {id:'kc-clar',g:()=>S.clarOn,s:v=>S.clarOn=v,vf:()=>Math.round(S.clarAmt*100)+'%'},
    {id:'kc-pres',g:()=>S.presenceOn,s:v=>S.presenceOn=v,vf:()=>Math.round(S.presenceAmt*100)+'%'},
  ];
  knobs.forEach(kn=>{
    const card=document.getElementById(kn.id+'-card');if(!card)return;
    card.addEventListener('click',()=>{
      kn.s(!kn.g());const on=kn.g();
      card.classList.toggle('on',on);
      const arc=document.getElementById(kn.id+'-arc');
      if(arc)arc.setAttribute('stroke',on?'rgba(255,255,255,0.9)':'rgba(255,255,255,0.38)');
      const kv=document.getElementById(kn.id+'-kv');if(kv)kv.textContent=kn.vf();
      safeApplyFX();
    });
  });

  // FX toggles
  bindTog('kc-reverb-on',v=>{S.reverbOn=v;safeApplyFX();});
  bindTog('kc-echo-on',v=>{S.echoOn=v;safeApplyFX();});
  bindTog('kc-dist-on',v=>{S.distOn=v;safeApplyFX();});
  bindTog('kc-tape-on',v=>{S.tapeOn=v;safeApplyFX();});
  bindTog('kc-chaos-on',v=>{S.chaosOn=v;safeApplyFX();});
  bindTog('kc-bitcrush-on',v=>{S.bitcrushOn=v;safeApplyFX();});
  bindTog('kc-chorus-on',v=>{S.chorusOn=v;safeApplyFX();});
  bindTog('kc-flanger-on',v=>{S.flangerOn=v;safeApplyFX();});
  bindTog('kc-phaser-on',v=>{S.phaserOn=v;safeApplyFX();});
  bindTog('kc-vibrato-on',v=>{S.vibratoOn=v;safeApplyFX();});
  bindTog('kc-tremolo-on',v=>{S.tremoloOn=v;safeApplyFX();});
  bindTog('kc-cave-on',v=>{S.caveOn=v;safeApplyFX();});
  bindTog('kc-air-on',v=>{S.airOn=v;safeApplyFX();});
  bindTog('kc-brill-on',v=>{S.brillOn=v;safeApplyFX();});
  bindSlider('kc-brill-a',v=>{S.brillAmt=v;const val=document.getElementById('kc-brill-a-v');if(val)val.textContent=Math.round(v*100)+'%';safeApplyFX();});
  bindTog('kc-bass-on',v=>{S.bassOn=v;safeApplyFX();});

  // FX sliders
  bindSlider('kc-rev-amt',v=>{S.reverbAmt=v;safeApplyFX();});
  bindSlider('kc-rev-dec',v=>{S.reverbDecay=v;safeApplyFX();});
  bindSlider('kc-echo-d',v=>{S.echoDelay=v;safeApplyFX();});
  bindSlider('kc-echo-f',v=>{S.echoFB=v;safeApplyFX();});
  bindSlider('kc-dist-a',v=>{S.distAmt=v;safeApplyFX();});
  bindSlider('kc-tape-a',v=>{S.tapeAmt=v;safeApplyFX();});
  bindSlider('kc-chaos-a',v=>{S.chaosAmt=v;safeApplyFX();});
  bindSlider('kc-chorus-r',v=>{S.chorusRate=v;safeApplyFX();});
  bindSlider('kc-flanger-r',v=>{S.flangerRate=v;safeApplyFX();});
  bindSlider('kc-flanger-f',v=>{S.flangerFB=v;safeApplyFX();});
  bindSlider('kc-trem-r',v=>{S.tremoloRate=v;safeApplyFX();});
  bindSlider('kc-trem-d',v=>{S.tremoloDepth=v;safeApplyFX();});
  bindSlider('kc-bit-d',v=>{S.bitDepth=v;safeApplyFX();});
  bindSlider('kc-air-a',v=>{S.airAmt=v;safeApplyFX();});
  bindSlider('kc-bass-a',v=>{S.bassAmt=v;safeApplyFX();});

  // Room type
  document.querySelectorAll('.kc-room-btn[data-room]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      document.querySelectorAll('.kc-room-btn[data-room]').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');S.reverbType=btn.dataset.room;
      if(reverbNode)reverbNode._t=null;
      safeApplyFX();toast('Reverb: '+btn.dataset.room.toUpperCase());
    });
  });

  // Hum freq
  document.querySelectorAll('[data-hum]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      document.querySelectorAll('[data-hum]').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');S.humFreq=parseInt(btn.dataset.hum);safeApplyFX();
    });
  });

  // VOICE
  bindSlider('kc-pitch',v=>{S.pitch=v;safeApplyFX();});
  bindSlider('kc-deep',v=>{S.deepAmt=v;safeApplyFX();});
  bindSlider('kc-kid',v=>{S.kidAmt=v;safeApplyFX();});
  bindSlider('kc-female',v=>{S.femaleAmt=v;safeApplyFX();});

  // Sonic morph pad
  const pad=document.getElementById('kc-morph-pad');
  const cursor=document.getElementById('kc-morph-cursor');
  const morphVal=document.getElementById('kc-morph-val');
  let morphDragging=false;
  function updateMorph(e){
    const rect=pad.getBoundingClientRect();
    const x=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));
    const y=Math.max(0,Math.min(1,(e.clientY-rect.top)/rect.height));
    S.morphX=x;S.morphY=y;
    if(cursor){cursor.style.left=(x*100)+'%';cursor.style.top=(y*100)+'%';}
    const normal=(1-x)*(1-y),robot=x*(1-y),demon=(1-x)*y,alien=x*y;
    const parts=[];
    if(normal>0.15)parts.push('NORMAL');if(robot>0.15)parts.push('ROBOT');
    if(demon>0.15)parts.push('DEMON');if(alien>0.15)parts.push('ALIEN');
    if(morphVal)morphVal.textContent=parts.length?parts.join(' + ') + ' MIX':'CENTER';
    safeApplyFX();
  }
  if(pad){
    pad.addEventListener('mousedown',e=>{morphDragging=true;updateMorph(e);e.preventDefault();});
    document.addEventListener('mousemove',e=>{if(morphDragging)updateMorph(e);});
    document.addEventListener('mouseup',()=>{morphDragging=false;});
    pad.addEventListener('touchstart',e=>{morphDragging=true;updateMorph(e.touches[0]);e.preventDefault();},{passive:false});
    document.addEventListener('touchmove',e=>{if(morphDragging)updateMorph(e.touches[0]);},{passive:false});
    document.addEventListener('touchend',()=>{morphDragging=false;});
  }

  // Tone buttons
  document.querySelectorAll('.kc-tone-btn').forEach(btn=>{
    btn.addEventListener('click',()=>{
      document.querySelectorAll('.kc-tone-btn').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      const t=btn.dataset.tone;
      S.megaphoneOn=t==='megaphone';S.walkieOn=t==='walkie';S.underwaterOn=t==='underwater';
      S.robotOn=t==='robot';S.alienOn=t==='alien'||t==='demon';S.intercomOn=t==='intercom'||t==='telephone';
      S.radioOn=t==='radio';S.caveOn=t==='cave';
      if(t==='kid'){S.kidAmt=0.8;setSlider('kc-kid',0.8);}
      if(t==='demon'){S.morphY=0.85;S.morphX=0.1;if(cursor){cursor.style.left='10%';cursor.style.top='85%';}}
      if(t==='robot'){S.morphX=0.85;S.morphY=0.05;if(cursor){cursor.style.left='85%';cursor.style.top='5%';}}
      if(t==='alien'){S.morphX=0.75;S.morphY=0.75;if(cursor){cursor.style.left='75%';cursor.style.top='75%';}}
      if(t==='normal'){S.morphX=0;S.morphY=0;if(cursor){cursor.style.left='0%';cursor.style.top='0%';}}
      safeApplyFX();
    });
  });

  bindTog('kc-fakemute',v=>{S.fakeMute=v;safeApplyFX();toast(v?'🔇 Fake Mute ON':'Fake Mute OFF');});
  bindTog('kc-fakedeaf',v=>{S.fakeDeafen=v;safeApplyFX();toast(v?'🎧 Fake Deafen ON':'Fake Deafen OFF');});

  // EQ
  EQ_FREQS.forEach((_,i)=>{
    const el=document.getElementById(`kc-eq${i}`);if(!el)return;
    el.addEventListener('input',()=>{
      S.eq[i]=parseFloat(el.value);
      const ve=document.getElementById(`kc-eq${i}-v`);if(ve)ve.textContent=S.eq[i]>0?'+'+S.eq[i]:S.eq[i];
      const pct=((S.eq[i]+20)/40)*100;
      el.style.background=`linear-gradient(180deg,rgba(255,255,255,0.07) ${100-pct}%,rgba(255,255,255,0.9) ${100-pct}%)`;
      safeApplyFX();drawEQCurve();
    });
  });

  const EQ_PS={
    'Flat':[0,0,0,0,0,0,0,0,0,0],'Bass+':[10,8,6,4,0,0,0,0,0,0],'Treble+':[0,0,0,0,0,0,4,6,8,10],
    'Presence':[0,0,-2,0,4,6,4,2,0,-2],'Hi-Fi':[4,2,0,-1,0,0,2,4,6,6],'Scooped':[8,6,0,-4,-6,-4,0,4,6,8],
    'Voice':[-2,0,2,4,6,8,6,4,2,0],'Deep Sub':[16,14,10,4,0,-2,-4,-6,-8,-10],
    'Telephone':[-10,-8,-4,2,6,8,6,2,-4,-12],'Air':[-2,-2,0,0,0,2,4,8,12,14],
    'Lo-Fi':[4,2,0,-2,-4,-2,0,2,4,-4],'Broadcast':[0,1,2,3,4,4,3,2,1,0],
  };
  document.querySelectorAll('.kc-epb').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const vals=EQ_PS[btn.dataset.ep]||[0,0,0,0,0,0,0,0,0,0];
      vals.forEach((v,i)=>{
        S.eq[i]=v;const el=document.getElementById(`kc-eq${i}`);if(el)el.value=v;
        const ve=document.getElementById(`kc-eq${i}-v`);if(ve)ve.textContent=v>0?'+'+v:v;
        const pct=((v+20)/40)*100;if(el)el.style.background=`linear-gradient(180deg,rgba(255,255,255,0.07) ${100-pct}%,rgba(255,255,255,0.9) ${100-pct}%)`;
      });
      safeApplyFX();drawEQCurve();toast('EQ: '+btn.dataset.ep);
    });
  });

  // EQ master bypass and user presets
  bindTog('dc-eq-enable',v=>{S.eqOn=v;safeApplyFX();});
  document.getElementById('dc-eq-reset')?.addEventListener('click',()=>{
    S.eq=[0,0,0,0,0,0,0,0,0,0];
    S.eq.forEach((v,i)=>{const el=document.getElementById('kc-eq'+i);if(el)el.value=0;const ve=document.getElementById('kc-eq'+i+'-v');if(ve)ve.textContent='0';});
    safeApplyFX();drawEQCurve();toast('EQ reset to flat');
  });
  document.getElementById('dc-eq-save')?.addEventListener('click',()=>{
    const name=prompt('Name this EQ preset');if(!name||!name.trim())return;
    const presets=dcReadStore('gxnstacord.eqpresets.v1',[]);
    const item={name:name.trim().slice(0,40),eq:S.eq.slice(),enabled:S.eqOn};
    const at=presets.findIndex(x=>x.name.toLowerCase()===item.name.toLowerCase());
    if(at>=0&&!confirm('Overwrite this EQ preset?'))return;
    if(at>=0)presets[at]=item;else presets.push(item);
    dcWriteStore('gxnstacord.eqpresets.v1',presets);dcRefreshEQPresets();toast('EQ preset saved');
  });
  document.getElementById('dc-eq-load')?.addEventListener('change',e=>{
    const item=dcReadStore('gxnstacord.eqpresets.v1',[])[Number(e.target.value)];
    if(!item)return;
    if(!Array.isArray(item.eq)||item.eq.length!==10||item.eq.some(v=>!Number.isFinite(v)||v< -20||v>20)){toast('Invalid saved EQ preset');return;}
    S.eq=item.eq.slice();S.eqOn=item.enabled!==false;setTog('dc-eq-enable',S.eqOn);
    S.eq.forEach((v,i)=>{const el=document.getElementById('kc-eq'+i);if(el)el.value=v;const ve=document.getElementById('kc-eq'+i+'-v');if(ve)ve.textContent=(v>0?'+':'')+v;});
    safeApplyFX();drawEQCurve();toast('EQ preset loaded');
  });
  dcRefreshEQPresets();
  document.getElementById('dc-open-reverb')?.addEventListener('click',()=>{
    document.querySelector('.dc-main-tab[data-section="audio"]')?.click();
    document.querySelector('.kc-tab[data-tab="fx"]')?.click();
  });

  // CLEAN
  bindTog('kc-ns-on',v=>{S.nsOn=v;const ne=document.getElementById('kc-ns-eng');if(ne)ne.textContent=v?'Active':'Ready';safeApplyFX();});
  bindSlider('kc-ns-amt',v=>{S.nsAmt=v;safeApplyFX();});
  bindTog('kc-deesser-on',v=>{S.deEsserOn=v;safeApplyFX();});
  bindTog('kc-dehum-on',v=>{S.deHumOn=v;safeApplyFX();});
  bindTog('kc-dehiss-on',v=>{S.deHissOn=v;safeApplyFX();});
  bindTog('kc-agc-on',v=>{S.agcOn=v;safeApplyFX();});
  bindSlider('kc-ess-f',v=>{S.deEsserFreq=v;if(deEsserF)deEsserF.frequency.value=v;safeApplyFX();});
  bindSlider('kc-ess-a',v=>{S.deEsserAmt=v;safeApplyFX();});

  // LEARN NOISE
  const learnBtn=document.getElementById('kc-ns-learn-btn');
  const nsStatus=document.getElementById('kc-ns-status');
  if(learnBtn){
    learnBtn.addEventListener('click',()=>{
      if(!audioCtx){toast('⚠️ Join a voice call first to learn noise!');return;}
      learnBtn.classList.add('learning');learnBtn.textContent='⏺ LEARNING NOISE... (hold still)';
      if(nsStatus)nsStatus.textContent='Measuring background noise for 3 seconds...';
      let samples=[],measuring=true;
      const iData=new Uint8Array(anaIn.frequencyBinCount);
      function measure(){if(!measuring)return;anaIn.getByteTimeDomainData(iData);samples.push(calcRMS(iData));requestAnimationFrame(measure);}
      measure();
      setTimeout(()=>{
        measuring=false;
        const avgRMS=samples.reduce((a,b)=>a+b,0)/samples.length;
        const noiseDb=rmsDb(avgRMS);
        const newThresh=Math.max(-80,Math.min(-20,noiseDb+8));
        S.gateThresh=newThresh;setSlider('kc-gate-t',newThresh);
        S.gateOn=true;const gCard=document.getElementById('kc-gate-card');if(gCard)gCard.classList.add('on');
        learnBtn.classList.remove('learning');
        learnBtn.textContent='🎙️ LEARN NOISE PROFILE (hold still, 3 seconds)';
        if(nsStatus)nsStatus.textContent=`✓ Noise learned: ${noiseDb.toFixed(1)} dB → Gate set to ${newThresh.toFixed(1)} dB`;
        safeApplyFX();toast(`✓ Noise learned! Gate → ${newThresh.toFixed(1)} dB`);
      },3000);
    });
  }

  // PRESETS
  document.querySelectorAll('.kc-preset-item[data-preset]').forEach(item=>{
    item.addEventListener('click',()=>applyPreset(item.dataset.preset));
  });
  document.querySelectorAll('.kc-cat-btn').forEach(btn=>{
    btn.addEventListener('click',()=>{
      document.querySelectorAll('.kc-cat-btn').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      const list=PRESET_CATS[btn.dataset.cat]||Object.keys(PRESETS);
      document.querySelectorAll('.kc-preset-item[data-preset]').forEach(item=>{
        item.style.display=list.includes(item.dataset.preset)?'flex':'none';
      });
    });
  });

  // MP3
  setupMP3();

  // Drag + Resize
  setupDrag(w);setupResize(w);

  // Keyboard shortcuts
  document.addEventListener('keydown',e=>{
    if(!e.ctrlKey&&!e.metaKey)return;
    if(e.key==='m'){e.preventDefault();S.fakeMute=!S.fakeMute;setTog('kc-fakemute',S.fakeMute);safeApplyFX();toast(S.fakeMute?'🔇 Fake Mute ON':'Fake Mute OFF');}
    if(e.key==='d'){e.preventDefault();S.fakeDeafen=!S.fakeDeafen;setTog('kc-fakedeaf',S.fakeDeafen);safeApplyFX();toast(S.fakeDeafen?'🎧 Fake Deafen ON':'Fake Deafen OFF');}
    if(e.key==='k'){e.preventDefault();toggleWidget();}
  });

  /* QUICK bar: one-tap presets that apply to the mic chain AND the GOD engine */
  (function(){
    const hdr=document.getElementById('kc-header');if(!hdr||document.getElementById('dc-quick'))return;
    const q=document.createElement('div');q.id='dc-quick';
    q.innerHTML='<div class="dcq-row"><button class="dcq-best" data-q="best" type="button"><span>★</span> BEST OF ALL</button>'
      +'<button class="dcq-byp" data-q="bypass" data-dc-bypass type="button" aria-pressed="false"><b>BYPASS</b><span class="dcb-state">LOUD ON</span></button></div>'
      +'<div class="dcq-row dcq-row2"><button class="dcq-byp dcq-full" data-q="full" data-dc-full type="button"><b>🔥 FULL SEND</b><span class="dcb-state">TAP</span></button></div>'
      +'<div class="dcq-row dcq-row2"><button class="dcq-pc'+((window.DCPlatform&&window.DCPlatform.on)?' on':'')+'" data-q="pc" type="button"><b>🖥 PC SIGN</b><span>'+((window.DCPlatform&&window.DCPlatform.on)?'DESKTOP SITE ON':'TAP: DESKTOP SITE')+'</span></button></div>'
      +'<div class="dcq-chips" role="group" aria-label="Quick presets">'
      +['CLEAN LOUD','CLEAR VOICE 100','GAMING PRO','BROADCAST','DEFAULT'].map(n=>'<button type="button" data-q="p" data-name="'+n+'">'+n+'</button>').join('')
      +'<button type="button" data-q="godoff" class="dcq-warn">GOD OFF</button></div>'
      +'';
    hdr.insertAdjacentElement('afterend',q);
    const jb=document.createElement('div');jb.id='dc-jump';jb.innerHTML='<div class="dcq-chips dcq-jump" role="group" aria-label="Jump to section"><em>JUMP</em>'
      +[['Mic boost','MIC BOOST'],['Presets','ALLBEST'],['GOD','GOD MODE'],['Core','CORESTEREO'],['EQ','10-BAND EQ'],['Comp','COMPRESSOR & LIMITER'],['Modules','MODULES'],['Reverb','REVERB'],['Pitch','PITCH CONTROL'],['Noise','NOISE SUPPRESSOR'],['MP3','MP3 PLAYER'],['Mods','DC MODS'],['Mic test','MICROPHONE TEST'],['Settings','SETS']]
        .map(j=>'<button type="button" data-q="jump" data-key="'+j[1]+'">'+j[0]+'</button>').join('')+'</div>';
    q.insertAdjacentElement('afterend',jb);
    const onQ=e=>{
      const b=e.target.closest('button[data-q]');if(!b)return;const k=b.dataset.q;
      try{
        if(k==='best'){applyPreset('BEST OF ALL');if(window.__dcGodPreset)window.__dcGodPreset('best');toast('★ BEST OF ALL applied — restart your mic if you do not hear a change');}
        else if(k==='p'){applyPreset(b.dataset.name);toast('Preset: '+b.dataset.name);}
        else if(k==='jump'){
          const key=b.dataset.key,norm=t=>t.replace(/\s+/g,' ').trim().toUpperCase();
          const el=[...document.querySelectorAll('#kc-content .dg-banner,#kc-content .kc-card,#kc-content .kc-pane')].find(n=>norm(n.textContent).startsWith(key));
          if(el){if(el.tagName==='DETAILS')el.open=true;el.scrollIntoView({block:'start',behavior:'smooth'});}else toast('Section not loaded yet');
          return;
        }
        else if(k==='full'){if(window.DCFull){window.DCFull.toggle();toast(window.DCFull.on?'FULL SEND — no ceiling, both engines boosted. Re-join voice if you hear no change':'FULL SEND off — protection back on');}return;}
        else if(k==='pc'){if(window.DCPlatform){toast(window.DCPlatform.on?'Desktop site OFF — reloading…':'Desktop site ON (PC sign) — reloading…');setTimeout(()=>window.DCPlatform.toggle(),600);}return;}
        else if(k==='bypass'){window.DCLoud&&window.DCLoud.toggle();toast(window.DCLoud&&window.DCLoud.get().on?'BYPASS ON — clean mic, loud chain skipped':'Bypass off — loud chain active');return;}
        else if(k==='godoff'){if(window.__dcGodPreset)window.__dcGodPreset('off');toast('GOD engine output off');}
        if(k!=='jump'&&k!=='bypass'&&k!=='pc'){q.querySelectorAll('button:not([data-dc-bypass])').forEach(x=>x.classList.remove('on'));b.classList.add('on');}
      }catch(err){console.warn('DC quick bar',err);}
    };
    q.addEventListener('click',onQ);jb.addEventListener('click',onQ);
    if(window.DCLoud)dcLoudApply(window.DCLoud.get());
  })();
  /* floating LOUD BYPASS chip: always reachable, even with the panel closed */
  (function(){
    if(document.getElementById('dc-bypass-chip'))return;
    const c=document.createElement('button');c.id='dc-bypass-chip';c.type='button';c.setAttribute('data-dc-bypass-chip','');c.setAttribute('aria-pressed','false');
    c.innerHTML='<i></i><b>LOUD</b><span class="dcb-state">LOUD ON</span>';
    c.addEventListener('click',()=>{if(window.DCLoud){window.DCLoud.toggle();toast(window.DCLoud.get().on?'BYPASS ON — clean mic':'Bypass off — loud active');}});
    document.body.appendChild(c);if(window.DCLoud)dcLoudApply(window.DCLoud.get());
  })();

  // DC main navigation: keep all original audio panes and bindings intact.
  const mainTabs=[...document.querySelectorAll('.dc-main-tab')];
  function showMainSection(section){
    mainTabs.forEach(b=>b.classList.toggle('active',b.dataset.section===section));
    const audio=section==='audio';
    w.classList.toggle('dc-section-audio',audio);
    ['kc-tabs','kc-spec-section','kc-gain-sec','kc-btm-bar'].forEach(id=>{
      const el=document.getElementById(id);if(el)el.style.display=audio?'':'none';
    });
    document.querySelectorAll('#kc-content>.kc-pane').forEach(p=>p.classList.remove('active'));
    if(audio){
      const current=document.querySelector('.kc-tab.active')?.dataset.tab||'sound';
      document.getElementById('pane-'+current)?.classList.add('active');
    }else{
      document.getElementById(section==='library'?'pane-library':'pane-settings')?.classList.add('active');
    }
    if(section==='library')renderDeltaLibrary();
    if(section==='settings')refreshDeltaSettings();
  }
  mainTabs.forEach(b=>b.addEventListener('click',()=>showMainSection(b.dataset.section)));
  document.querySelectorAll('.dc-lib-tab').forEach(b=>b.addEventListener('click',()=>{
    document.querySelectorAll('.dc-lib-tab').forEach(x=>x.classList.toggle('active',x===b));
    document.querySelectorAll('.dc-lib-pane').forEach(x=>x.classList.toggle('active',x.id==='dc-lib-'+b.dataset.lib));
    if(b.dataset.lib==='sets'||b.dataset.lib==='loads'||b.dataset.lib==='modules')renderDeltaLibrary();
  }));
  bindDeltaLibrary();
  bindDeltaSettings();
  showMainSection('audio');

}

function applyPreset(name){
  const p=PRESETS[name];if(!p)return;
  try{dcApoDeactivate();}catch(_){}
  Object.assign(S,p);
  S.activePreset=name;
  // Reset defaults for fields not in preset
  if(!('reverbOn' in p))S.reverbOn=false;
  if(!('echoOn' in p))S.echoOn=false;
  if(!('distAmt' in p))S.distAmt=0;
  if(!('tapeOn' in p))S.tapeOn=false;
  if(!('chaosOn' in p))S.chaosOn=false;
  if(!('chorusOn' in p))S.chorusOn=false;
  if(!('bitcrushOn' in p))S.bitcrushOn=false;
  if(!('bassOn' in p))S.bassOn=false;
  if(!('morphX' in p))S.morphX=0;
  if(!('morphY' in p))S.morphY=0;
  if(!('deepAmt' in p))S.deepAmt=0;
  if(!('kidAmt' in p))S.kidAmt=0;
  if(!('pitch' in p))S.pitch=0;
  S.megaphoneOn=!!p.megaphoneOn;S.walkieOn=!!p.walkieOn;S.underwaterOn=!!p.underwaterOn;
  S.robotOn=!!p.robotOn;S.alienOn=!!p.alienOn;S.radioOn=!!p.radioOn;
  S.caveOn=!!p.caveOn;S.intercomOn=!!p.intercomOn;

  // Sync UI
  if(S.micBoost!==undefined){setSlider('kc-boost',S.micBoost);const ve=document.getElementById('kc-boost-v');if(ve)ve.textContent=fmtDb(S.micBoost);}
  if(S.output!==undefined)setSlider('kc-output',S.output);
  if(S.width!==undefined)setSlider('kc-width',S.width);
  if(S.pitch!==undefined)setSlider('kc-pitch',S.pitch);
  if(S.deepAmt!==undefined)setSlider('kc-deep',S.deepAmt);
  if(S.kidAmt!==undefined)setSlider('kc-kid',S.kidAmt);
  if(S.reverbAmt!==undefined)setSlider('kc-rev-amt',S.reverbAmt);
  if(S.brillAmt!==undefined)setSlider('kc-brill-a',S.brillAmt);
  if(S.reverbDecay!==undefined)setSlider('kc-rev-dec',S.reverbDecay);
  setTog('kc-reverb-on',!!S.reverbOn);setTog('kc-echo-on',!!S.echoOn);
  setTog('kc-ns-on',!!S.nsOn);setTog('kc-bass-on',!!S.bassOn);
  setTog('kc-chaos-on',!!S.chaosOn);setTog('kc-chorus-on',!!S.chorusOn);
  setTog('kc-bitcrush-on',!!S.bitcrushOn);
  if(S.reverbType)document.querySelectorAll('.kc-room-btn[data-room]').forEach(b=>b.classList.toggle('active',b.dataset.room===S.reverbType));
  if(S.eq)S.eq.forEach((v,i)=>{
    const el=document.getElementById(`kc-eq${i}`);if(el)el.value=v;
    const ve=document.getElementById(`kc-eq${i}-v`);if(ve)ve.textContent=v>0?'+'+v:v;
    const pct=((v+20)/40)*100;if(el)el.style.background=`linear-gradient(180deg,rgba(255,255,255,0.07) ${100-pct}%,rgba(255,255,255,0.9) ${100-pct}%)`;
  });
  // Morph cursor
  const cursor=document.getElementById('kc-morph-cursor');
  if(cursor){cursor.style.left=(S.morphX*100)+'%';cursor.style.top=(S.morphY*100)+'%';}
  const mv=document.getElementById('kc-morph-val');if(mv)mv.textContent=(S.morphX<0.1&&S.morphY<0.1)?'NORMAL — drag to morph':'MORPH ACTIVE';
  document.querySelectorAll('.kc-preset-item[data-preset]').forEach(item=>item.classList.toggle('active',item.dataset.preset===name));
  updatePresetBar(name);safeApplyFX();updateDial();drawEQCurve();
  toast('✓ '+name);
}

function updatePresetBar(n){
  const p=document.getElementById('kc-btm-preset'),b=document.getElementById('kc-btm-badge');
  if(p)p.textContent=n;if(b)b.textContent=pBadge(n);
}

let mp3Loop=false,mp3Audio=null,mp3SrcNode=null;
function setupMP3(){
  const inp=document.getElementById('kc-mp3-inp');if(!inp)return;
  inp.addEventListener('change',async e=>{
    const file=e.target.files[0];if(!file)return;
    const nm=document.getElementById('kc-mp3-name');if(nm)nm.textContent=file.name;
    if(!audioCtx)return;
    const buf=await file.arrayBuffer();
    try{mp3Audio=await audioCtx.decodeAudioData(buf);toast('✓ Audio loaded: '+file.name);}
    catch(err){console.warn('KCv11 mp3:',err);}
  });
  document.getElementById('kc-mp3-play').addEventListener('click',()=>{
    if(!mp3Audio||!audioCtx)return;
    if(mp3SrcNode){try{mp3SrcNode.stop();}catch(_){}}
    mp3SrcNode=audioCtx.createBufferSource();mp3SrcNode.buffer=mp3Audio;mp3SrcNode.connect(mp3Gain);
    mp3SrcNode.loop=mp3Loop;mp3SrcNode.start();toast('▶ Playing audio through mic');
  });
  document.getElementById('kc-mp3-pause').addEventListener('click',()=>{
    if(audioCtx&&audioCtx.state==='running')audioCtx.suspend();else if(audioCtx)audioCtx.resume();
  });
  document.getElementById('kc-mp3-stop').addEventListener('click',()=>{
    if(mp3SrcNode){try{mp3SrcNode.stop();}catch(_){}mp3SrcNode=null;}
  });
  document.getElementById('kc-mp3-loop').addEventListener('click',function(){
    mp3Loop=!mp3Loop;this.style.opacity=mp3Loop?'1':'0.4';if(mp3SrcNode)mp3SrcNode.loop=mp3Loop;
    toast(mp3Loop?'Loop ON':'Loop OFF');
  });
  bindSlider('kc-mp3-vol',v=>{if(mp3Gain)mp3Gain.gain.value=v/100;});
}

function setupDrag(w){
  const hdr=document.getElementById('kc-header');if(!hdr)return;
  let drag=false,sx,sy,ox,oy;
  hdr.addEventListener('mousedown',e=>{if(e.target.closest('.kc-hbtn'))return;drag=true;w.classList.add('dragging');const r=w.getBoundingClientRect();sx=e.clientX;sy=e.clientY;ox=r.left;oy=r.top;e.preventDefault();});
  document.addEventListener('mousemove',e=>{if(!drag)return;w.style.right='auto';w.style.left=Math.max(0,Math.min(window.innerWidth-200,ox+(e.clientX-sx)))+'px';w.style.top=Math.max(0,Math.min(window.innerHeight-100,oy+(e.clientY-sy)))+'px';});
  document.addEventListener('mouseup',()=>{drag=false;w.classList.remove('dragging');});
}
function setupResize(w){
  const h=document.getElementById('kc-resize');if(!h)return;
  let drag=false,sx,sy,ow,oh;
  h.addEventListener('mousedown',e=>{drag=true;const r=w.getBoundingClientRect();sx=e.clientX;sy=e.clientY;ow=r.width;oh=r.height;e.preventDefault();e.stopPropagation();});
  document.addEventListener('mousemove',e=>{if(!drag)return;w.style.width=Math.max(520,Math.min(900,ow+(e.clientX-sx)))+'px';w.style.maxHeight=Math.max(400,Math.min(window.innerHeight-10,oh+(e.clientY-sy)))+'px';});
  document.addEventListener('mouseup',()=>{drag=false;});
}

let widgetOpen=false;
function toggleWidget(){widgetOpen?closeWidget():openWidget();}
function openWidget(){
  const w=document.getElementById('kc-widget'),o=document.getElementById('kc-overlay');
  if(!w)return;w.style.display='flex';o.classList.add('open');
  requestAnimationFrame(()=>w.classList.add('open'));widgetOpen=true;
  specInCtx=null;specOutCtx=null;eqCtx=null;
  if(audioCtx?.state==='suspended')audioCtx.resume().catch(()=>{});
  updateDial();setTimeout(()=>{startIdle();drawEQCurve();},100);
}
function closeWidget(){
  const w=document.getElementById('kc-widget'),o=document.getElementById('kc-overlay');
  if(!w)return;w.classList.remove('open');o.classList.remove('open');widgetOpen=false;
  setTimeout(()=>{if(!widgetOpen&&w)w.style.display='none';},300);
}


/* ============================================================
   DC ANDROID COMPANION (additive module)
   Talks to the Android companion app via the extension background worker (see injector.js / bridge-client.js).
   Nothing here routes audio: it synchronises settings, chain and plugin inventory only.
============================================================ */
let DC_CP={state:'unknown',error:'',snap:null,rev:null,backoff:2500,timer:null,busy:false,msgId:0,pending:new Map()};
window.addEventListener('message',ev=>{
  if(ev.source!==window||ev.origin!==location.origin)return;
  const d=ev.data;if(!d||d.gxnstacordBridgeRes!==true||typeof d.id!=='string')return;
  const p=DC_CP.pending.get(d.id);if(!p)return;DC_CP.pending.delete(d.id);clearTimeout(p.t);p.resolve(d);
});
function dcBridgeCall(op,arg,timeout=12000){
  return new Promise(resolve=>{
    const id='dcb'+(++DC_CP.msgId)+'-'+Math.random().toString(36).slice(2);
    const t=setTimeout(()=>{DC_CP.pending.delete(id);resolve({ok:false,error:'The DC extension did not answer. Reload Discord, and make sure the extension is enabled.'});},timeout);
    DC_CP.pending.set(id,{resolve,t});
    window.postMessage({gxnstacordBridgeReq:true,id,op,arg},location.origin);
  });
}
function dcCpEl(id){return document.getElementById(id);}
function dcCpMsg(text,bad){const el=dcCpEl('dc-cp-msg');if(el){el.textContent=text;el.style.color=bad?'#b91f26':'';}}
function dcCpRenderPlugins(){
  const snap=DC_CP.snap,box=dcCpEl('dc-cp-lists');if(!box)return;
  if(DC_CP.state!=='connected'||!snap){box.innerHTML='<p class="dc-help">Connect to the Android companion to see its real plugin inventory and processing chain.</p>';return;}
  const chain=snap.chain&&snap.chain.slots||[],aap=Array.isArray(snap.plugins)?snap.plugins:[];
  const row=(a,b,cls)=>'<div class="dc-status-row"><strong>'+a+'</strong><span class="dc-status '+(cls||'')+'">'+b+'</span></div>';
  let h='<div class="dc-help" style="margin-top:10px"><strong>Active processing chain (Android engine)</strong></div>';
  chain.forEach(s=>{h+='<div class="dc-setting-row"><div><strong>'+escapeHTML(s.name)+'</strong><div class="dc-help">'+escapeHTML(s.format)+' · '+(s.processing?'processing audio':(s.enabled?(s.bypass?'bypassed':'idle'):'disabled'))+'</div></div><div class="dc-action-row" style="margin:0">'
    +'<label class="dc-switch" title="Enable"><input type="checkbox" data-cp-slot="'+escapeHTML(s.id)+'" data-cp-field="enabled" '+(s.enabled?'checked':'')+'><span></span></label>'
    +'<button type="button" data-cp-slot="'+escapeHTML(s.id)+'" data-cp-field="bypass">'+(s.bypass?'Un-bypass':'Bypass')+'</button></div></div>';});
  h+='<div class="dc-help" style="margin-top:10px"><strong>Installed plugins</strong> — as reported by the companion (AAP on Android, VST3 on a desktop host)</div>';
  if(!aap.length)h+=row('None found','Discovery ran; no AAP plugin apps detected','unsupported');
  aap.forEach(p=>{const cls=p.state==='unsupported'?'unsupported':(p.state==='active'?'supported':'pending');
    h+=row(escapeHTML(p.name||p.id||'Unknown')+' <span class="dc-meta">'+escapeHTML(p.format||'AAP')+(p.version?' v'+escapeHTML(p.version):'')+(p.developer?' · '+escapeHTML(p.developer):'')+'</span>',escapeHTML(p.statusText||p.state||'unknown'),cls)
      +(p.reason?'<p class="dc-help">'+escapeHTML(p.reason)+'</p>':'');});
  h+='<p class="dc-help">VST3 requires a compatible desktop host.</p>';
  box.innerHTML=h;
}
function dcCpRender(){
  const st=DC_CP.state,chip=dcCpEl('dc-cp-state');
  const label={connected:'Connected',unpaired:'Not paired',unreachable:'Not reachable',error:'Error',unknown:'Checking…'}[st]||st;
  if(chip){chip.textContent=label;chip.className='dc-status '+(st==='connected'?'supported':(st==='unknown'?'pending':'unsupported'));}
  const gl=dcCpEl('dc-settings-cp');if(gl){gl.textContent=label;gl.className='dc-status '+(st==='connected'?'supported':(st==='unknown'?'pending':'unsupported'));}
  const connected=st==='connected';
  const pairRow=dcCpEl('dc-cp-pair-row'),actRow=dcCpEl('dc-cp-actions');
  if(pairRow)pairRow.style.display=(st==='unpaired')?'':'none';
  if(actRow)actRow.style.display=connected?'':'none';
  const info=dcCpEl('dc-cp-info');
  if(info){
    if(connected&&DC_CP.snap){const e=DC_CP.snap.engine||{},m=DC_CP.snap.meters||{};
      info.innerHTML='<div class="dc-status-row"><strong>Companion audio engine</strong><span class="dc-status '+(e.running?'supported':'pending')+'">'+(e.running?'Running':'Stopped')+'</span></div>'
      +(e.running?'<div class="dc-help">'+escapeHTML(String(e.sampleRate||'?'))+' Hz · '+escapeHTML(e.api||'?')+' · input: '+escapeHTML(e.inputDevice||'default')+' · output: '+escapeHTML(e.outputDevice||'default')+' · latency ≈ '+escapeHTML(String(e.latencyMs!=null?e.latencyMs:'?'))+' ms · xruns '+escapeHTML(String(m.xruns!=null?m.xruns:0))+'</div>':'')
      +(e.lastError?'<div class="dc-help" style="color:#b91f26">'+escapeHTML(e.lastError)+'</div>':'');
    }else info.innerHTML=DC_CP.error?'<div class="dc-help" style="color:#b91f26">'+escapeHTML(DC_CP.error)+'</div>':'';
  }
  dcCpRenderPlugins();
}
async function dcCpPoll(force){
  if(DC_CP.busy&&!force)return;DC_CP.busy=true;
  try{
    const r=await dcBridgeCall('status',{since:(!force&&DC_CP.state==='connected')?DC_CP.rev:undefined},8000);
    if(!r.ok){DC_CP.state='error';DC_CP.error=r.error||'Bridge failure';DC_CP.backoff=Math.min(30000,DC_CP.backoff*2);}
    else{const s=r.result;DC_CP.state=s.state;DC_CP.error=s.error||'';
      if(s.state==='connected'){DC_CP.backoff=2500;if(s.snapshot){DC_CP.snap=s.snapshot;DC_CP.rev=s.revision;}}
      else{DC_CP.snap=null;DC_CP.rev=null;DC_CP.backoff=Math.min(30000,Math.max(5000,DC_CP.backoff*2));}}
  }finally{DC_CP.busy=false;}
  dcCpRender();dcCpSchedule();
}
function dcCpSchedule(){
  clearTimeout(DC_CP.timer);
  const visible=!!(document.getElementById('dc-lib-plugins')?.classList.contains('active')&&widgetOpen)||!!(document.getElementById('pane-settings')?.classList.contains('active')&&widgetOpen);
  const delay=DC_CP.state==='connected'?(visible?2500:15000):(visible?DC_CP.backoff:30000);  // automatic reconnection with exponential backoff
  DC_CP.timer=setTimeout(()=>dcCpPoll(false),delay);
}
async function dcCpSendSettings(){
  let cfg;try{cfg=dcValidateConfig(dcCloneConfig(S),true);}catch(e){dcCpMsg('Current settings are invalid and were not sent: '+e.message,true);return;}
  delete cfg.activePreset;
  const r=await dcBridgeCall('pushConfig',cfg);
  if(!r.ok){dcCpMsg('Send failed: '+r.error,true);return;}
  const x=r.result||{};dcCpMsg('Sent. Android applied '+(x.applied||[]).length+' setting(s).'+((x.clamped||[]).length?' Limited: '+x.clamped.join('; ')+'.':'')+((x.notImplementedOnAndroid||[]).length?' Not implemented in the Android engine (browser-only): '+x.notImplementedOnAndroid.length+' setting(s).':''));
  dcCpPoll(true);
}
async function dcCpApplyFromAndroid(){
  if(!(DC_CP.snap&&DC_CP.snap.config)){dcCpMsg('No Android settings available yet.',true);return;}
  try{const cfg=dcValidateConfig(DC_CP.snap.config,false);dcApplyConfig(cfg);dcCpMsg('Applied the Android companion\'s '+Object.keys(cfg).length+' settings to this browser engine.');}
  catch(e){dcCpMsg('Android settings failed validation and were not applied: '+e.message,true);}
}
async function dcCpSlot(id,field,value){
  const r=await dcBridgeCall('pushChain',{slots:{[id]:{[field]:value}}});
  if(!r.ok)dcCpMsg('Chain update failed: '+r.error,true);else dcCpMsg('Chain updated.');
  dcCpPoll(true);
}
function dcCompanionInit(){
  const pane=document.getElementById('dc-lib-plugins');if(!pane||document.getElementById('dc-cp-card'))return;
  const card=document.createElement('div');card.className='kc-card';card.id='dc-cp-card';
  card.innerHTML='<div class="kc-card-hdr"><div class="kc-card-title">DC Android Companion</div><span id="dc-cp-state" class="dc-status pending">Checking…</span></div><div class="kc-card-body">'
   +'<p class="dc-help">Pairs this browser with the DC Companion app on the <em>same phone</em> over a private loopback connection. It syncs settings, the processing chain and the plugin inventory. It does <strong>not</strong> send audio to Discord or replace Discord\'s microphone.</p>'
   +'<div id="dc-cp-info"></div>'
   +'<div class="dc-inline-form"><input id="dc-cp-port" type="number" min="1024" max="65535" placeholder="Port (default 8765)" aria-label="Companion bridge port"><button id="dc-cp-saveport" type="button">Set port</button><button id="dc-cp-refresh" type="button">Check connection</button></div>'
   +'<div id="dc-cp-pair-row" class="dc-inline-form" style="display:none"><input id="dc-cp-code" type="text" inputmode="numeric" maxlength="6" placeholder="6-digit code from the app" aria-label="Pairing code"><button id="dc-cp-pair" class="dc-primary" type="button">Pair</button></div>'
   +'<div id="dc-cp-actions" class="dc-action-row" style="display:none"><button id="dc-cp-send" class="dc-primary" type="button">Send current settings to Android</button><button id="dc-cp-pull" type="button">Apply Android settings here</button><button id="dc-cp-unpair" class="dc-danger" type="button">Disconnect &amp; forget</button></div>'
   +'<div id="dc-cp-msg" class="dc-help" role="status"></div><div id="dc-cp-lists"></div></div>';
  pane.appendChild(card);
  const g=document.getElementById('dc-discord-status');
  if(g&&g.parentElement&&!document.getElementById('dc-settings-cp')){const row=document.createElement('div');row.className='dc-status-row';row.innerHTML='<strong>Android Companion</strong><span id="dc-settings-cp" class="dc-status pending">Checking…</span>';g.parentElement.insertAdjacentElement('afterend',row);}
  dcCpEl('dc-cp-refresh').addEventListener('click',()=>{dcCpMsg('');dcCpPoll(true);});
  dcCpEl('dc-cp-saveport').addEventListener('click',async()=>{const r=await dcBridgeCall('setPort',{port:Number(dcCpEl('dc-cp-port').value)});dcCpMsg(r.ok?'Port saved.':r.error,!r.ok);dcCpPoll(true);});
  dcCpEl('dc-cp-pair').addEventListener('click',async()=>{const r=await dcBridgeCall('pair',{code:dcCpEl('dc-cp-code').value.trim()});dcCpMsg(r.ok?'Paired.':r.error,!r.ok);if(r.ok)dcCpEl('dc-cp-code').value='';DC_CP.backoff=2500;dcCpPoll(true);});
  dcCpEl('dc-cp-send').addEventListener('click',dcCpSendSettings);
  dcCpEl('dc-cp-pull').addEventListener('click',dcCpApplyFromAndroid);
  dcCpEl('dc-cp-unpair').addEventListener('click',async()=>{if(!confirm('Disconnect from the Android companion and forget this pairing?'))return;const r=await dcBridgeCall('unpair');dcCpMsg(r.ok?'Disconnected.':r.error,!r.ok);dcCpPoll(true);});
  card.addEventListener('change',e=>{const t=e.target;if(t.matches&&t.matches('input[data-cp-slot]'))dcCpSlot(t.dataset.cpSlot,t.dataset.cpField,t.checked);});
  card.addEventListener('click',e=>{const b=e.target.closest&&e.target.closest('button[data-cp-slot]');if(!b)return;const slot=(DC_CP.snap&&DC_CP.snap.chain.slots||[]).find(s=>s.id===b.dataset.cpSlot);dcCpSlot(b.dataset.cpSlot,'bypass',!(slot&&slot.bypass));});
  document.querySelectorAll('.dc-lib-tab,.dc-main-tab').forEach(b=>b.addEventListener('click',()=>setTimeout(()=>dcCpPoll(true),50)));
  dcCpPoll(true);
}

function dcBuildAll(){buildWidget();try{dcCompanionInit();}catch(e){console.warn('DC companion module failed:',e&&e.message||e);}}
async function dcStart(){await dcStorageBootstrap();if(document.body)dcBuildAll();else document.addEventListener('DOMContentLoaded',dcBuildAll,{once:true});}
dcStart();
})();
