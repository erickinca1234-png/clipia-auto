// De donde salen los videos: lista de cada canal, ficha del video y descarga.
// No usa ninguna clave: solo yt-dlp. A proposito tampoco usa las cookies de tu
// navegador: automatizar descargas con tu sesion pondria en riesgo tu cuenta.
import fs from 'node:fs';
import path from 'node:path';
import { run, findPython } from './pipeline.js';
import { TMP_DIR, CONFIG } from './config.js';
import { heatmapDesdeInfo } from './heatmap.js';

export class BloqueoYouTube extends Error {}

const esBloqueo = m => /sign in to confirm|not a bot|HTTP Error 429|too many requests/i.test(String(m));

let base;
async function comando() {
  if (base) return base;
  const py = await findPython();
  if (!py) throw new Error('No se encontró Python.');
  let ayuda = '';
  try { ayuda = (await run(py, ['-m', 'yt_dlp', '--help'])).out; }
  catch { throw new Error('Falta yt-dlp. Se instala con: python -m pip install -U "yt-dlp[default]"'); }
  // YouTube exige ejecutar JavaScript; se usa el mismo Node que corre esto.
  const js = ayuda.includes('--js-runtimes') ? ['--js-runtimes', `node:${process.execPath}`] : [];
  return (base = { py, args: ['-m', 'yt_dlp', '--no-warnings', ...js] });
}

async function ytdlp(args) {
  const c = await comando();
  try {
    return (await run(c.py, [...c.args, ...args], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })).out;
  } catch (e) {
    if (esBloqueo(e.message)) throw new BloqueoYouTube('YouTube no dejó descargar desde esta conexión.');
    throw e;
  }
}

// Acepta @canal, UC..., o cualquier enlace de canal de YouTube.
export function normalizarCanal(texto) {
  const t = String(texto || '').trim();
  let m;
  if (/^@[\p{L}\p{N}._-]+$/u.test(t)) return `https://www.youtube.com/${t}`;
  if (/^UC[\w-]{22}$/.test(t)) return `https://www.youtube.com/channel/${t}`;
  if ((m = t.match(/^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/(@[^/?#\s]+|channel\/UC[\w-]{22}|c\/[^/?#\s]+|user\/[^/?#\s]+)/i))) {
    return `https://www.youtube.com/${m[1]}`;
  }
  // Carpeta de Google Drive compartida por enlace: sirve para videos propios o
  // autorizados, y GitHub la puede leer aunque YouTube no lo deje descargar.
  if ((m = t.match(/^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]{15,})/))) return `https://drive.google.com/drive/folders/${m[1]}`;
  throw new Error(`"${t}" no parece un canal de YouTube. Usa algo como @nombredelcanal o el enlace del canal.`);
}

// Videos del canal, del mas nuevo al mas viejo.
export const esDrive = url => url.startsWith('https://drive.google.com/');
const enlaceDe = (id, drive) => (drive ? `https://drive.google.com/file/d/${id}/view` : `https://www.youtube.com/watch?v=${id}`);

export async function videosDelCanal(url) {
  const out = await ytdlp(['--flat-playlist', '--dump-single-json',
    '--playlist-end', String(CONFIG.videosARevisarPorCanal), esDrive(url) ? url : `${url}/videos`]);
  const d = JSON.parse(out);
  return {
    nombre: d.channel || d.uploader || d.title || url,
    videos: (d.entries || []).filter(v => v?.id).map(v => ({
      id: v.id, titulo: esDrive(url) ? String(v.title || '').replace(/\.\w{2,4}$/, '') : v.title || '', vistas: Number(v.view_count) || 0,
      duracion: Number(v.duration) || 0, estado: v.live_status || null
    }))
  };
}

export async function fichaDelVideo(id, drive = false) {
  const d = JSON.parse(await ytdlp(['--dump-single-json', '--skip-download', '--no-playlist',
    enlaceDe(id, drive)]));
  return {
    titulo: drive ? String(d.title || '').replace(/\.\w{2,4}$/, '') : d.title || '', canal: d.channel || d.uploader || '', duracion: Number(d.duration) || 0,
    licencia: d.license || '', estado: d.live_status || null, etiquetas: d.tags || [],
    heatmap: heatmapDesdeInfo(d)
  };
}

export async function descargar(id, trabajo, drive = false) {
  await ytdlp(['-f', 'bv*[height<=1080]+ba/b[height<=1080]/b', '--merge-output-format', 'mp4',
    '--no-playlist', '-o', path.join(TMP_DIR, `${trabajo}-src.%(ext)s`),
    enlaceDe(id, drive)]);
  const f = fs.readdirSync(TMP_DIR).find(x => x.startsWith(`${trabajo}-src.`) && !x.endsWith('.part'));
  if (!f) throw new Error('La descarga no dejó ningún archivo.');
  return path.join(TMP_DIR, f);
}
