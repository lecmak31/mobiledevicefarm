/**
 * Demo: a live iPhone screen in the browser + control over our thin channel.
 *
 * This is NOT an @mdf/web integration — it's a standalone preview to see the
 * whole loop (video + our fast input) in the browser, the iOS equivalent of what
 * scrcpy gives you. Eventually the video will be H.264 from CoreMediaIO; here we
 * quickly grab MJPEG from WDA (:9100).
 *
 * Requires (as in the README): WDA running on the phone + forwards:
 *   iproxy 8300:8300 8100:8100 9100:9100 -u <UDID>
 *
 * Start:
 *   node packages/ios-agent/host/demo-server.mjs
 *   → open http://localhost:8090
 */

import http from 'node:http';
import { ThinInputClient } from './thin-input-client.mjs';

const PORT = 8090;
const MJPEG = { host: '127.0.0.1', port: 9100, path: '/' };

const inp = new ThinInputClient({ host: '127.0.0.1', port: 8300 });
await inp.connect();
let SCREEN = { width: 393, height: 852 };
try {
  SCREEN = await inp.info();
  console.log(`[demo] screen size: ${SCREEN.width}×${SCREEN.height} pt`);
} catch {
  console.log('[demo] info() did not respond — assuming 393×852');
}

const HTML = `<!doctype html>
<html lang="pl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>iPhone — podgląd na żywo</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; background:#0b0e14; color:#e5e9f0; font:14px -apple-system,system-ui,sans-serif;
         display:flex; flex-direction:column; align-items:center; gap:14px; padding:20px; }
  h1 { font-size:15px; font-weight:600; margin:0; color:#aab2c5; }
  .telefon { position:relative; border:10px solid #1c2233; border-radius:36px; overflow:hidden;
             box-shadow:0 20px 60px rgba(0,0,0,.5); background:#000; }
  #ekran { display:block; width:${SCREEN.width}px; height:${SCREEN.height}px; touch-action:none; cursor:crosshair; }
  .pasek { display:flex; gap:10px; align-items:center; }
  button { background:#232b40; color:#e5e9f0; border:1px solid #33405c; border-radius:8px;
           padding:7px 14px; font-size:13px; cursor:pointer; }
  button:hover { background:#2c364f; }
  .info { color:#7c88a1; font-size:12px; }
  .flash { position:absolute; width:36px; height:36px; margin:-18px 0 0 -18px; border-radius:50%;
           border:2px solid #4ade80; background:rgba(74,222,128,.25); pointer-events:none;
           animation:puff .4s ease-out forwards; }
  @keyframes puff { from{transform:scale(.4);opacity:1} to{transform:scale(1.3);opacity:0} }
</style></head>
<body>
  <h1>iPhone 15 — obraz: MJPEG (WDA) · wejście: nasz chudy kanał 8300</h1>
  <div class="telefon">
    <img id="ekran" src="/stream" alt="ekran iPhone">
  </div>
  <div class="pasek">
    <button onclick="home()">● Home</button>
    <span class="info">klik = tap · przeciągnij = swipe · ekran ${SCREEN.width}×${SCREEN.height} pkt</span>
  </div>
<script>
  const W=${SCREEN.width}, H=${SCREEN.height};
  const img=document.getElementById('ekran');
  const telefon=document.querySelector('.telefon');

  // convert cursor position to the phone screen's POINTS
  function pkt(e){
    const r=img.getBoundingClientRect();
    return { x: (e.clientX-r.left)/r.width*W, y:(e.clientY-r.top)/r.height*H,
             cx:e.clientX-telefon.getBoundingClientRect().left,
             cy:e.clientY-telefon.getBoundingClientRect().top };
  }
  function flash(cx,cy){ const d=document.createElement('div'); d.className='flash';
    d.style.left=cx+'px'; d.style.top=cy+'px'; telefon.appendChild(d);
    setTimeout(()=>d.remove(),400); }
  function post(path,body){ fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)}).catch(()=>{}); }

  let start=null;
  img.addEventListener('pointerdown', e=>{ start=pkt(e); img.setPointerCapture(e.pointerId); });
  img.addEventListener('pointerup', e=>{
    if(!start) return; const p=pkt(e);
    const dist=Math.hypot(p.x-start.x, p.y-start.y);
    if(dist<8){ post('/tap',{x:start.x,y:start.y}); flash(start.cx,start.cy); }
    else { post('/swipe',{x1:start.x,y1:start.y,x2:p.x,y2:p.y,ms:Math.min(400,Math.max(120,dist))});
           flash(p.cx,p.cy); }
    start=null;
  });
  function home(){ post('/home',{}); }
  window.home=home;
</script>
</body></html>`;

function readBody(req) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/' ) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(HTML);
  }
  if (req.url === '/stream') {
    // Proxy the MJPEG stream from WDA — a single source for the browser.
    const up = http.get(MJPEG, (r) => {
      res.writeHead(200, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end('brak MJPEG (WDA/iproxy 9100?)'); });
    req.on('close', () => up.destroy());
    return;
  }
  if (req.method === 'POST') {
    const b = await readBody(req);
    if (req.url === '/tap') inp.tap(b.x, b.y);
    else if (req.url === '/swipe') inp.swipe(b.x1, b.y1, b.x2, b.y2, b.ms ?? 200);
    else if (req.url === '/home') inp.button(0);
    res.writeHead(200); return res.end('ok');
  }
  res.writeHead(404); res.end();
});

server.listen(PORT, () => {
  console.log(`[demo] open http://localhost:${PORT}`);
});
