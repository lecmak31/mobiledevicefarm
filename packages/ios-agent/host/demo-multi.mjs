/**
 * MULTI-DEVICE demo: several iPhones side by side in the browser, each
 * controlled over our thin channel.
 *
 * Key point: ports are PER-DEVICE (each phone has its own localhost), so on the
 * device they all keep the same ports (WDA 8100, FastInput 8300, MJPEG 9100),
 * and we distinguish them ON THE HOST via iproxy → different host ports. This way
 * the "many at once" proof doesn't even need changes to the agent.
 *
 * Assumed forward (per phone), e.g. iproxy:
 *   phone A: iproxy 8100:8100 8300:8300 9100:9100 -u <UDID_A>
 *   phone B: iproxy 8101:8100 8301:8300 9101:9100 -u <UDID_B>
 *
 * Start:  node packages/ios-agent/host/demo-multi.mjs
 *         → http://localhost:8090
 */

import http from 'node:http';
import { ThinInputClient } from './thin-input-client.mjs';

const PORT = 8090;

// Mapping HOST ports to devices (device-side is always 8100/8300/9100).
const DEVICES = [
  { name: 'iPhone 15 · iOS 26', wdaPort: 8100, inputPort: 8300, mjpegPort: 9100 },
  { name: 'iPhone 17 · iOS 27', wdaPort: 8101, inputPort: 8301, mjpegPort: 9101 },
];

// Input client + screen size for each device.
for (const d of DEVICES) {
  d.input = new ThinInputClient({ host: '127.0.0.1', port: d.inputPort });
  d.screen = { width: 393, height: 852 };
  try {
    await d.input.connect();
    d.screen = await d.input.info();
    d.online = true;
    console.log(`[demo] ${d.name}: ${d.screen.width}×${d.screen.height} (input :${d.inputPort})`);
  } catch {
    d.online = false;
    console.log(`[demo] ${d.name}: channel :${d.inputPort} unreachable — showing video only`);
  }
}

function htmlPage() {
  const cards = DEVICES.map((d, i) => `
    <div class="karta">
      <div class="tytul">${d.name} ${d.online ? '' : '<span class="off">(wejście offline)</span>'}</div>
      <div class="telefon" data-i="${i}" data-w="${d.screen.width}" data-h="${d.screen.height}">
        <img class="ekran" src="/stream/${i}" alt="${d.name}">
      </div>
      <button onclick="home(${i})">● Home</button>
    </div>`).join('');
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>iPhone'y — podgląd na żywo</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;background:#0b0e14;color:#e5e9f0;font:14px -apple-system,system-ui,sans-serif;
       padding:20px;display:flex;flex-direction:column;align-items:center;gap:8px}
  h1{font-size:15px;color:#aab2c5;font-weight:600;margin:0 0 12px}
  .rzad{display:flex;gap:28px;align-items:flex-start;flex-wrap:wrap;justify-content:center}
  .karta{display:flex;flex-direction:column;align-items:center;gap:10px}
  .tytul{font-size:13px;color:#aab2c5}
  .off{color:#f87171}
  .telefon{position:relative;border:10px solid #1c2233;border-radius:34px;overflow:hidden;
           box-shadow:0 16px 44px rgba(0,0,0,.5);background:#000}
  .ekran{display:block;width:280px;height:auto;touch-action:none;cursor:crosshair}
  button{background:#232b40;color:#e5e9f0;border:1px solid #33405c;border-radius:8px;
         padding:6px 14px;font-size:13px;cursor:pointer}
  button:hover{background:#2c364f}
  .flash{position:absolute;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;
         border:2px solid #4ade80;background:rgba(74,222,128,.25);pointer-events:none;
         animation:puff .4s ease-out forwards}
  @keyframes puff{from{transform:scale(.4);opacity:1}to{transform:scale(1.3);opacity:0}}
</style></head><body>
  <h1>Wiele iPhone'ów naraz — obraz: MJPEG (WDA) · wejście: chudy kanał 8300+</h1>
  <div class="rzad">${cards}</div>
<script>
  function post(p,b){fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(b)}).catch(()=>{});}
  function flash(tel,cx,cy){const d=document.createElement('div');d.className='flash';
    d.style.left=cx+'px';d.style.top=cy+'px';tel.appendChild(d);setTimeout(()=>d.remove(),400);}
  document.querySelectorAll('.telefon').forEach(tel=>{
    const i=+tel.dataset.i, W=+tel.dataset.w, H=+tel.dataset.h;
    const img=tel.querySelector('.ekran');
    let start=null;
    function pkt(e){const r=img.getBoundingClientRect();
      return {x:(e.clientX-r.left)/r.width*W, y:(e.clientY-r.top)/r.height*H,
              cx:e.clientX-tel.getBoundingClientRect().left, cy:e.clientY-tel.getBoundingClientRect().top};}
    img.addEventListener('pointerdown',e=>{start=pkt(e);img.setPointerCapture(e.pointerId);});
    img.addEventListener('pointerup',e=>{ if(!start)return; const p=pkt(e);
      const dist=Math.hypot(p.x-start.x,p.y-start.y);
      if(dist<8){post('/tap/'+i,{x:start.x,y:start.y});flash(tel,start.cx,start.cy);}
      else{post('/swipe/'+i,{x1:start.x,y1:start.y,x2:p.x,y2:p.y,ms:Math.min(400,Math.max(120,dist))});flash(tel,p.cx,p.cy);}
      start=null;});
  });
  function home(i){post('/home/'+i,{});}
  window.home=home;
</script></body></html>`;
}

function readBody(req){return new Promise(r=>{let d='';req.on('data',c=>d+=c);
  req.on('end',()=>{try{r(JSON.parse(d||'{}'))}catch{r({})}});});}

const server = http.createServer(async (req, res) => {
  const m = req.url.match(/^\/(stream|tap|swipe|home)\/(\d+)$/);
  if (req.url === '/') { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); return res.end(htmlPage()); }
  if (m && m[1] === 'stream') {
    const d = DEVICES[+m[2]];
    const up = http.get({ host:'127.0.0.1', port:d.mjpegPort, path:'/' }, r => { res.writeHead(200, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end('brak MJPEG'); });
    req.on('close', () => up.destroy());
    return;
  }
  if (m && req.method === 'POST') {
    const d = DEVICES[+m[2]]; const b = await readBody(req);
    if (d?.online) {
      if (m[1]==='tap') d.input.tap(b.x,b.y);
      else if (m[1]==='swipe') d.input.swipe(b.x1,b.y1,b.x2,b.y2,b.ms??200);
      else if (m[1]==='home') d.input.button(0);
    }
    res.writeHead(200); return res.end('ok');
  }
  res.writeHead(404); res.end();
});
server.listen(PORT, () => console.log(`[demo] open http://localhost:${PORT}`));
