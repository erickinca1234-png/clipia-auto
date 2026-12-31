// Configuracion de ClipIA Auto. Todo lo que se puede ajustar vive en
// config.json (en la raiz): aqui solo se lee y se completan los valores que falten.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATOS = process.env.CLIPIA_DATOS || path.join(ROOT, 'datos');
export const TMP_DIR = path.join(ROOT, 'trabajo');     // se borra solo, no va a GitHub
export const OUTPUT_DIR = path.join(ROOT, 'salida');   // clips terminados, no va a GitHub
export const ARCHIVO_CANALES = path.join(ROOT, 'canales.json');
export const ARCHIVO_ESTADO = path.join(DATOS, 'estado.json');
export const ARCHIVO_CREDENCIALES = path.join(ROOT, '.credenciales.json');
for (const d of [DATOS, TMP_DIR, OUTPUT_DIR]) fs.mkdirSync(d, { recursive: true });

const POR_DEFECTO = {
  motor: 'github',
  descargas: 'nube', // 'pc' = tu PC baja los videos y GitHub hace el resto
  zona: 'America/Bogota',
  horarios: ['12:00', '17:30', '20:30'],
  diasPorDelante: 7,
  clipsPorVideo: 3,
  videosPorEjecucion: 2,
  duracionClip: { min: 22, max: 55 },
  duracionVideo: { minMinutos: 3, maxMinutos: 90 },
  viralDesde: 1.5,
  videosARevisarPorCanal: 120,
  formato: 'seguimiento',
  subtitulos: true,
  subtitulosEstilo: 'contorno',
  traducirAlEspanol: false,
  emojis: true,
  tituloEnPantalla: true,
  finalSuscribete: false,
  marcaDeAgua: '',
  modeloVoz: 'small',
  hashtags: ['shorts', 'viral'],
  darCredito: true
};

export function leerJson(archivo, respaldo) {
  if (!fs.existsSync(archivo)) return respaldo;
  try { return JSON.parse(fs.readFileSync(archivo, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { throw new Error(`${path.basename(archivo)} tiene un error de escritura (revisa comas y comillas): ${e.message}`); }
}

// Se escribe a un archivo aparte y se renombra: si se corta la luz a mitad,
// queda el archivo anterior completo y no uno a medias.
export function guardarJson(archivo, datos) {
  fs.writeFileSync(`${archivo}.nuevo`, JSON.stringify(datos, null, 2) + '\n');
  fs.renameSync(`${archivo}.nuevo`, archivo);
}

const propio = leerJson(path.join(ROOT, 'config.json'), {});
export const CONFIG = {
  ...POR_DEFECTO, ...propio,
  duracionClip: { ...POR_DEFECTO.duracionClip, ...propio.duracionClip },
  duracionVideo: { ...POR_DEFECTO.duracionVideo, ...propio.duracionVideo }
};

// Lo que esperan los modulos heredados de ClipIA
export const WORKERS = 1;
export const WHISPER_MODE = process.env.WHISPER_MODE || 'auto';
export const WHISPER_MODEL = CONFIG.modeloVoz;
export const WHISPER_CPP_BIN = '';
export const WHISPER_CPP_MODEL = '';
