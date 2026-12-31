// Conecta tu canal UNA vez. Abre la pantalla oficial de Google, guarda el
// permiso en este PC y, si puede, lo deja como secreto en tu repositorio.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, ARCHIVO_CREDENCIALES, guardarJson } from './config.js';

const VUELTA = 'http://localhost:8080/api/youtube/callback'; // la misma que ya registraste para ClipIA
const PERMISOS = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';

function deClipIA() {
  const f = path.join(ROOT, '..', 'server', '.env');
  if (!fs.existsSync(f)) return {};
  const t = fs.readFileSync(f, 'utf8');
  const leer = k => t.match(new RegExp(`^\\s*${k}\\s*=\\s*["']?([^"'\\r\\n#]+)`, 'm'))?.[1].trim();
  return { id: leer('YOUTUBE_CLIENT_ID'), secreto: leer('YOUTUBE_CLIENT_SECRET') };
}

async function main() {
  let { id, secreto } = deClipIA();
  if (id && secreto) console.log('Uso la app de Google que ya tenías configurada en ClipIA.');
  else {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('No encontré tu app de Google. En LEEME.md (paso 2) está cómo crearla.\n');
    id = (await rl.question('Client ID: ')).trim();
    secreto = (await rl.question('Client secret: ')).trim();
    rl.close();
    if (!id || !secreto) throw new Error('Faltan los dos datos.');
  }
  const marca = crypto.randomBytes(24).toString('hex');
  const codigo = await new Promise((si, no) => {
    const s = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://localhost:8080');
      if (u.pathname !== '/api/youtube/callback') { res.writeHead(404).end(); return; }
      if (u.searchParams.get('state') !== marca) { res.writeHead(400).end('Solicitud no válida'); return; }
      const c = u.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
        .end(`<meta charset="utf-8"><body style="font:20px system-ui;padding:3rem">${c ? 'Listo. Ya puedes cerrar esta pestaña y volver a la ventana negra.' : 'No se dio el permiso.'}`);
      s.close(); s.closeAllConnections?.();
      c ? si(c) : no(new Error('Google no dio el permiso.'));
    });
    s.on('error', e => no(e.code === 'EADDRINUSE' ? new Error('El puerto 8080 está ocupado. Si tienes ClipIA abierta, conecta tu YouTube desde ahí, en Cuenta, y usa el botón de la sección Automático.') : e));
    s.listen(8080, 'localhost', () => {
      const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: id, redirect_uri: VUELTA, response_type: 'code', access_type: 'offline', prompt: 'consent', scope: PERMISOS, state: marca })}`;
      console.log(`\nAcepta el permiso en el navegador. Si no se abre solo, copia este enlace:\n\n${url}\n`);
      if (process.platform === 'win32') spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
    });
    setTimeout(() => no(new Error('Pasaron 10 minutos sin respuesta.')), 600000).unref();
  });
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: codigo, client_id: id, client_secret: secreto, redirect_uri: VUELTA, grant_type: 'authorization_code' })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.refresh_token) throw new Error(d.error_description || 'Google no entregó un permiso permanente.');
  const cr = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${d.access_token}` } });
  const canal = (await cr.json().catch(() => ({}))).items?.[0]?.snippet?.title;
  if (!canal) throw new Error('Esa cuenta de Google no tiene canal de YouTube, o la API de YouTube no está habilitada en tu proyecto.');
  const cred = { client_id: id, client_secret: secreto, refresh_token: d.refresh_token };
  guardarJson(ARCHIVO_CREDENCIALES, cred);
  console.log(`\n[OK] Conectado al canal: ${canal}`);
  const g = spawnSync('gh', ['secret', 'set', 'YOUTUBE_CREDENCIALES'], { cwd: ROOT, input: JSON.stringify(cred), encoding: 'utf8' });
  console.log(g.status === 0 ? '[OK] Guardado también como secreto en tu GitHub.'
    : '[i] Guardado. EMPEZAR lo pasa a GitHub al final del montaje.');
}
main().then(() => process.exit(0), e => { console.error(`\n[X] ${e.message}`); process.exit(1); });
