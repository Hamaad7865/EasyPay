// A pretend receipt printer, to try the till on a PC that has none (../README.md).
// Till prints to 127.0.0.1:9100; slips show at http://localhost:9180
const net = require('net'), http = require('http'), fs = require('fs'), path = require('path'), { execFile } = require('child_process');
const PORT = +process.env.PRINT_PORT || 9100, WEB = +process.env.WEB_PORT || 9180, FILE = path.join(require('os').tmpdir(), 'easypay-test-printer.json');
const SCAN = path.join(__dirname, 'scan.ps1');
let slips = []; try { slips = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
const cp1252 = new TextDecoder('windows-1252');
function read(b) {
  const lines = []; let i = 0, s = [], st = { a: 0, b: 0, z: 0 };
  const end = () => { lines.push({ t: cp1252.decode(Uint8Array.from(s)), ...st }); s = []; };
  while (i < b.length) {
    const c = b[i], d = b[i + 1];
    if (c === 0x0a) { end(); i++; }
    else if (c === 0x1b) {
      if (d === 0x40) { st = { a: 0, b: 0, z: 0 }; i += 2; }
      else if (d === 0x61) { st = { ...st, a: b[i + 2] }; i += 3; }
      else if (d === 0x45) { st = { ...st, b: b[i + 2] & 1 }; i += 3; }
      else if (d === 0x70) { lines.push({ drawer: 1 }); i += 5; }
      else i += 3;
    } else if (c === 0x1d) {
      if (d === 0x21) { st = { ...st, z: b[i + 2] }; i += 3; }
      else if (d === 0x4c || d === 0x57) i += 4;
      else if (d === 0x56) { lines.push({ cut: 1 }); i += b[i + 2] >= 0x41 ? 4 : 3; }
      else if (d === 0x6b) { const n = b[i + 3]; lines.push({ bars: b.subarray(i + 4, i + 4 + n).toString('latin1').replace(/^\{B/, '').replace(/\{\{/g, '{') }); i += 4 + n; }
      else if (d === 0x76) { const w = b[i + 4] + b[i + 5] * 256, h = b[i + 6] + b[i + 7] * 256; lines.push({ img: b.subarray(i + 8, i + 8 + w * h).toString('base64'), w, h, a: st.a }); i += 8 + w * h; }
      else i += 3;
    } else if (c < 0x20) i++;
    else { s.push(c); i++; }
  }
  if (s.length) end();
  return lines;
}
net.createServer((sock) => {
  const got = []; sock.on('data', (x) => got.push(x)); sock.on('error', () => {});
  sock.on('close', () => {
    const b = Buffer.concat(got); if (!b.length) return;
    const lines = read(b); if (!lines.some((l) => l.t || l.bars || l.img)) return;
    slips.unshift({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 6), at: new Date().toLocaleString('en-GB'), lines }); slips = slips.slice(0, 100);
    fs.writeFileSync(FILE, JSON.stringify(slips)); console.log('printed', slips[0].at);
  });
}).listen(PORT, '127.0.0.1', () => console.log('printer on 127.0.0.1:' + PORT));
const W = '212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131211412211214211232';
const page = `<!doctype html><meta charset=utf-8><title>Test printer</title><style>
body{margin:0;background:#e9e5da;font:15px system-ui;color:#1c241f}header{position:sticky;top:0;background:#14331f;color:#fff;padding:14px 24px;z-index:1}
header b{font-size:18px}header span{opacity:.8;margin-left:10px}#all{display:flex;flex-wrap:wrap;gap:28px;padding:28px;align-items:flex-start}
.slip{width:420px}.bar{display:flex;justify-content:space-between;align-items:center;min-height:36px;margin-bottom:8px;color:#556}
button{background:#2f7d3b;color:#fff;border:0;border-radius:8px;padding:9px 16px;font:600 14px system-ui;cursor:pointer}
.paper{background:#fff;padding:20px 18px;box-shadow:0 3px 14px #0003;font:13px/18px Consolas,'DejaVu Sans Mono',monospace;color:#000;overflow:hidden}
.l{white-space:pre;min-height:18px}.cut{border-top:2px dashed #bbb;margin:14px -18px}.c{text-align:center}.r{text-align:right}svg,canvas{display:block;margin:6px auto;max-width:100%}.none{padding:60px;font-size:18px;color:#667}</style>
<header><b>Test printer</b><span id=say>What the test till prints shows here, newest first.</span></header><div id=all></div><script>
const W='${W}',STOP='2331112';let last='';
function el(t,c,x){const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function bars(code){const v=[104,...[...code].map(c=>c.charCodeAt(0)-32)];v.push(v.reduce((s,x,i)=>s+x*(i||1),0)%103);
 const p=v.map(x=>W.substr(x*6,6)).join('')+STOP,N='http://www.w3.org/2000/svg';let x=10,g=document.createElementNS(N,'svg');
 [...p].forEach((n,i)=>{if(i%2==0){const r=document.createElementNS(N,'rect');r.setAttribute('x',x);r.setAttribute('width',n);r.setAttribute('height',34);g.append(r)}x+=+n});
 g.setAttribute('viewBox','0 0 '+(x+10)+' 34');g.setAttribute('width',(x+10)*2);g.setAttribute('height',68);g.setAttribute('shape-rendering','crispEdges');return g}
function pic(l){const c=el('canvas');c.width=l.w*8;c.height=l.h;c.style.width=l.w*8*.66+'px';const b=atob(l.img),g=c.getContext('2d');for(let y=0;y<l.h;y++)for(let x=0;x<l.w*8;x++)if(b.charCodeAt(y*l.w+(x>>3))>>(7-(x&7))&1)g.fillRect(x,y,1,1);return c}
async function scan(code){say.textContent='Scanning '+code+' at the test till…';const r=await fetch('/scan',{method:'POST',headers:{'x-test-printer':'1'},body:code});say.textContent=await r.text()}
async function load(){const j=await(await fetch('/slips')).text();if(j===last)return;last=j;const a=JSON.parse(j);all.replaceChildren();if(!a.length)all.append(el('div','none','Nothing printed yet.'));
 for(const s of a){const d=el('div','slip'),h=el('div','bar'),p=el('div','paper');h.append(el('span','',s.at));const b=s.lines.find(l=>l.bars);if(b){const k=el('button','','Scan at the till');k.addEventListener('click',()=>scan(b.bars));h.append(k)}
 for(const l of s.lines){if(l.cut)p.append(el('div','cut'));else if(l.bars)p.append(bars(l.bars));else if(l.img)p.append(pic(l));else if(!l.drawer){const e=el('div','l'+(l.a==1?' c':l.a==2?' r':''),l.t);if(l.b)e.style.fontWeight=700;if(l.z){e.style.fontSize=l.z&16?'26px':'17px';e.style.lineHeight='32px'}p.append(e)}}
 d.append(h,p);all.append(d)}}
load();setInterval(load,1000)</script>`;
http.createServer((q, r) => {
  const host = q.headers.host || ''; if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) { r.writeHead(403); return r.end(); }
  if (q.url === '/slips') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(slips)); }
  if (q.url === '/scan' && q.method === 'POST' && q.headers['x-test-printer'] === '1') {
    let code = ''; q.on('data', (x) => { if (code.length < 100) code += x; });
    return q.on('end', () => {
      if (!/^[A-Za-z0-9-]{4,40}$/.test(code)) { r.writeHead(400); return r.end('That barcode cannot be scanned here.'); }
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCAN, code], { windowsHide: true, timeout: 15000 }, (e, out, err) => {
        r.writeHead(e ? 500 : 200, { 'content-type': 'text/plain; charset=utf-8' }); r.end(e ? 'Could not scan: ' + String(err || e.message).trim().split('\n')[0] : 'Scanned ' + code + '. Look at the test till.');
      });
    });
  }
  r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(page);
}).listen(WEB, '127.0.0.1', () => console.log('slips at http://localhost:' + WEB));
