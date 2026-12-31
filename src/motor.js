// ClipIA Auto: una vuelta completa y termina. No es un servidor.
//   revisar canales -> elegir videos -> cortar clips -> titular -> programar
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, TMP_DIR, OUTPUT_DIR, ARCHIVO_CANALES, ARCHIVO_ESTADO, leerJson, guardarJson } from './config.js';
import { probe, extractAudio, transcribe, segmentsFromSilence, renderClip, cleanupTmp } from './pipeline.js';
import { videosDelCanal, fichaDelVideo, descargar, esDrive, normalizarCanal, BloqueoYouTube } from './fuentes.js';
import { momentos } from './duracion.js';
import { ocultos } from './ocultar.js';
import { recibir, nombres } from './traspaso.js';
import { sirve, videosNuevos, videosVirales, porTurnos, rechazo } from './eleccion.js';
import { huecosLibres } from './calendario.js';
import { prepararIA, crearTitulo, etiquetasDe, descripcionDe } from './titulos.js';
import { credenciales, abrirSesion, subirProgramado, comoEstan, miCanal, SinPermiso, LimiteDiario } from './youtube.js';
import { spawnSync } from 'node:child_process';
import { escribirPanel } from './panel.js';
import { ROOT } from './config.js';

const EN_GITHUB = !!process.env.GITHUB_ACTIONS;
const DIA = 86400000;
const decir = t => console.log(`${new Date().toISOString().slice(11, 19)}  ${t}`);

const canales = leerJson(ARCHIVO_CANALES, []);
const estado = { canales: {}, cola: [], videos: {}, clips: [], ...leerJson(ARCHIVO_ESTADO, {}) };
// Lo que el dueño quito de la pantalla no se usa ni se vuelve a elegir
const quitados = ocultos();
for (const k of ['cola', 'pedidos']) if (estado[k]) estado[k] = estado[k].filter(v => !quitados.has(v.id));
// Los fallos por la herramienta de audio no fueron culpa del video: otra oportunidad.
if (estado.arreglo !== 1) {
  for (const p of [...(estado.pedidos || []), ...estado.cola]) p.intentos = 0;
  for (const [id, v] of Object.entries(estado.videos)) if (/metadata_errors/.test(v.motivo || '')) delete estado.videos[id];
  estado.arreglo = 1;
}
const avisos = [];
const avisar = t => { if (!avisos.includes(t)) { avisos.push(t); decir(`AVISO: ${t}`); } };
const guardar = () => { estado.avisos = avisos; guardarJson(ARCHIVO_ESTADO, estado); };

if (process.env.GITHUB_REPOSITORY) estado.repo = process.env.GITHUB_REPOSITORY;

const ocupados = () => estado.clips.filter(c => ['programado', 'sin_subir'].includes(c.estado) && new Date(c.publicar) > new Date()).map(c => c.publicar);
const huecos = () => huecosLibres({ horarios: CONFIG.horarios, zona: CONFIG.zona, dias: CONFIG.diasPorDelante, ocupados: ocupados() });

// GitHub corta a las 3 horas: no se empieza nada nuevo si falta poco.
const INICIO = Date.now();
const sinTiempo = () => EN_GITHUB && Date.now() - INICIO > 140 * 60000;

// Guarda en el repositorio despues de cada video: la pantalla avanza sola y, si
// la vuelta se corta, no se pierde ni se repite lo que ya se subio.
function publicarAvance() {
  guardar();
  if (!EN_GITHUB || process.env.CLIPIA_SIN_GIT) return;
  escribirPanel(estado, canales);
  const git = (...a) => spawnSync('git', ['-c', 'user.name=ClipIA Auto', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', ...a], { cwd: ROOT, encoding: 'utf8' });
  git('add', 'datos', 'docs', 'CALENDARIO.md');
  if (git('diff', '--cached', '--quiet').status === 0) return;
  git('commit', '-qm', 'Calendario al día');
  if (git('pull', '-q', '--rebase', '-X', 'theirs').status !== 0) { git('rebase', '--abort'); return; }
  git('push', '-q');
}

// ---------------------------------------------------------------------------
async function sesionDeYouTube() {
  try {
    const c = credenciales();
    if (!c) {
      avisar('Falta conectar tu canal: los clips se crean con título y fecha, pero no se suben. Abre EMPEZAR.bat y acepta el permiso de Google.');
      return null;
    }
    return await abrirSesion(c);
  } catch (e) {
    avisar(e.message);
    // Con un permiso roto no se sigue: se gastarian horas en clips que no van a salir.
    return e instanceof SinPermiso ? 'roto' : null;
  }
}

async function revisarPublicados(token) {
  const porVer = estado.clips.filter(c => c.youtubeId && ['programado', 'retenido'].includes(c.estado) &&
    Date.now() - new Date(c.publicar) > 20 * 60000 && Date.now() - new Date(c.publicar) < 14 * DIA);
  if (!porVer.length) return;
  try {
    const v = await comoEstan(token, porVer.map(c => c.youtubeId));
    for (const c of porVer) {
      const s = v[c.youtubeId];
      c.estado = !s ? 'borrado' : s === 'public' ? 'publicado' : 'retenido';
    }
  } catch (e) { avisar(`No se pudo confirmar qué clips ya salieron: ${e.message}`); }
}

// Google deja en privado para siempre lo que suben apps sin auditar. Si pasa,
// seguir subiendo solo llena el canal de videos bloqueados.
function googleRetiene() {
  const r = estado.clips.filter(c => Date.now() - new Date(c.publicar) < 14 * DIA);
  return r.filter(c => c.estado === 'retenido').length >= 2 && !r.some(c => c.estado === 'publicado');
}

// ---------------------------------------------------------------------------
async function buscarVideos() {
  const nuevos = [], virales = []; let bloqueo = false;
  const limites = CONFIG.duracionVideo;
  for (const canal of canales.filter(c => c.activo !== false)) {
    const nombre = canal.nombre || canal.url;
    if (!['propio', 'autorizado', 'cc'].includes(canal.permiso)) {
      avisar(`${nombre}: en pausa hasta que indiques el permiso (propio, autorizado o cc) en canales.json.`);
      continue;
    }
    try {
      const url = normalizarCanal(canal.url);
      const { nombre: real, videos } = await videosDelCanal(url);
      const antes = estado.canales[url];
      const listos = videos.filter(v => sirve(v, limites));
      const modo = canal.modo || 'ambos';
      const libre = v => !quitados.has(v.id) && !estado.videos[v.id] && !estado.cola.some(q => q.id === v.id) && !estado.pedidos?.some(q => q.id === v.id);
      const conDatos = v => ({ id: v.id, titulo: v.titulo, canal: real, canalUrl: url, permiso: canal.permiso, drive: esDrive(url), veces: v.veces, intentos: 0 });
      // En Drive no hay vistas ni orden por fecha: cuenta todo lo que no se haya trabajado.
      const n = esDrive(url) ? listos.filter(libre) : modo === 'virales' ? [] : videosNuevos(listos, antes?.conocidos).filter(libre);
      nuevos.push(...n.map(v => ({ ...conDatos(v), motivo: 'nuevo' })));
      virales.push(modo === 'nuevos' ? [] : videosVirales(listos, CONFIG.viralDesde)
        .filter(v => libre(v) && !n.some(x => x.id === v.id)).slice(0, 10).map(v => ({ ...conDatos(v), motivo: 'viral' })));
      estado.canales[url] = { nombre: real, conocidos: listos.map(v => v.id), revisado: new Date().toISOString() };
      decir(`${real}: ${videos.length} videos revisados, ${n.length} nuevo(s).`);
    } catch (e) {
      if (e instanceof BloqueoYouTube) { bloqueo = true; continue; }
      avisar(`${nombre}: no se pudo revisar (${String(e.message).slice(-160)})`);
    }
  }
  // Los nuevos quedan apuntados aunque hoy no alcance el tiempo; los virales se
  // recalculan en cada vuelta, porque las vistas cambian.
  estado.cola.push(...nuevos);
  return { virales: porTurnos(virales), bloqueo };
}

// ---------------------------------------------------------------------------
// Lo que la pantalla muestra de cada video elegido
const datosDe = v => ({ titulo: v.titulo, canal: v.canal, tipo: v.motivo, veces: v.veces, drive: v.drive || undefined });

let iaLista = null;
async function trabajarVideo(v, sesion, delPc = null) {
  const trabajo = `v_${v.id}`;
  const cerrar = (como, motivo) => { estado.videos[v.id] = { como, motivo, ...datosDe(v), fecha: new Date().toISOString() }; };
  try {
    decir(`Video (${v.motivo}): ${v.titulo}`);
    const ficha = delPc ? delPc.ficha : await fichaDelVideo(v.id, v.drive);
    if (v.drive) ficha.canal = v.canal;
    if (['is_live', 'is_upcoming', 'post_live'].includes(ficha.estado)) return 'despues';
    const no = rechazo(v, ficha, CONFIG.duracionVideo);
    if (no) { cerrar('descartado', no); decir(`  Se salta: ${no}.`); return 'ok'; }

    await (iaLista ||= prepararIA());
    const src = delPc ? await delPc.video(trabajo) : await descargar(v.id, trabajo, v.drive);
    const meta = await probe(src);
    if (meta.duration > CONFIG.duracionVideo.maxMinutos * 60) { cerrar('descartado', 'duración fuera de lo configurado'); return 'ok'; }
    decir('  Escuchando el audio…');
    const wav = await extractAudio(src, trabajo);
    let { segments, language, engine } = await transcribe(wav, trabajo);
    if (engine === 'off') avisar('Falta faster-whisper: los clips salen sin subtítulos y con títulos más simples.');
    if (!segments.length) segments = await segmentsFromSilence(src);

    const elegidos = momentos(segments, {
      min: CONFIG.duracionClip.min, max: CONFIG.duracionClip.max,
      // se piden de mas y se toman los mejores: el primero es el que mas pega
      maxClips: CONFIG.clipsPorVideo * 2, totalDuration: meta.duration, heatmap: ficha.heatmap
    }).sort((a, b) => b.score - a.score).slice(0, CONFIG.clipsPorVideo);
    if (!elegidos.length) { cerrar('descartado', 'sin momentos claros para cortar'); return 'ok'; }

    // Si un intento anterior alcanzo a sacar clips de este video, no se repiten.
    const previos = estado.clips.filter(c => c.videoId === v.id && c.estado !== 'borrado');
    let hechos = previos.length;
    for (const [i, clip] of elegidos.entries()) {
      const [publicar] = huecos();
      if (!publicar || sinTiempo() || hechos >= CONFIG.clipsPorVideo) break;
      if (previos.some(c => clip.start < c.hasta && clip.end > c.desde)) continue;
      clip.title = await crearTitulo({
        tituloVideo: ficha.titulo, canal: ficha.canal, texto: clip.text, numero: i + 1,
        usados: estado.clips.map(c => c.titulo)
      });
      decir(`  Clip ${i + 1}/${elegidos.length}: ${clip.title}`);
      const r = await renderClip({
        src, clip, jobId: trabajo, index: i,
        opts: {
          formato: CONFIG.formato, meta, subtitles: CONFIG.subtitulos && engine !== 'off',
          subEstilo: CONFIG.subtitulosEstilo, emojis: CONFIG.emojis, titulo: CONFIG.tituloEnPantalla,
          watermark: !!CONFIG.marcaDeAgua, watermarkText: CONFIG.marcaDeAgua,
          outroSuscribete: CONFIG.finalSuscribete, traducirSubs: CONFIG.traducirAlEspanol,
          idiomaOrigen: language && language !== 'auto' ? language : null
        }
      });
      const etiquetas = etiquetasDe(ficha.titulo, ficha.canal, CONFIG.hashtags);
      const registro = {
        id: r.id, titulo: clip.title, archivo: r.file, publicar, estado: 'sin_subir', etiquetas,
        descripcion: descripcionDe({
          titulo: clip.title, tituloVideo: ficha.titulo, canal: ficha.canal, etiquetas,
          urlVideo: `https://youtu.be/${v.id}?t=${Math.floor(clip.start)}`, credito: CONFIG.darCredito && !v.drive && v.permiso !== 'propio'
        }),
        videoId: v.id, videoTitulo: ficha.titulo, canal: ficha.canal, motivo: v.motivo, veces: v.veces,
        desde: Math.round(clip.start), hasta: Math.round(clip.end), masRepetido: clip.repeticionYoutube != null
      };
      estado.clips.push(registro);
      hechos++;
      await subir(registro, sesion);
      guardar();
      if (EN_GITHUB && registro.error) break; // alli no se guardan archivos para reintentar
    }
    if (hechos) cerrar('hecho', `${hechos} clips`);
    return 'ok';
  } finally { cleanupTmp(trabajo); }
}

async function subir(c, sesion) {
  if (!sesion.token) return;
  const archivo = path.join(OUTPUT_DIR, c.archivo);
  try {
    c.youtubeId = await subirProgramado(sesion.token, { archivo, titulo: c.titulo, descripcion: c.descripcion, etiquetas: c.etiquetas, publicar: c.publicar });
    c.estado = 'programado'; delete c.error;
    decir(`    Subido y programado para ${c.publicar}`);
    if (EN_GITHUB) borrarArchivos(c); // en tu PC se conservan 14 dias
  } catch (e) {
    c.error = String(e.message).slice(0, 200);
    avisar(e.message);
    if (e instanceof LimiteDiario || e instanceof SinPermiso) sesion.token = null;
  }
}

function borrarArchivos(c) {
  for (const f of [c.archivo, c.archivo.replace(/\.mp4$/, '.jpg')]) fs.rmSync(path.join(OUTPUT_DIR, f), { force: true });
}

async function subirPendientes(sesion) {
  if (!sesion.token) return;
  for (const c of estado.clips.filter(x => x.estado === 'sin_subir' && fs.existsSync(path.join(OUTPUT_DIR, x.archivo)))) {
    if (new Date(c.publicar) - Date.now() < 3600000) {
      const [libre] = huecos();
      if (!libre) return;
      c.publicar = libre;
    }
    await subir(c, sesion);
    guardar();
    if (!sesion.token) return;
  }
}

// ---------------------------------------------------------------------------
async function vuelta() {
  if (!canales.length) { avisar('Aún no hay canales. Agrégalos en el formulario de abajo o con EMPEZAR.bat.'); return; }
  const token = await sesionDeYouTube();
  if (token === 'roto') return;
  const sesion = { token };
  if (token) {
    estado.destino = await miCanal(token).catch(() => null) || estado.destino || null;
    await revisarPublicados(token);
    if (googleRetiene()) {
      sesion.token = null;
      avisar('Google está dejando tus clips en privado porque tu app no ha pasado su auditoría. Paré de subir; los clips quedan listos para subirlos a mano. En LEEME.md está cómo pedirla.');
    }
    await subirPendientes(sesion);
  }
  const huboSesion = !!sesion.token;

  const { virales, bloqueo } = await buscarVideos();
  // Los que siguen, en orden. Se guarda al final, cuando ya se tomaron los de esta vuelta.
  const siguientes = () => { estado.proximos = virales.filter(v => !estado.videos[v.id]).slice(0, 6).map(v => ({ id: v.id, ...datosDe(v) })); };
  if (EN_GITHUB && CONFIG.descargas === 'pc') { await conTuPc(virales, sesion, huboSesion); siguientes(); return; }
  let frenado = bloqueo;
  try {
    guardar();
    for (let n = 0; n < CONFIG.videosPorEjecucion && huecos().length && !sinTiempo(); n++) {
      if (huboSesion && !sesion.token) break; // limite del dia: se sigue en la proxima vuelta
      // Si YouTube frena, se sigue con lo que no viene de YouTube.
      const i = frenado ? estado.cola.findIndex(q => q.drive) : 0;
      const v = i < 0 ? null : estado.cola.splice(i, 1)[0] || (frenado ? null : virales.shift());
      if (!v) { decir('No hay más videos por trabajar en esta vuelta.'); break; }
      try {
        if (await trabajarVideo(v, sesion) === 'despues') estado.cola.push(v);
      } catch (e) {
        if (e instanceof BloqueoYouTube) { if (v.motivo === 'nuevo') estado.cola.unshift(v); if (v.drive) break; frenado = true; n--; continue; }
        v.intentos++;
        avisar(`"${v.titulo}" falló (intento ${v.intentos} de 3): ${String(e.message).slice(-200)}`);
        if (v.intentos < 3) estado.cola.push(v);
        else estado.videos[v.id] = { como: 'fallido', motivo: String(e.message).slice(-200), ...datosDe(v), fecha: new Date().toISOString() };
      }
      guardar();
    }
    if (!huecos().length) decir('Calendario lleno: no hace falta cortar más por ahora.');
  } finally {
    siguientes();
    if (frenado) avisar(EN_GITHUB
      ? 'YouTube no dejó descargar desde GitHub en esta vuelta. Se vuelve a intentar solo cada 4 horas. Para resolverlo, abre ClipIA en tu PC, entra a Automático y enciende las descargas.'
      : 'YouTube frenó las descargas desde tu internet por ahora. Se reintenta solo en la próxima vuelta.');
  }
}

// GitHub elige y hace lo pesado; tu PC solo entrega los videos pedidos.
async function conTuPc(virales, sesion, huboSesion) {
  const { llave } = credenciales() || {};
  if (!llave) { avisar('Falta la llave de las descargas. Abre ClipIA en tu PC, entra a Automático y enciende las descargas otra vez.'); return; }
  const activos = new Set(canales.filter(c => c.activo !== false).map(c => normalizarCanal(c.url)));
  estado.pedidos = (estado.pedidos || []).filter(p => !estado.videos[p.id] && activos.has(p.canalUrl));
  for (const p of [...estado.pedidos]) {
    if (!huecos().length || sinTiempo() || (huboSesion && !sesion.token)) break;
    const n = nombres(p.id), hoja = path.join(TMP_DIR, `v_${p.id}-ficha.json`);
    try {
      if (!await recibir(estado.repo, n.ficha, hoja, llave)) continue; // tu PC aun no lo manda
      const ficha = JSON.parse(fs.readFileSync(hoja, 'utf8'));
      if (ficha.error) { estado.videos[p.id] = { como: 'fallido', motivo: ficha.error, ...datosDe(p), fecha: new Date().toISOString() }; decir(`"${p.titulo}": ${ficha.error}`); } else {
        const r = await trabajarVideo(p, sesion, {
          ficha, video: async trabajo => {
            const f = path.join(TMP_DIR, `${trabajo}-src.mp4`);
            if (!await recibir(estado.repo, n.video, f, llave)) throw new Error('Falta el archivo de video.');
            return f;
          }
        });
        if (r === 'despues') estado.cola.push(p);
      }
      estado.pedidos = estado.pedidos.filter(x => x.id !== p.id);
    } catch (e) {
      p.intentos++;
      avisar(`"${p.titulo}" falló (intento ${p.intentos} de 3): ${String(e.message).slice(-200)}`);
      if (p.intentos >= 3) { estado.videos[p.id] = { como: 'fallido', motivo: String(e.message).slice(-200), ...datosDe(p), fecha: new Date().toISOString() }; estado.pedidos = estado.pedidos.filter(x => x.id !== p.id); }
    }
    publicarAvance();
  }
  while (estado.pedidos.length < 3 && huecos().length > estado.pedidos.length * CONFIG.clipsPorVideo) {
    const v = estado.cola.shift() || virales.shift();
    if (!v) break;
    // los apuntados por una version anterior no traian el enlace del canal
    v.canalUrl ||= Object.keys(estado.canales).find(u => estado.canales[u].nombre === v.canal);
    if (!activos.has(v.canalUrl)) continue;
    estado.pedidos.push({ ...v, pedido: new Date().toISOString() });
    decir(`Pedido a tu PC: ${v.titulo}`);
  }
  if (estado.pedidos.some(p => Date.now() - new Date(p.pedido) > DIA)) avisar('Tu PC lleva más de un día sin entregar los videos que faltan. Déjalo prendido un rato para que siga.');
}

function limpiar() {
  for (const f of fs.readdirSync(OUTPUT_DIR)) {
    const p = path.join(OUTPUT_DIR, f);
    if (Date.now() - fs.statSync(p).mtimeMs > 14 * DIA) fs.rmSync(p, { force: true });
  }
  for (const f of fs.readdirSync(TMP_DIR)) if (f.startsWith('v_')) fs.rmSync(path.join(TMP_DIR, f), { force: true, recursive: true });
  estado.clips = estado.clips.slice(-400);
}

limpiar();
let fallo = null;
try { await vuelta(); } catch (e) { fallo = e; avisar(`Se detuvo por un error: ${String(e.message).slice(-300)}`); }
estado.ultimaVuelta = new Date().toISOString();
guardar();
escribirPanel(estado, canales);
decir(`Listo. ${ocupados().length} clips en el calendario.`);
if (fallo) { console.error(fallo); process.exitCode = 1; }
