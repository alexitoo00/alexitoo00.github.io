/* HexNet: lets a Hex board and the Hex Game Companion find each other on the same network and talk (WebRTC, through PeerJS).
   Devices behind the same router share one public IP address. Both sides turn it into the same id, so nobody types an address.
   The board registers under  hexg-<hash of the public IP>-<1..3>  and a companion tries those ids. Only the first small messages
   (a join request and its answer) go through the matchmaking server; after that the two devices talk directly.
   Nothing here knows about tokens or rules: the board and the companion decide what the messages mean. */
(function(){
'use strict';
var VER=1,SECS=15,MAX_HOSTS=3,PREFIX='hexg';
var SRC=(document.currentScript&&document.currentScript.src)||location.href;
var cfg={
  // null: the public PeerJS cloud. Anything else is handed to PeerJS as {host,port,path,secure}.
  peer:null,
  // Plain IPv4 lookups, tried in turn. A device on IPv6 only would not match its neighbours, so these are all IPv4 endpoints.
  ipUrls:['https://api.ipify.org?format=json','https://ipv4.icanhazip.com','https://v4.ident.me'],
  ice:null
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
  if(cfg.ice)o.config={iceServers:cfg.ice};
  return o;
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
  throw err('noip','Couldn’t find out which network this device is on. Is it online?');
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

// The board: waits for join requests. opts.onState(state,detail) and opts.onConn(conn). conn.send(obj) answers, conn.on('data',fn) listens.
function host(opts){
  var peer=null,stopped=false,live=new Set();
  function state(s,d){if(!stopped||s==='stopped'){try{opts.onState&&opts.onState(s,d);}catch(e){}}}
  function reg(key,n){
    if(stopped)return;
    if(n>MAX_HOSTS){state('error',err('busy','Other boards are already hosting on this network.'));return;}
    var p=new Peer(idFor(key,n),peerOpts());peer=p;
    p.on('open',function(){state('hosting',{n:n});});
    p.on('connection',function(c){
      live.add(c);c.on('close',function(){live.delete(c);});
      try{opts.onConn&&opts.onConn(c);}catch(e){}
    });
    p.on('disconnected',function(){if(!stopped){state('reconnecting');try{p.reconnect();}catch(e){}}});
    p.on('error',function(e){
      if(stopped)return;
      if(e.type==='unavailable-id'){try{p.destroy();}catch(x){}reg(key,n+1);return;}
      if(e.type==='network'||e.type==='server-error'||e.type==='socket-error'||e.type==='socket-closed'||e.type==='browser-incompatible'){
        state('error',err('signal','Couldn’t reach the matchmaking service. Is the device online?'));
      }
    });
  }
  state('starting');
  Promise.all([netKey(),ensure()]).then(function(r){reg(r[0],1);}).catch(function(e){state('error',e);});
  return {
    stop:function(){
      stopped=true;
      live.forEach(function(c){try{c.close();}catch(e){}});live.clear();
      try{peer&&peer.destroy();}catch(e){}
      peer=null;
      try{opts.onState&&opts.onState('stopped');}catch(e){}
    },
    connections:function(){return Array.from(live);}
  };
}

// A companion: looks for a board on the same network and sends it info. cb(status,detail):
//  finding, connecting, waiting {secs}, accepted, rejected {reason}, placed, removed, closed, lost, nohost, timeout, error {message}
function join(info,cb){
  var peer=null,conn=null,done=false,opened=false,got=false,accepted=false,failed=new Set(),tmr=[],cands=[];
  function say(s,d){try{cb&&cb(s,d||{});}catch(e){}}
  function end(s,d){
    if(done)return;done=true;tmr.forEach(clearTimeout);
    say(s,d);
    setTimeout(function(){try{conn&&conn.close();}catch(e){}try{peer&&peer.destroy();}catch(e){}},400);
  }
  function after(ms,fn){tmr.push(setTimeout(function(){if(!done)fn();},ms));}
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
    c.on('close',function(){if(!done)end(accepted?'lost':(got?'closed':'closed'));});
    c.on('error',function(){if(!done)end(accepted?'lost':'closed');});
    try{c.send(Object.assign({t:'join',v:VER},info));}catch(e){end('error',{message:'Couldn’t send the request.'});return;}
    // the board shows the request for SECS seconds, then answers
    after((SECS+8)*1000,function(){end('timeout');});
  }
  say('finding');
  Promise.all([netKey(),ensure()]).then(function(r){
    if(done)return;
    var key=r[0];
    peer=new Peer(undefined,peerOpts());
    peer.on('error',function(e){
      if(done)return;
      if(e.type==='peer-unavailable'){
        var m=/peer\s+(\S+)/.exec(e.message||'');if(m)failed.add(m[1]);
        if(!conn&&cands.length&&failed.size>=MAX_HOSTS)end('nohost');
        return;
      }
      if(!opened||e.type==='network'||e.type==='server-error'||e.type==='socket-error'||e.type==='socket-closed'){
        end('error',{message:'Couldn’t reach the matchmaking service. Is the device online?'});
      }
    });
    peer.on('open',function(){
      opened=true;
      for(var n=1;n<=MAX_HOSTS;n++){
        var c=peer.connect(idFor(key,n),{reliable:true,serialization:'json'});
        cands.push(c);
        (function(c){c.on('open',function(){if(!done)chosen(c);});})(c);
      }
      after(10000,function(){if(!conn)end('nohost');});
    });
  }).catch(function(e){end('error',{message:e&&e.message||'Something went wrong.'});});
  return {cancel:function(){end('cancelled');}};
}

window.HexNet={VER:VER,SECS:SECS,cfg:cfg,available:available,netKey:netKey,host:host,join:join,ensure:ensure};
})();
