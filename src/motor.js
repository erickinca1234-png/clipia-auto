// ClipIA Auto: una vuelta completa y termina. No es un servidor.
//   revisar canales -> elegir videos -> cortar clips -> titular -> programar
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, TMP_DIR, OUTPUT_DIR, ARCHIVO_CANALES, ARCHIVO_ESTADO, leerJson, guardarJson } from './config.js';
import { probe, extractAudio, transcribe, segmentsFromSilence, renderClip, cleanupTmp } from './pipeline.js';
import { videosDelCanal, fichaDelVideo, descargar, esDrive, normalizarCanal, BloqueoYouTube } from './fuentes.js';
import { momentos } from './duracion.js';
import { sirve, videosNuevos, videosVirales, porTurnos } from './eleccion.js';
import { huecosLibres } from './calendario.js';
import { crearTitulo, etiquetasDe, descripcionDe } from './titulos.js';
import { credenciales, abrirSesion, subirProgramado, comoEstan, SinPermiso, LimiteDiario } from './youtube.js';
import { escribirPanel } from './panel.js';

const EN_GITHUB = !!process.env.GITHUB_ACTIONS;
const DIA = 86400000;
const decir = t => console.log(`${new Date().toISOString().slice(11, 19)}  ${t}`);

const canales = leerJson(ARCHIVO_CANALES, []);
const estado = { canales: {}, cola: [], videos: {}, clips: [], ...leerJson(ARCHIVO_ESTADO, {}) };
const avisos = [];
const avisar = t => { if (!avisos.includes(t)) { avisos.push(t); decir(`AVISO: ${t}`); } };
const guardar = () => { estado.avisos = avisos; guardarJson(ARCHIVO_ESTADO, estado); };

if (process.env.GITHUB_REPOSITORY) estado.repo = process.env.GITHUB_REPOSITORY;

const ocupados = () => estado.clips.filter(c => ['programado', 'sin_subir'].includes(c.estado) && new Date(c.publicar) > new Date()).map(c => c.publicar);
const huecos = () => huecosLibres({ horarios: CONFIG.horarios, zona: CONFIG.zona, dias: CONFIG.diasPorDelante, ocupados: ocupados() });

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
      const libre = v => !estado.videos[v.id] && !estado.cola.some(q => q.id === v.id);
      const conDatos = v => ({ id: v.id, titulo: v.titulo, canal: real, permiso: canal.permiso, drive: esDrive(url), veces: v.veces, intentos: 0 });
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
async function trabajarVideo(v, sesion) {
  const trabajo = `v_${v.id}`;
  const cerrar = (como, motivo) => { estado.videos[v.id] = { como, motivo, fecha: new Date().toISOString() }; };
  try {
    decir(`Video (${v.motivo}): ${v.titulo}`);
    const ficha = await fichaDelVideo(v.id, v.drive);
    if (v.drive) ficha.canal = v.canal;
    const { minMinutos, maxMinutos } = CONFIG.duracionVideo;
    if (['is_live', 'is_upcoming', 'post_live'].includes(ficha.estado)) return 'despues';
    if (ficha.duracion && (ficha.duracion < minMinutos * 60 || ficha.duracion > maxMinutos * 60)) { cerrar('descartado', 'duración fuera de lo configurado'); return 'ok'; }
    if (v.permiso === 'cc' && !/creative commons/i.test(ficha.licencia)) { cerrar('descartado', 'no tiene licencia Creative Commons'); decir('  Sin licencia Creative Commons: se salta.'); return 'ok'; }

    const src = await descargar(v.id, trabajo, v.drive);
    const meta = await probe(src);
    if (meta.duration > maxMinutos * 60) { cerrar('descartado', 'duración fuera de lo configurado'); return 'ok'; }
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

    let hechos = 0;
    for (const [i, clip] of elegidos.entries()) {
      const [publicar] = huecos();
      if (!publicar) break;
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
    await revisarPublicados(token);
    if (googleRetiene()) {
      sesion.token = null;
      avisar('Google está dejando tus clips en privado porque tu app no ha pasado su auditoría. Paré de subir; los clips quedan listos para subirlos a mano. En LEEME.md está cómo pedirla.');
    }
    await subirPendientes(sesion);
  }
  const huboSesion = !!sesion.token;

  const { virales, bloqueo } = await buscarVideos();
  let frenado = bloqueo;
  try {
    guardar();
    for (let n = 0; n < CONFIG.videosPorEjecucion && huecos().length; n++) {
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
        else estado.videos[v.id] = { como: 'fallido', motivo: String(e.message).slice(-200), fecha: new Date().toISOString() };
      }
      guardar();
    }
    if (!huecos().length) decir('Calendario lleno: no hace falta cortar más por ahora.');
  } finally {
    if (frenado) avisar(EN_GITHUB
      ? 'YouTube no dejó descargar desde GitHub en esta vuelta. Se vuelve a intentar solo cada 4 horas. Si sigue igual, en LEEME.md están las alternativas.'
      : 'YouTube frenó las descargas desde tu internet por ahora. Se reintenta solo en la próxima vuelta.');
  }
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
