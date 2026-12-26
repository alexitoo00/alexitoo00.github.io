/* HexNet: lets a Hex board and the Hex Game Companion find each other and talk (WebRTC, through PeerJS).
   Automatic way: devices behind the same router share one public IP address. Both sides turn it into the same id, so nobody types
   an address. The board registers under  hexg-<hash of the public IP>-<1..3>  and a companion tries those ids.
   Fallback way: the board also registers under  hexg-c-<CODE>  (a short random code it shows), and a companion can connect with that
   code when the automatic way cannot work (a VPN, a different network, a blocked IP lookup).
   Only the first small messages (a join request and its answer) go through the matchmaking server; after that the two devices
   talk directly. Nothing here knows about tokens or rules: the board and the companion decide what the messages mean. */
(function(){
'use strict';
var VER=1,SECS=15,MAX_HOSTS=3,PREFIX='hexg',CPREFIX='hexg-c',CODE_LEN=5,CODE_ABC='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
var SRC=(document.currentScript&&document.currentScript.src)||location.href;
var cfg={
  // null: the public PeerJS cloud. Anything else is handed to PeerJS as {host,port,path,secure}.
  peer:null,
  // Plain IPv4 lookups, tried in turn. A device on IPv6 only would not match its neighbours, so these are all IPv4 endpoints.
  ipUrls:['https://api.ipify.org?format=json','https://ipv4.icanhazip.com','https://v4.ident.me'],
  // Last resort when every lookup above is blocked: ask a STUN server which public address this device has.
  stunUrls:['stun:stun.l.google.com:19302','stun:stun.cloudflare.com:3478'],
  // Several STUN servers and the free PeerJS relays (TURN), over UDP and over TCP, so the link can still open
  // through a firewall or a router that cannot loop traffic back to the local network.
  ice:[
    {urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302','stun:stun.cloudflare.com:3478']},
    {urls:['turn:eu-0.turn.peerjs.com:3478','turn:eu-0.turn.peerjs.com:3478?transport=tcp','turn:us-0.turn.peerjs.com:3478'],username:'peerjs',credential:'peerjsp'}
  ],
  foundMs:3000,    // no "no such peer" answer after this long: the board exists and the link is being opened
  linkMs:30000     // how long the link may take to open before giving up
};
var over=window.HEXNET_CFG||{};
for(var k in over)cfg[k]=over[k];

function err(code,msg){var e=new Error(msg);e.code=code;return e;}
function ensure(){
  if(window.Peer)return Promise.resolve();
  return new Promise(function(res,rej){
    var s=document.createElement('script');
    s.src=new URL('peerjs.min.js',SRC).href;
    s.onload=function(){window.Peer?res():rej(err('lib','The connection library did not load.'));};
    s.onerror=function(){rej(err('lib','The connection library did not load.'));};
    document.head.appendChild(s);
  });
}
function available(){return !!window.RTCPeerConnection&&!!window.WebSocket;}
function peerOpts(){
  var o={debug:0},p=cfg.peer;
  if(p)for(var k in p)o[k]=p[k];
  if(cfg.ice)o.config={iceServers:cfg.ice,sdpSemantics:'unified-plan',iceCandidatePoolSize:2};
  return o;
}
function srflxIp(cand){var m=/ (\d{1,3}(?:\.\d{1,3}){3}) \d+ typ srflx/.exec(cand||'');return m?m[1]:null;}
function stunIp(){
  return new Promise(function(res,rej){
    var pc,done=false,t;
    try{pc=new RTCPeerConnection({iceServers:[{urls:cfg.stunUrls}]});}catch(e){rej(e);return;}
    function fin(ip){
      if(done)return;done=true;clearTimeout(t);
      try{pc.close();}catch(e){}
      ip?res(ip):rej(err('noip','No public address.'));
    }
    t=setTimeout(function(){fin(null);},5000);
    pc.onicecandidate=function(ev){var ip=srflxIp(ev.candidate&&ev.candidate.candidate);if(ip)fin(ip);};
    try{pc.createDataChannel('x');}catch(e){}
    pc.createOffer().then(function(o){return pc.setLocalDescription(o);}).catch(function(){fin(null);});
  });
}
async function publicIp(){
  for(var i=0;i<cfg.ipUrls.length;i++){
    try{
      var ctl=new AbortController(),t=setTimeout(function(){ctl.abort();},4500);
      var r=await fetch(cfg.ipUrls[i],{signal:ctl.signal,cache:'no-store'});
      clearTimeout(t);
      if(!r.ok)continue;
      var txt=(await r.text()).trim(),ip=txt;
      try{var j=JSON.parse(txt);if(j&&j.ip)ip=String(j.ip);}catch(e){}
      if(/^\d{1,3}(\.\d{1,3}){3}$/.test(ip))return ip;
    }catch(e){}
  }
  try{return await stunIp();}catch(e){}
  throw err('noip','Couldn’t find out which network this device is on. A content blocker or a VPN may be in the way.');
}
async function sha(s){
  try{
    var b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
    return Array.from(new Uint8Array(b)).map(function(x){return x.toString(16).padStart(2,'0');}).join('');
  }catch(e){
    var h=2166136261;for(var i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)>>>0;}
    return h.toString(16).padStart(8,'0').repeat(3);
  }
}
// 12 hex characters that every device behind the same router agrees on
async function netKey(){return (await sha('hexgame-lan-v1:'+await publicIp())).slice(0,12);}
var idFor=function(key,n){return PREFIX+'-'+key+'-'+n;};
var tag=function(key){return key?String(key).slice(0,4):'';};
function newCode(){
  var s='',a=new Uint32Array(CODE_LEN);
  try{crypto.getRandomValues(a);}catch(e){for(var j=0;j<CODE_LEN;j++)a[j]=Math.floor(Math.random()*4294967296);}
  for(var i=0;i<CODE_LEN;i++)s+=CODE_ABC.charAt(a[i]%CODE_ABC.length);
  return s;
}
// what a person typed -> the code, or '' if it cannot be one
function normCode(v){
  var s=String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  return s.length===CODE_LEN&&s.split('').every(function(ch){return CODE_ABC.indexOf(ch)>=0;})?s:'';
}

// The board: waits for join requests. opts.onState(state,detail) and opts.onConn(conn). conn.send(obj) answers, conn.on('data',fn) listens.
// States: starting, hosting {n,key,code,auto,pending,why}, reconnecting, error {message}, stopped.
//   auto  : true when companions on the same network can find the board by themselves (n is its slot, key its network id)
//   code  : the code that always works, also from another network
//   pending: the automatic part is still being set up (the code already works)
//   why   : when auto is false and not pending, the reason
function host(opts){
  var stopped=false,live=new Set(),peers=[],everOpen=false;
  var info={key:null,n:null,code:null,auto:false,why:null,autoDone:false};
  function state(s,d){if(!stopped||s==='stopped'){try{opts.onState&&opts.onState(s,d);}catch(e){}}}
  function emit(){
    if(stopped||!info.code)return;
    everOpen=true;
    state('hosting',{n:info.n,key:info.key,code:info.code,auto:info.auto,pending:!info.autoDone,why:info.autoDone&&!info.auto?info.why:null});
  }
  function signalError(){
    if(stopped||everOpen)return;
    state('error',err('signal','Couldn’t reach the matchmaking service. Is the device online?'));
  }
  // A Peer that registers itself under an id. onTaken() runs if the id is already in use.
  function wire(id,onOpen,onTaken,onFail){
    if(stopped)return null;
    var p=new Peer(id,peerOpts()),opened=false,fails=0,rt=0;
    peers.push(p);
    p.on('open',function(){opened=true;fails=0;onOpen();});
    p.on('connection',function(c){
      live.add(c);c.on('close',function(){live.delete(c);});
      try{opts.onConn&&opts.onConn(c);}catch(e){}
    });
    // once it has worked, a dropped connection (a sleeping laptop, a Wi-Fi change) is retried with growing pauses instead of giving up
    p.on('disconnected',function(){
      if(stopped||p.destroyed||rt)return;
      if(everOpen)state('reconnecting');
      fails++;
      if(fails>40){onFail();return;}
      rt=setTimeout(function(){rt=0;if(!stopped&&!p.destroyed&&p.disconnected){try{p.reconnect();}catch(x){}}},Math.min(30000,500*Math.pow(2,Math.min(fails,6))));
    });
    p.on('error',function(e){
      if(stopped)return;
      if(e.type==='unavailable-id'){try{p.destroy();}catch(x){}onTaken();return;}
      if(!opened&&(e.type==='network'||e.type==='server-error'||e.type==='socket-error'||e.type==='socket-closed'||e.type==='browser-incompatible'))onFail();
    });
    return p;
  }
  function regCode(n){
    if(n>6){signalError();return;}
    var code=newCode();
    wire(CPREFIX+'-'+code,function(){info.code=code;emit();},function(){regCode(n+1);},signalError);
  }
  function regAuto(key,n){
    if(n>MAX_HOSTS){info.autoDone=true;info.auto=false;info.why='Other boards are already hosting on this network.';emit();return;}
    wire(idFor(key,n),function(){info.n=n;info.auto=true;info.autoDone=true;emit();},function(){regAuto(key,n+1);},function(){});
  }
  state('starting');
  ensure().then(function(){
    regCode(0);
    return netKey().then(function(key){info.key=key;regAuto(key,1);},function(e){info.autoDone=true;info.why=(e&&e.message)||'Couldn’t find out the network.';emit();});
  }).catch(function(e){state('error',e);});
  // when the page comes back or the network returns, check the registrations are still alive
  function wake(){peers.forEach(function(p){if(p&&!p.destroyed&&p.disconnected){try{p.reconnect();}catch(e){}}});}
  function vis(){if(document.visibilityState==='visible')wake();}
  document.addEventListener('visibilitychange',vis);
  window.addEventListener('online',wake);
  return {
    stop:function(){
      stopped=true;
      document.removeEventListener('visibilitychange',vis);window.removeEventListener('online',wake);
      live.forEach(function(c){try{c.close();}catch(e){}});live.clear();
      peers.forEach(function(p){try{p.destroy();}catch(e){}});peers=[];
      try{opts.onState&&opts.onState('stopped');}catch(e){}
    },
    connections:function(){return Array.from(live);},
    _peers:function(){return peers.filter(function(p){return !p.destroyed;});}
  };
}

// A companion: looks for a board and sends it info. cb(status,detail):
//  finding, linking {key}, connecting, waiting {secs}, accepted, rejected {reason}, placed, removed, closed, lost,
//  nohost {key,code}, nolink {...diagnostics}, noip, timeout, error {message}
// jo.code: join the board that shows this code instead of looking for one on this network.
function join(info,cb,jo){
  jo=jo||{};
  var code=jo.code?normCode(jo.code):'';
  var peer=null,conn=null,done=false,opened=false,got=false,accepted=false,failed=new Set(),tmr=[],cands=[],ids=[],key=null;
  function say(s,d){try{cb&&cb(s,d||{});}catch(e){}}
  function diag(){
    var d={key:tag(key),code:!!code,tried:ids.length,gone:failed.size,ice:'',host:0,srflx:0,relay:0,mdns:0};
    for(var i=0;i<cands.length;i++){
      var c=cands[i];
      if(c._id&&failed.has(c._id))continue;
      var h=c._hx||{};
      d.host+=h.host||0;d.srflx+=(h.srflx||0)+(h.prflx||0);d.relay+=h.relay||0;d.mdns+=h.mdns||0;
      try{if(!d.ice)d.ice=c.peerConnection.iceConnectionState;}catch(e){}
    }
    return d;
  }
  function end(s,d){
    if(done)return;done=true;tmr.forEach(clearTimeout);
    say(s,d);
    setTimeout(function(){try{conn&&conn.close();}catch(e){}try{peer&&peer.destroy();}catch(e){}},400);
  }
  function after(ms,fn){tmr.push(setTimeout(function(){if(!done)fn();},ms));}
  function watch(c,id){
    c._id=id;c._hx={host:0,srflx:0,prflx:0,relay:0,mdns:0};
    try{
      c.peerConnection.addEventListener('icecandidate',function(ev){
        var s=ev.candidate&&ev.candidate.candidate;if(!s)return;
        var m=/ typ (host|srflx|prflx|relay)/.exec(s);
        if(m){c._hx[m[1]]++;if(m[1]==='host'&&/ [^ ]+\.local /.test(s))c._hx.mdns++;}
      });
    }catch(e){}
  }
  function chosen(c){
    if(conn){try{c.close();}catch(e){}return;}
    conn=c;
    cands.forEach(function(x){if(x!==c){try{x.close();}catch(e){}}});
    say('connecting');
    c.on('data',function(m){
      if(!m||typeof m!=='object')return;
      got=true;
      if(m.t==='queued'){say('waiting',{secs:Number(m.secs)||SECS});}
      else if(m.t==='accepted'){accepted=true;tmr.forEach(clearTimeout);say('accepted');}
      else if(m.t==='rejected'){end('rejected',{reason:String(m.reason||'denied')});}
      else if(m.t==='placed'){end('placed');}
      else if(m.t==='removed'){end('removed');}
    });
    c.on('close',function(){if(!done)end(accepted?'lost':'closed');});
    c.on('error',function(){if(!done)end(accepted?'lost':'closed');});
    try{c.send(Object.assign({t:'join',v:VER},info));}catch(e){end('error',{message:'Couldn’t send the request.'});return;}
    // the board shows the request for SECS seconds, then answers
    after((SECS+8)*1000,function(){end('timeout');});
  }
  say('finding');
  var keyP=code?Promise.resolve(null):netKey().catch(function(e){if(e&&e.code==='noip')return {noip:true};throw e;});
  Promise.all([keyP,ensure()]).then(function(r){
    if(done)return;
    if(r[0]&&r[0].noip){end('noip',{});return;}
    key=r[0];
    ids=code?[CPREFIX+'-'+code]:[1,2,3].map(function(n){return idFor(key,n);});
    peer=new Peer(undefined,peerOpts());
    peer.on('error',function(e){
      if(done)return;
      if(e.type==='peer-unavailable'){
        var m=/peer\s+(\S+)/.exec(e.message||'');if(m)failed.add(m[1]);
        if(!conn&&cands.length&&failed.size>=ids.length)end('nohost',{key:tag(key),code:!!code});
        return;
      }
      if(!opened||e.type==='network'||e.type==='server-error'||e.type==='socket-error'||e.type==='socket-closed'){
        end('error',{message:'Couldn’t reach the matchmaking service. Is the device online?'});
      }
    });
    peer.on('open',function(){
      opened=true;
      ids.forEach(function(id){
        var c=peer.connect(id,{reliable:true,serialization:'json'});
        cands.push(c);watch(c,id);
        c.on('open',function(){if(!done)chosen(c);});
      });
      // a board that exists answers right away if it does not; silence means it is there and the link is being opened
      after(cfg.foundMs,function(){if(!conn&&failed.size<ids.length)say('linking',{key:tag(key)});});
      after(cfg.linkMs,function(){if(!conn)end(failed.size>=ids.length?'nohost':'nolink',failed.size>=ids.length?{key:tag(key),code:!!code}:diag());});
    });
  }).catch(function(e){end('error',{message:e&&e.message||'Something went wrong.'});});
  return {cancel:function(){end('cancelled');}};
}

window.HexNet={VER:VER,SECS:SECS,cfg:cfg,available:available,netKey:netKey,tag:tag,normCode:normCode,host:host,join:join,ensure:ensure,_srflxIp:srflxIp};
})();
