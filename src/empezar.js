// Montaje completo, una sola vez. Despues de esto el PC no hace nada mas.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { ROOT, ARCHIVO_CANALES, ARCHIVO_ESTADO, ARCHIVO_CREDENCIALES, leerJson, guardarJson } from './config.js';
import { preguntarCanales } from './canal.js';
import { escribirPanel } from './panel.js';

const correr = (c, a, o = {}) => spawnSync(c, a, { cwd: ROOT, encoding: 'utf8', ...o });
const ver = (c, a) => correr(c, a, { stdio: 'inherit' });
const exigir = (r, que) => { if (r.status !== 0) throw new Error(`${que}: ${String(r.stderr || '').trim().slice(-300)}`); return r.stdout; };
const preguntar = async f => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); try { return await f(rl); } finally { rl.close(); } };
const paso = t => console.log(`\n=== ${t} ===`);

async function main() {
  if (!fs.existsSync(path.join(ROOT, '.github', 'workflows', 'automatico.yml'))) {
    throw new Error('Falta la carpeta .github. Descomprime automatizacion-github.zip dentro de esta carpeta y abre EMPEZAR otra vez.');
  }
  paso('1 de 4: tu cuenta de GitHub');
  if (correr('gh', ['auth', 'status']).status !== 0) ver('gh', ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--scopes', 'workflow']);
  const st = correr('gh', ['auth', 'status']);
  if (st.status !== 0) throw new Error('No se inició sesión en GitHub.');
  if (/scopes/i.test(st.stdout + st.stderr) && !/workflow/.test(st.stdout + st.stderr)) ver('gh', ['auth', 'refresh', '-h', 'github.com', '-s', 'workflow']);
  exigir(correr('gh', ['auth', 'setup-git']), 'No se pudo preparar Git');
  if (!fs.existsSync(path.join(ROOT, '.git'))) exigir(correr('git', ['init', '-q', '-b', 'main']), 'Git no arrancó');
  if (!correr('git', ['config', 'user.email']).stdout.trim()) {
    correr('git', ['config', 'user.name', 'ClipIA Auto']); correr('git', ['config', 'user.email', 'clipia@users.noreply.github.com']);
  }
  const guardar = () => { exigir(correr('git', ['add', '-A']), 'No se pudo guardar'); if (correr('git', ['diff', '--cached', '--quiet']).status) exigir(correr('git', ['commit', '-qm', 'ClipIA Auto']), 'No se pudo guardar'); };
  const yaExiste = correr('git', ['remote', 'get-url', 'origin']).status === 0;
  if (yaExiste) { guardar(); exigir(correr('git', ['pull', '-q', '--rebase', '-X', 'theirs', 'origin', 'main']), 'No se pudo traer lo último de GitHub'); }

  const desdeApp = process.env.CLIPIA_DESDE_APP === '1'; // canales y YouTube ya vienen listos de ClipIA
  if (!desdeApp) {
    paso('2 de 4: tus canales');
    const r = await preguntar(preguntarCanales);
    if (r) console.log(`\n${r.mensajes.join('\n')}`);
  }

  let conectar = !fs.existsSync(ARCHIVO_CREDENCIALES);
  if (conectar || !desdeApp) paso('3 de 4: permiso para subir a tu YouTube');
  if (!conectar && !desdeApp) conectar = /^s/i.test(await preguntar(rl => rl.question('Ya hay un canal conectado. ¿Conectar de nuevo? (s/n): ')));
  if (conectar && ver(process.execPath, [path.join(ROOT, 'src', 'conectar.js')]).status !== 0) {
    console.log('[i] Sin este permiso los clips se crean pero no se suben. Puedes seguir y abrir EMPEZAR otra vez después.');
  }

  paso('4 de 4: montarlo en GitHub');
  if (!yaExiste) {
    const op = await preguntar(rl => rl.question('¿Cómo quieres el repositorio?\n  1 = público: minutos gratis sin límite y página web con tu calendario.\n      Cualquiera puede ver tu lista de canales y el calendario, pero nunca tus claves.\n  2 = privado: solo lo ves tú, con un tope de minutos gratis al mes y sin página web.\nNúmero: '));
    if (!['1', '2'].includes(op.trim())) throw new Error('Hay que elegir 1 o 2. Abre EMPEZAR otra vez.');
    guardar();
    exigir(correr('gh', ['repo', 'create', 'clipia-auto', op.trim() === '1' ? '--public' : '--private', '--source', '.', '--remote', 'origin']), 'No se pudo crear el repositorio');
  }
  const info = JSON.parse(exigir(correr('gh', ['repo', 'view', '--json', 'nameWithOwner,isPrivate,url']), 'No se encontró el repositorio'));
  const estado = { canales: {}, cola: [], videos: {}, clips: [], ...leerJson(ARCHIVO_ESTADO, {}), repo: info.nameWithOwner };
  const canales = leerJson(ARCHIVO_CANALES, []);
  if (canales.length) estado.avisos = (estado.avisos || []).filter(a => !a.startsWith('Aún no hay canales'));
  guardarJson(ARCHIVO_ESTADO, estado); escribirPanel(estado, canales); guardar();
  // Primero el secreto: asi la primera vuelta ya lo encuentra.
  if (fs.existsSync(ARCHIVO_CREDENCIALES)) exigir(correr('gh', ['secret', 'set', 'YOUTUBE_CREDENCIALES'], { input: fs.readFileSync(ARCHIVO_CREDENCIALES, 'utf8') }), 'No se pudo guardar el permiso de YouTube en GitHub');
  exigir(correr('git', ['push', '-q', '-u', 'origin', 'main']), 'No se pudo subir');
  let pagina = info.url;
  if (!info.isPrivate) {
    const [d, n] = info.nameWithOwner.split('/');
    correr('gh', ['api', `repos/${info.nameWithOwner}/pages`, '-X', 'POST', '-f', 'source[branch]=main', '-f', 'source[path]=/docs']);
    if (correr('gh', ['api', `repos/${info.nameWithOwner}/pages`]).status === 0) pagina = `https://${d.toLowerCase()}.github.io/${n}/`;
  }
  let arranco = false;
  for (let i = 0; i < 6 && canales.length && !arranco; i++) {
    arranco = correr('gh', ['workflow', 'run', 'automatico.yml']).status === 0;
    if (!arranco) await new Promise(s => setTimeout(s, 5000)); // GitHub tarda en ver un repositorio nuevo
  }
  console.log(`\n[OK] Montado. ${arranco ? 'GitHub ya está haciendo la primera vuelta.' : canales.length ? 'GitHub empieza solo en las próximas 4 horas.' : 'Agrega canales y empieza solo.'}`);
  console.log(`     Tu calendario: ${pagina}\n     (la página web tarda unos minutos en aparecer la primera vez)`);
  console.log('     Ya puedes apagar el PC: todo corre en GitHub.');
  if (process.platform === 'win32') correr('rundll32', ['url.dll,FileProtocolHandler', `${info.url}/actions`]);
}
main().catch(e => { console.error(`\n[X] ${e.message}`); process.exitCode = 1; });
