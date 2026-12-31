// Lo UNICO que hace tu PC: bajar los videos que pide GitHub y mandarselos.
// No escucha, no corta y no sube nada a YouTube.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT, TMP_DIR, ARCHIVO_ESTADO, ARCHIVO_CREDENCIALES, CONFIG, leerJson, guardarJson } from './config.js';
import { fichaDelVideo, descargar, BloqueoYouTube } from './fuentes.js';
import { rechazo } from './eleccion.js';
import { ocultos } from './ocultar.js';
import { cifrar, ENTREGA, nombres } from './traspaso.js';

const encender = process.argv.includes('--encender'), apagar = process.argv.includes('--apagar');
const correr = (c, a, o = {}) => spawnSync(c, a, { cwd: ROOT, encoding: 'utf8', windowsHide: true, ...o });
const exigir = (r, que) => { if (r.status !== 0) throw new Error(`${que}: ${String(r.stderr || r.error?.message || '').trim().slice(-250)}`); return r.stdout; };
const decir = t => console.log(`${new Date().toLocaleTimeString('es-CO')}  ${t}`);
const sincronizar = () => correr(process.execPath, [path.join(ROOT, 'src', 'pc.js'), '--solo-sincronizar']);
const lanzar = () => correr('gh', ['workflow', 'run', 'automatico.yml']).status === 0;
const estado = () => leerJson(ARCHIVO_ESTADO, {});
const pendientes = () => (estado().pedidos || []).filter(p => !estado().videos?.[p.id] && !ocultos().has(p.id));

function cambiarModo(modo) {
  const f = path.join(ROOT, 'config.json');
  guardarJson(f, { ...leerJson(f, {}), descargas: modo });
}
function llave() {
  const c = leerJson(ARCHIVO_CREDENCIALES, null);
  if (!c?.refresh_token) throw new Error('Falta el permiso de YouTube. En ClipIA, sección Automático, pulsa antes "Actualizar la app en GitHub".');
  if (!c.llave) { c.llave = crypto.randomBytes(32).toString('hex'); guardarJson(ARCHIVO_CREDENCIALES, c); }
  return c;
}
const enNube = () => new Set(JSON.parse(exigir(correr('gh', ['release', 'view', ENTREGA, '--json', 'assets']), 'GitHub no mostró el traspaso')).assets.map(a => a.name));

async function mandar(p, c) {
  const n = nombres(p.id), t = `d_${p.id}`, tmp = x => path.join(TMP_DIR, `${t}-${x}`);
  const subir = async (origen, nombre) => {
    const f = path.join(TMP_DIR, nombre);
    await cifrar(origen, f, c.llave);
    try { exigir(correr('gh', ['release', 'upload', ENTREGA, f, '--clobber']), 'No se pudo mandar a GitHub'); } finally { fs.rmSync(f, { force: true }); }
  };
  try {
    let ficha;
    try {
      ficha = await fichaDelVideo(p.id, p.drive);
      if (!rechazo(p, ficha, CONFIG.duracionVideo)) {
        const v = await descargar(p.id, t, p.drive), mb = fs.statSync(v).size / 1048576;
        if (mb > 1950) throw new Error('el video pesa más de lo que GitHub recibe');
        decir(`  Descargado (${Math.round(mb)} MB). Mandándolo a GitHub…`);
        await subir(v, n.video);
      }
    } catch (e) {
      if (e instanceof BloqueoYouTube || /GitHub/.test(e.message)) throw e;
      ficha = { ...(ficha || {}), error: String(e.message).slice(-200) }; // GitHub lo descarta y pide otro
    }
    fs.writeFileSync(tmp('ficha.json'), JSON.stringify(ficha));
    await subir(tmp('ficha.json'), n.ficha); // la ficha va de ultima: es la señal de "completo"
    decir(ficha.error ? `  No se pudo: ${ficha.error}` : '  Entregado.');
  } finally {
    for (const f of fs.readdirSync(TMP_DIR)) if (f.startsWith(t)) fs.rmSync(path.join(TMP_DIR, f), { force: true, recursive: true });
  }
}

async function vuelta() {
  if (CONFIG.descargas !== 'pc' && !encender) { decir('Las descargas en este PC están apagadas.'); return; }
  const c = llave();
  if (encender) {
    if (correr('gh', ['release', 'view', ENTREGA]).status !== 0) {
      exigir(correr('gh', ['release', 'create', ENTREGA, '--prerelease', '--title', 'Traspaso interno', '--notes', 'Archivos cifrados de uso interno. Se borran solos.']), 'No se pudo preparar el traspaso');
    }
    exigir(correr('gh', ['secret', 'set', 'YOUTUBE_CREDENCIALES'], { input: JSON.stringify(c) }), 'No se pudo guardar la llave en GitHub');
    cambiarModo('pc');
    decir('Avisando a GitHub…');
    const s = sincronizar();
    if (s.status !== 0 || /No se pudo/.test(s.stdout)) throw new Error(`No se pudo sincronizar con GitHub. ${s.stdout.trim().slice(-200)}`);
    if (!lanzar()) throw new Error('GitHub no arrancó la vuelta. Prueba otra vez en un minuto.');
    decir('GitHub está eligiendo los videos. Tarda unos 3 a 8 minutos…');
    for (let i = 0; i < 30 && !pendientes().length; i++) { await new Promise(r => setTimeout(r, Number(process.env.ESPERA_MS || 25000))); sincronizar(); }
    if (!pendientes().length) decir('GitHub todavía no pidió videos. No pasa nada: se revisa solo cada 3 horas.');
  } else sincronizar();

  const lista = pendientes(), hay = enNube();
  // Lo que ya se uso se borra de GitHub.
  const sirven = new Set(lista.flatMap(p => Object.values(nombres(p.id))));
  for (const a of hay) if (!sirven.has(a)) correr('gh', ['release', 'delete-asset', ENTREGA, a, '--yes']);
  let entregados = 0;
  for (const p of lista.filter(x => !hay.has(nombres(x.id).ficha))) {
    decir(`Descargando: ${p.titulo}`);
    try { await mandar(p, c); entregados++; } catch (e) {
      decir(`  ${e.message}`);
      if (e instanceof BloqueoYouTube) { decir('  YouTube frenó las descargas por ahora. Se reintenta en la próxima vuelta.'); break; }
    }
  }
  if (entregados) { lanzar(); decir(`${entregados} video(s) entregado(s). GitHub ya está haciendo los clips.`); }
  else if (!lista.length) decir('GitHub no necesita videos ahora.');
}

const candado = path.join(TMP_DIR, 'descargando.txt');
const vivo = p => { try { process.kill(p, 0); return true; } catch { return false; } };
if (apagar) { cambiarModo('nube'); sincronizar(); console.log('Descargas apagadas en este PC.'); process.exit(0); }
if (fs.existsSync(candado) && vivo(Number(fs.readFileSync(candado, 'utf8')))) { console.log('Ya hay una descarga en marcha. Se deja terminar.'); process.exit(0); }
fs.writeFileSync(candado, String(process.pid));
try { await vuelta(); } catch (e) { console.error(`\n[X] ${e.message}`); process.exitCode = 1; } finally { fs.rmSync(candado, { force: true }); }
