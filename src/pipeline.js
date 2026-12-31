import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { filtroSeguimiento, filtroSeguimientoMitad, soportaSeguimiento } from './encuadre.js';
import { planificar, rasterizar, filtrosOverlay, soportaEmojis } from './emojis.js';
import {
  TMP_DIR, OUTPUT_DIR, WHISPER_MODE, WHISPER_MODEL,
  WHISPER_CPP_BIN, WHISPER_CPP_MODEL, ROOT, WORKERS
} from './config.js';

// Cuantos hilos le deja usar a CADA ffmpeg que codifica video. Sin este tope,
// cada ffmpeg intenta usar TODOS los nucleos de la maquina por defecto — si
// WORKERS deja correr varios trabajos a la vez, se pisan entre si por CPU en
// vez de repartirsela. Se reparte el total de nucleos entre los workers que
// pueden estar codificando video al mismo tiempo (nunca menos de 1).
const FFMPEG_THREADS = Math.max(1, Math.floor((os.cpus()?.length || 4) / WORKERS));

// ---------------------------------------------------------------------------
// Utilidades de proceso
// ---------------------------------------------------------------------------
export function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { ...opts });
    let out = '', err = '';
    p.stdout?.on('data', d => { out += d; });
    p.stderr?.on('data', d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    p.on('error', reject);
    p.on('close', code => code === 0
      ? resolve({ out, err })
      : reject(new Error(`${cmd} terminó con código ${code}: ${err.slice(-800)}`)));
  });
}

export async function has(cmd, args = ['-version']) {
  try { await run(cmd, args); return true; } catch { return false; }
}

export const IS_WIN = process.platform === 'win32';
// En Windows "python3" suele ser un alias que abre la Microsoft Store y se cuelga.
export const PY_CANDIDATES = IS_WIN ? ['python', 'py'] : ['python3', 'python'];

export async function findPython() {
  for (const py of PY_CANDIDATES) {
    try { await run(py, ['--version']); return py; } catch { /* sigue */ }
  }
  return null;
}


export async function probe(file) {
  const { out } = await run('ffprobe', [
    '-v', 'error', '-print_format', 'json',
    '-show_entries', 'format=duration:stream=width,height,codec_type',
    file
  ]);
  const data = JSON.parse(out);
  const v = (data.streams || []).find(s => s.codec_type === 'video') || {};
  return {
    duration: Number(data.format?.duration || 0),
    width: Number(v.width || 0),
    height: Number(v.height || 0)
  };
}

// ---------------------------------------------------------------------------
// Transcripción local (sin API, sin costo por minuto)
// ---------------------------------------------------------------------------
export async function extractAudio(src, jobId) {
  const wav = path.join(TMP_DIR, `${jobId}.wav`);
  await run('ffmpeg', ['-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
  return wav;
}

const FASTER_SCRIPT = `
import sys, json, wave
try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass
import numpy as np
from faster_whisper import WhisperModel
wav, model_size, out = sys.argv[1], sys.argv[2], sys.argv[3]
model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=0)
# El audio se abre aqui y no con PyAV: PyAV 19 quito una opcion que faster-whisper
# todavia usa y fallaba todo. ffmpeg ya lo dejo en mono, 16 kHz y 16 bits.
with wave.open(wav, "rb") as f:
    audio = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
segments, info = model.transcribe(audio, vad_filter=True, beam_size=1, word_timestamps=True,
                                  vad_parameters=dict(min_silence_duration_ms=400))
data = []
for s in segments:
    words = []
    for w in (s.words or []):
        t = w.word.strip()
        if t:
            words.append({"start": w.start, "end": w.end, "text": t})
    data.append({"start": s.start, "end": s.end, "text": s.text.strip(), "words": words})
# encoding="utf-8" NO es opcional: en Windows, open() sin encoding usa cp1252,
# y basta con que Whisper devuelva un caracter que no exista ahi (la nota
# musical de los tramos con musica, una palabra en otro alfabeto) para que
# reviente el trabajo entero.
with open(out, "w", encoding="utf-8") as f:
    json.dump({"language": info.language, "segments": data}, f, ensure_ascii=False)
`;

async function detectEngine() {
  if (WHISPER_MODE !== 'auto') return WHISPER_MODE;
  for (const py of PY_CANDIDATES) {
    try { await run(py, ['-c', 'import faster_whisper']); return 'faster'; } catch { /* sigue */ }
  }
  if (await has('whisper', ['--help'])) return 'cli';
  if (WHISPER_CPP_BIN && fs.existsSync(WHISPER_CPP_BIN)) return 'cpp';
  return 'off';
}

function parseSrt(text) {
  const out = [];
  const toSec = t => {
    const m = t.trim().replace(',', '.').match(/(\d+):(\d+):(\d+(?:\.\d+)?)/);
    return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0;
  };
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    const timeLine = lines.find(l => l.includes('-->'));
    if (!timeLine) continue;
    const [a, b] = timeLine.split('-->');
    const body = lines.slice(lines.indexOf(timeLine) + 1).join(' ').trim();
    if (body) out.push({ start: toSec(a), end: toSec(b), text: body });
  }
  return out;
}

export async function transcribe(wav, jobId, onStage) {
  const engine = await detectEngine();
  onStage?.('Escuchando el audio');
  if (engine === 'faster') {
    const scriptPath = path.join(TMP_DIR, 'fw.py');
    fs.writeFileSync(scriptPath, FASTER_SCRIPT);
    const outPath = path.join(TMP_DIR, `${jobId}-tr.json`);
    const py = await findPython();
    if (!py) throw new Error('No se encontró Python en el sistema.');
    await run(py, [scriptPath, wav, WHISPER_MODEL, outPath]);
    const data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    return { engine, segments: data.segments, language: data.language };
  }
  if (engine === 'cli') {
    await run('whisper', [wav, '--model', WHISPER_MODEL, '--output_format', 'srt',
      '--output_dir', TMP_DIR, '--fp16', 'False', '--verbose', 'False']);
    const srt = path.join(TMP_DIR, path.basename(wav).replace(/\.wav$/, '.srt'));
    return { engine, segments: parseSrt(fs.readFileSync(srt, 'utf8')), language: 'auto' };
  }
  if (engine === 'cpp') {
    const base = path.join(TMP_DIR, `${jobId}-cpp`);
    await run(WHISPER_CPP_BIN, ['-m', WHISPER_CPP_MODEL, '-f', wav, '-osrt', '-of', base, '-l', 'auto']);
    return { engine, segments: parseSrt(fs.readFileSync(`${base}.srt`, 'utf8')), language: 'auto' };
  }
  return { engine: 'off', segments: [], language: null };
}

// ---------------------------------------------------------------------------
// Traduccion de subtitulos ("si el video esta en ingles, que el subtitulo
// salga en español"). Usa Argos Translate: es liviano (misma familia de
// motor —CTranslate2— que ya trae faster-whisper, nada de instalar un
// framework pesado aparte) y funciona sin internet una vez descargado el
// paquete del idioma la primera vez.
//
// A proposito, esto SOLO cambia el texto que se ve en el video (el .ass):
// la seleccion de mejores momentos y los emojis siguen usando el texto
// ORIGINAL, porque sus reglas ya estan pensadas para ingles/español mezclado
// y traducir antes rompería la sincronia palabra-por-tiempo que da Whisper
// (el orden y la cantidad de palabras cambia al traducir). Por eso el
// subtitulo traducido no resalta palabra por palabra como el original: usa
// el mismo reparto de tiempo parejo que ya existe en buildAss para cuando no
// hay marcas por palabra.
// ---------------------------------------------------------------------------
const TRADUCIR_PY = `
import sys, json
textos_path, origen, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
destino = "es"
with open(textos_path, "r", encoding="utf-8") as f:
    textos = json.load(f)
try:
    import argostranslate.package
    import argostranslate.translate
except Exception as e:
    json.dump({"error": "sin-argostranslate: " + str(e)}, open(out_path, "w", encoding="utf-8"))
    sys.exit(0)

instalados = argostranslate.package.get_installed_packages()
paquete = next((p for p in instalados if p.from_code == origen and p.to_code == destino), None)
if not paquete:
    try:
        argostranslate.package.update_package_index()
        disponibles = argostranslate.package.get_available_packages()
        candidato = next((p for p in disponibles if p.from_code == origen and p.to_code == destino), None)
        if not candidato:
            json.dump({"error": f"no hay paquete de traduccion {origen}->{destino}"}, open(out_path, "w", encoding="utf-8"))
            sys.exit(0)
        ruta = candidato.download()
        argostranslate.package.install_from_path(ruta)
    except Exception as e:
        json.dump({"error": "no se pudo descargar el paquete de traduccion: " + str(e)}, open(out_path, "w", encoding="utf-8"))
        sys.exit(0)

traducidos = [argostranslate.translate.translate(t, origen, destino) for t in textos]
with open(out_path, "w", encoding="utf-8") as f:
    json.dump({"textos": traducidos}, f, ensure_ascii=False)
`;

let _soporteTraduccion = null;
export async function soportaTraduccion() {
  if (_soporteTraduccion !== null) return _soporteTraduccion;
  const py = await findPython();
  if (!py) { _soporteTraduccion = false; return _soporteTraduccion; }
  try {
    await run(py, ['-c', 'import argostranslate.package, argostranslate.translate']);
    _soporteTraduccion = true;
  } catch { _soporteTraduccion = false; }
  return _soporteTraduccion;
}

// Traduce una lista de textos de "origen" a español. Devuelve { textos } o
// { error } — nunca lanza: si algo falla, el llamador se queda con los
// subtitulos en el idioma original en vez de tirar el trabajo completo.
async function traducirTextos(textos, origen, jobId) {
  if (!(await soportaTraduccion())) {
    return { error: 'falta argostranslate en el servidor (pip install argostranslate)' };
  }
  const py = await findPython();
  const scriptPath = path.join(TMP_DIR, 'traducir.py');
  fs.writeFileSync(scriptPath, TRADUCIR_PY);
  const textosPath = path.join(TMP_DIR, `${jobId}-traducir-in.json`);
  const outPath = path.join(TMP_DIR, `${jobId}-traducir-out.json`);
  fs.writeFileSync(textosPath, JSON.stringify(textos));
  try {
    await run(py, [scriptPath, textosPath, origen, outPath]);
    const data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    return data.error ? { error: data.error } : { textos: data.textos };
  } catch (e) {
    return { error: String(e.message).slice(0, 200) };
  } finally {
    for (const f of [textosPath, outPath]) { try { fs.rmSync(f, { force: true }); } catch {} }
  }
}

// Plan B sin transcripción: corta por silencios y cambios de escena.
export async function segmentsFromSilence(src) {
  const { err } = await run('ffmpeg', ['-i', src, '-af', 'silencedetect=noise=-32dB:d=0.45', '-f', 'null', '-'])
    .catch(e => ({ err: String(e.message) }));
  const marks = [...String(err).matchAll(/silence_end:\s*([\d.]+)/g)].map(m => Number(m[1]));
  const segs = [];
  for (let i = 0; i < marks.length - 1; i++) {
    if (marks[i + 1] - marks[i] > 1.2) segs.push({ start: marks[i], end: marks[i + 1], text: '' });
  }
  return segs;
}

// ---------------------------------------------------------------------------
// Selección de momentos
// ---------------------------------------------------------------------------
// Vive en seleccion.js. Se reexporta para no romper a quien ya la importaba
// desde aqui (la cola, por ejemplo).
export { pickWindows, construirUnidades } from './seleccion.js';
export { picoMaximo } from './heatmap.js';

// ---------------------------------------------------------------------------
// Subtítulos estilo redes (ASS) y render vertical
// ---------------------------------------------------------------------------
function assTime(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

export function buildAss(segments, offset, style = {}) {
  const primary = style.color || '&H00FFFFFF';
  const outline = style.outline || '&H00101010';
  // Windows no trae DejaVu; Arial existe en todos lados y libass la resuelve por DirectWrite.
  const font = process.env.SUBTITLE_FONT || (IS_WIN ? 'Arial' : 'DejaVu Sans');

  // Dos maneras de que el texto se lea sobre cualquier fondo:
  //   contorno -> BorderStyle 1: letra con borde grueso y sombra (lo de antes)
  //   caja     -> BorderStyle 3: bloque opaco detras del texto, estilo TikTok
  // En BorderStyle 3 el color de la caja es OutlineColour, no BackColour.
  const caja = style.estilo === 'caja';
  const bordeEstilo = caja ? 3 : 1;
  const colorBorde = caja ? (style.cajaColor || '&H28101010') : outline;
  const grosor = caja ? 22 : 6;
  const sombra = caja ? 0 : 3;

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Pop,${font},74,${primary},${primary},${colorBorde},&H80000000,-1,0,0,0,100,100,1,0,${bordeEstilo},${grosor},${sombra},2,80,80,300,1
Style: Titulo,${font},58,&H00FFFFFF,&H00FFFFFF,&H1E101010,&H1E101010,-1,0,0,0,100,100,0,0,3,20,0,8,90,90,170,1
Style: Marca,${font},40,&H8CFFFFFF,&H8CFFFFFF,&H64000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,9,50,50,60,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const lines = [];
  const limpio = t => String(t).replace(/[{}\\]/g, '').toUpperCase();

  // El guion .ass usa WrapStyle 2, que NO parte lineas solo: solo corta donde
  // haya un \\N explicito. Sin esto, un titulo o un grupo de palabras largo se
  // sale por los dos lados del video, que es justo lo que estaba pasando.
  // A 1080 px de ancho con 80 de margen a cada lado caben unos 22 caracteres
  // por linea al tamaño de los subtitulos, y unos 28 al del titulo.
  const partir = (texto, porLinea, maxLineas) => {
    const palabras = String(texto).split(/\s+/).filter(Boolean);
    const filas = [];
    let fila = '';
    for (const w of palabras) {
      if (!fila) { fila = w; continue; }
      if ((fila + ' ' + w).length <= porLinea) fila += ' ' + w;
      else { filas.push(fila); fila = w; }
      if (filas.length === maxLineas) break;
    }
    if (fila && filas.length < maxLineas) filas.push(fila);
    const sobra = palabras.join(' ').length > filas.join(' ').length;
    if (sobra && filas.length) filas[filas.length - 1] = filas[filas.length - 1].replace(/\s*\S*$/, '') + '…';
    return filas.join('\\N');
  };

  if (style.watermark) {
    const mark = String(style.watermark).replace(/[{}\\]/g, '');
    lines.push(`Dialogue: 1,0:00:00.00,${assTime(style.duration || 600)},Marca,,0,0,0,,${mark}`);
  }

  // Titulo del clip arriba, solo los primeros segundos: da contexto a quien
  // llega en frio sin tapar la cara durante todo el video.
  if (style.titulo) {
    const t = partir(String(style.titulo).replace(/[{}\\]/g, ''), 28, 2);
    const cuanto = Math.min(style.tituloDuracion || 3.2, style.duration || 3.2);
    lines.push(`Dialogue: 1,0:00:00.00,${assTime(cuanto)},Titulo,,0,0,0,,${t}`);
  }

  for (const seg of segments) {
    const text = (seg.text || '').trim();
    if (!text) continue;

    // Camino bueno: Whisper nos dio el segundo exacto de cada palabra, así que
    // el grupo de tres se resalta palabra por palabra como en TikTok.
    if (Array.isArray(seg.words) && seg.words.length) {
      for (let i = 0; i < seg.words.length; i += 3) {
        const grupo = seg.words.slice(i, i + 3);
        for (let k = 0; k < grupo.length; k++) {
          const st = grupo[k].start - offset;
          const en = (grupo[k + 1]?.start ?? grupo[k].end) - offset;
          if (en <= 0 || en <= st) continue;
          // Si el trio no cabe en una linea, se parte entre la segunda y la
          // tercera palabra en vez de desbordarse por los lados.
          const largo = grupo.reduce((n, w) => n + w.text.length + 1, 0);
          const sep = largo > 22 ? '\\N' : ' ';
          const body = grupo.map((w, idx) => idx === k
            ? `{\\c${style.highlight || '&H0043D5FF&'}}${limpio(w.text)}{\\c${primary}}`
            : limpio(w.text)).join(sep === '\\N' && grupo.length > 2 ? ' ' : ' ');
          const cuerpo = largo > 22
            ? grupo.map((w, idx) => (idx === k
                ? `{\\c${style.highlight || '&H0043D5FF&'}}${limpio(w.text)}{\\c${primary}}`
                : limpio(w.text))).reduce((acc, txt, idx) => acc + (idx === 0 ? '' : (idx === grupo.length - 1 ? '\\N' : ' ')) + txt, '')
            : body;
          lines.push(`Dialogue: 0,${assTime(st)},${assTime(en)},Pop,,0,0,0,,${cuerpo}`);
        }
      }
      continue;
    }

    // Camino de respaldo: sin marcas por palabra, repartimos el tiempo parejo.
    const words = text.split(/\s+/);
    const chunks = [];
    for (let i = 0; i < words.length; i += 3) chunks.push(words.slice(i, i + 3).join(' '));
    const span = Math.max(0.4, seg.end - seg.start);
    const per = span / chunks.length;
    chunks.forEach((chunk, i) => {
      const st = seg.start - offset + i * per;
      const en = st + per;
      if (en <= 0) return;
      lines.push(`Dialogue: 0,${assTime(st)},${assTime(en)},Pop,,0,0,0,,${partir(limpio(chunk), 22, 2)}`);
    });
  }
  return header + lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Outro animado "Suscribete" — se agrega DESPUES de que el clip principal ya
// quedo renderizado del todo, como un paso aparte y no dentro del mismo
// filter_complex que subtitulos/b-roll/emojis. Meterlo ahi hacia crashear
// ffmpeg en Windows (ACCESS_VIOLATION, codigo 3221225477) apenas se
// encadenaban muchos filtros a la vez. Asi, cada ffmpeg que corre trabaja con
// un grafo simple:
//   1) se saca el ultimo cuadro del clip ya terminado (congelado),
//   2) se renderiza un clip nuevo de 3s con ese cuadro + la animacion,
//   3) se pegan los dos videos con el demuxer concat, sin recodificar.
// ---------------------------------------------------------------------------
const OUTRO_DUR = 3;

// El texto del outro usa el filtro `drawtext` de ffmpeg (los subtitulos NO,
// esos van por libass via el .ass). En varios builds de ffmpeg para Windows,
// drawtext SIN un `fontfile` explicito intenta resolver la fuente por nombre
// usando fontconfig — y si fontconfig no esta bien configurado en esa
// maquina (falta el fonts.conf), en vez de solo fallar tira un
// ACCESS_VIOLATION y se cae todo el proceso ("Fontconfig error: Cannot load
// default config file" + codigo 3221225477). Por eso aca se apunta siempre a
// un archivo de fuente propio, empacado con la app, sin pasar por
// fontconfig para nada.
const FONT_DIR = path.join(ROOT, 'assets', 'fonts');
const ffPath = p => p.replace(/\\/g, '/').replace(/:/g, '\\:');
const FONT_BOLD = ffPath(path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
const FONT_REG = ffPath(path.join(FONT_DIR, 'DejaVuSans.ttf'));

async function dimensiones(imgPath, fallback) {
  try {
    const { out } = await run('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', imgPath
    ]);
    const [w, h] = out.trim().split('x').map(Number);
    if (w > 0 && h > 0) return { w, h };
  } catch { /* sin ffprobe, se usa el tamano esperado segun el modo */ }
  return fallback;
}

async function tieneAudio(videoPath) {
  try {
    const { out } = await run('ffprobe', [
      '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
      '-of', 'csv=p=0', videoPath
    ]);
    return out.trim().length > 0;
  } catch { return false; }
}

async function agregarOutroSuscribete(outPath, { modo, id }) {
  const horizontal = modo === 'horizontal';
  const lastFrame = path.join(TMP_DIR, `${id}-outro-frame.png`);
  const outroPath = path.join(TMP_DIR, `${id}-outro.mp4`);
  const finalPath = path.join(TMP_DIR, `${id}-outro-final.mp4`);

  try {
    // 1) Ultimo cuadro del clip ya renderizado, congelado.
    await run('ffmpeg', [
      '-y', '-sseof', '-0.2', '-i', outPath, '-update', '1', '-frames:v', '1', lastFrame
    ]);

    const { w: anchoOut, h: altoOut } = await dimensiones(
      lastFrame, { w: horizontal ? 1920 : 1080, h: horizontal ? 1080 : 1920 }
    );

    // 2) Campana: mismo rasterizador (Pillow + fuente de emoji a color) que
    // usan los emojis dentro del video, con un plan de un solo emoji.
    let campanaPng = null;
    try {
      const png = await rasterizar([{ emoji: '🔔', t: 0 }], `${id}-outro`);
      campanaPng = png?.archivos?.['🔔'] || null;
    } catch { campanaPng = null; }

    const boxW = Math.round(anchoOut * 0.62);
    const boxH = Math.round(altoOut * 0.048);
    const yBoton = Math.round(altoOut * 0.56);
    const yTexto = Math.round(altoOut * 0.41);
    const ySub = Math.round(altoOut * 0.47);
    const yCampana = Math.round(altoOut * 0.30);

    // Todo en tiempo ABSOLUTO (t), no relativo a T0: esta es una linea de
    // tiempo propia, independiente del clip principal.
    const capas = [];
    capas.push(`[0:v]drawbox=x=0:y=0:w=iw:h=ih:color=black@0.6:t=fill[vdim]`);
    capas.push(
      `[vdim]drawbox=x='(iw-(${boxW}+18*sin(2*PI*t*1.4)))/2':y=${yBoton}:` +
      `w='${boxW}+18*sin(2*PI*t*1.4)':h=${boxH}:color=0xFF2D55@0.95:t=fill:` +
      `enable='gte(t,0.5)'[vbtn]`
    );
    capas.push(
      `[vbtn]drawtext=fontfile='${FONT_BOLD}':text='¡SUSCRIBETE!':fontsize=${Math.round(anchoOut * 0.081)}:fontcolor=white:` +
      `borderw=5:bordercolor=black@0.8:x=(w-text_w)/2:` +
      `y='${yTexto}+max(0\\,(1-(t-0.5)/0.35))*50':` +
      `alpha='if(lt(t\\,0.5)\\,0\\,min(1\\,(t-0.5)/0.35))':` +
      `enable='gte(t,0.5)'[vtxt1]`
    );
    capas.push(
      `[vtxt1]drawtext=fontfile='${FONT_REG}':text='para mas clips como este':fontsize=${Math.round(anchoOut * 0.0315)}:` +
      `fontcolor=white@0.9:x=(w-text_w)/2:y=${ySub}:` +
      `alpha='if(lt(t\\,0.9)\\,0\\,1)':enable='gte(t,0.9)'[vtxt2]`
    );
    capas.push(
      `[vtxt2]drawtext=fontfile='${FONT_BOLD}':text='SUSCRIBIRSE':fontsize=${Math.round(anchoOut * 0.037)}:fontcolor=white:` +
      `x=(w-text_w)/2:y=${yBoton + Math.round(boxH * 0.28)}:` +
      `alpha='if(lt(t\\,0.7)\\,0\\,1)':enable='gte(t,0.7)'[vtxt3]`
    );

    const entradas = ['-y', '-loop', '1', '-framerate', '30', '-t', String(OUTRO_DUR), '-i', lastFrame];
    let capaFinal = 'vtxt3';
    let mapaAudio;
    if (campanaPng && fs.existsSync(campanaPng)) {
      entradas.push('-loop', '1', '-framerate', '30', '-i', campanaPng);
      const ladoCampana = Math.round(anchoOut * 0.11);
      capas.push(`[1:v]scale=${ladoCampana}:${ladoCampana}[campana]`);
      capas.push(
        `[vtxt3][campana]overlay=x='(W-w)/2+14*sin(2*PI*t*2.2)':y=${yCampana}:` +
        `enable='gte(t,0.5)'[voutro]`
      );
      capaFinal = 'voutro';
      entradas.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo');
      mapaAudio = '2:a';
    } else {
      entradas.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo');
      mapaAudio = '1:a';
    }

    await run('ffmpeg', [
      ...entradas,
      '-filter_complex', capas.join(';'),
      '-map', `[${capaFinal}]`, '-map', mapaAudio,
      '-t', String(OUTRO_DUR),
      '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-threads', String(FFMPEG_THREADS),
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100',
      '-movflags', '+faststart', outroPath
    ]);

    // 3) Pegar clip principal + outro SIN recodificar el video de nuevo —
    // recodificar el clip entero solo para pegarle 3 segundos era un
    // desperdicio de CPU. El video de los dos archivos ya es H.264 a 30fps
    // exacto, asi que copiarlo tal cual (demuxer concat, "-c copy") es
    // perfecto y gratis en CPU. Lo que SI desincronizaba antes era copiar el
    // AUDIO tambien tal cual (cada archivo trae su propio adelanto/retraso
    // de encoder AAC, y pegarlos en crudo los deja mal alineados) — por eso
    // el audio se decodifica y se vuelve a armar aparte con el filtro
        // concat (barato: el audio pesa muy poco al codificar), y al final se
    // juntan el video copiado + el audio ya arreglado en un solo archivo.
    const conAudio = await tieneAudio(outPath);
    const videoOnly = path.join(TMP_DIR, `${id}-outro-video.mp4`);
    const audioFix = path.join(TMP_DIR, `${id}-outro-audio.m4a`);
    const listaPath = path.join(TMP_DIR, `${id}-outro-lista.txt`);

    fs.writeFileSync(listaPath,
      `file '${outPath.replace(/'/g, "'\\''")}'\n` +
      `file '${outroPath.replace(/'/g, "'\\''")}'\n`);
    await run('ffmpeg', [
      '-y', '-f', 'concat', '-safe', '0', '-i', listaPath,
      '-map', '0:v', '-c', 'copy', '-an', videoOnly
    ]);

    if (conAudio) {
      await run('ffmpeg', [
        '-y', '-i', outPath, '-i', outroPath,
        '-filter_complex',
        '[0:a]asetpts=PTS-STARTPTS[a0];[1:a]asetpts=PTS-STARTPTS[a1];[a0][a1]concat=n=2:v=0:a=1[a]',
        '-map', '[a]', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', audioFix
      ]);
      await run('ffmpeg', [
        '-y', '-i', videoOnly, '-i', audioFix,
        '-map', '0:v', '-map', '1:a', '-c', 'copy', '-movflags', '+faststart', finalPath
      ]);
    } else {
      fs.renameSync(videoOnly, finalPath);
    }

    for (const f of [videoOnly, audioFix, listaPath]) {
      try { fs.rmSync(f, { force: true }); } catch {}
    }
    fs.renameSync(finalPath, outPath);
  } catch (e) {
    // El outro es un extra: si falla, el clip principal ya renderizado se
    // deja tal cual en vez de tirar todo el trabajo por la borda.
    console.error(`No se pudo agregar el outro de "Suscribete" (${id}):`, e.message);
  } finally {
    for (const f of [lastFrame, outroPath, finalPath]) {
      try { fs.rmSync(f, { force: true }); } catch {}
    }
  }
}

export async function renderClip({ src, clip, jobId, index, opts }) {
  const id = `${jobId}-${String(index + 1).padStart(2, '0')}`;
  const outFile = `${id}.mp4`;
  const outPath = path.join(OUTPUT_DIR, outFile);
  const dur = Math.max(3, clip.end - clip.start);
  const modo = opts.formato || (opts.vertical === false ? 'horizontal' : 'recorte');

  // El filtro se arma como cadenas separadas por ';' porque el modo desenfoque
  // necesita dividir el video en dos ramas (fondo borroso y frente nitido).
  let cadenas;
  let seguimiento = null;
  let motivoSeguimiento = null;
  if (modo === 'seguimiento') {
    // Vertical 9:16 siguiendo a quien habla. Si no se pudo analizar (sin
    // OpenCV, sin caras, o el video ya era vertical), cae a recorte centrado.
    const intento = await filtroSeguimiento({ src, clip, jobId, index, meta: opts.meta });
    seguimiento = intento?.filtro ? intento : null;
    cadenas = seguimiento
      ? [seguimiento.filtro]
      : ['scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1'];
    if (!seguimiento) motivoSeguimiento = intento?.motivo || 'razon desconocida';
  } else if (modo === 'desenfoque') {
    cadenas = [
      'split=2[bg][fg]',
      '[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=luma_radius=40:luma_power=2[fondo]',
      '[fg]scale=1080:1920:force_original_aspect_ratio=decrease[frente]',
      '[fondo][frente]overlay=(W-w)/2:(H-h)/2,setsar=1'
    ];
  } else if (modo === 'horizontal') {
    cadenas = ['scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1'];
  } else if (modo === 'dividido') {
    // Pantalla dividida vertical: la mitad izquierda del cuadro arriba, la
    // mitad derecha abajo (como el "duo" de TikTok/CapCut), o al reves si
    // opts.divididoOrden = 'der-arriba' (por ejemplo, para poner siempre al
    // que entrevista arriba y al que responde abajo, sea cual sea el lado
    // de la camara en que quedo cada quien).
    //
    // Cada mitad se enfoca por separado con el mismo seguimiento de caras
    // del modo "siguiendo a quien habla" (ver filtroSeguimientoMitad en
    // encuadre.js): en vez de partir el cuadro justo por la mitad a ciegas,
    // sigue y acerca a la persona DENTRO de esa mitad. Si no hay OpenCV
    // instalado, o esa mitad en particular no tiene una cara confiable, esa
    // mitad especifica cae sola al recorte estatico de siempre — la otra
    // mitad puede seguir usando seguimiento sin problema.
    const derArriba = opts.divididoOrden === 'der-arriba';
    const salidaMitad = { w: 1080, h: 960 };
    const [segIzq, segDer] = await Promise.all([
      filtroSeguimientoMitad({ src, clip, jobId, index, meta: opts.meta, mitad: 'izq', salida: salidaMitad }),
      filtroSeguimientoMitad({ src, clip, jobId, index, meta: opts.meta, mitad: 'der', salida: salidaMitad }),
    ]);
    const filtroEstaticoIzq = 'crop=iw/2:ih:0:0,scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960,setsar=1';
    const filtroEstaticoDer = 'crop=iw/2:ih:iw/2:0,scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960,setsar=1';
    cadenas = [
      'split=2[izq][der]',
      `[izq]${segIzq?.filtro || filtroEstaticoIzq}[a]`,
      `[der]${segDer?.filtro || filtroEstaticoDer}[b]`,
      derArriba ? '[b][a]vstack=inputs=2,setsar=1' : '[a][b]vstack=inputs=2,setsar=1'
    ];
  } else {
    cadenas = ['scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1'];
  }

  // ---------------------------------------------------------------------
  // El grafo se monta por capas, en este orden:
  //   formato -> subtitulos -> emojis
  // ---------------------------------------------------------------------
  let siguienteEntrada = 1;          // 0 es el video original
  const entradasExtra = [];
  const etiquetas = [];
  const capas = [];
  let etiquetaActual = null;

  // --- subtitulos, titulo y marca de agua ----------------------------------
  const wantSubs = opts.subtitles !== false && clip.segments?.length;

  // Si se pidio traducir y el video no esta ya en español, se arma una copia
  // de los segmentos con el texto en español para MOSTRAR — la seleccion de
  // momentos y los emojis (mas arriba/abajo) siguen usando clip.segments tal
  // cual, en el idioma original, sin tocar.
  let segmentosParaMostrar = clip.segments;
  let motivoTraduccion = null;
  if (wantSubs && opts.traducirSubs) {
    if (!opts.idiomaOrigen) {
      motivoTraduccion = 'no se detecto el idioma de origen (hace falta faster-whisper para eso)';
    } else if (opts.idiomaOrigen === 'es') {
      // Ya esta en español: no hay nada que traducir.
    } else {
      const { textos, error } = await traducirTextos(
        clip.segments.map(s => s.text || ''), opts.idiomaOrigen, id
      );
      if (textos) {
        segmentosParaMostrar = clip.segments.map((s, i) => ({
          start: s.start, end: s.end, text: textos[i] ?? s.text
          // Sin "words" a proposito: el orden/cantidad de palabras cambia al
          // traducir, asi que usa el reparto de tiempo parejo de buildAss en
          // vez de intentar calzar marcas de tiempo que ya no corresponden.
        }));
      } else {
        motivoTraduccion = error || 'no se pudo traducir';
      }
    }
  }

  let etiquetaSubs = etiquetaActual;
  if (wantSubs || opts.watermark || opts.titulo) {
    const assName = `${id}.ass`;
    fs.writeFileSync(path.join(TMP_DIR, assName), buildAss(
      wantSubs ? segmentosParaMostrar : [],
      clip.start,
      {
        watermark: opts.watermark ? (opts.watermarkText || 'ClipIA') : null,
        duration: dur + 2,
        estilo: opts.subEstilo === 'caja' ? 'caja' : 'contorno',
        titulo: opts.titulo ? clip.title : null
      }
    ));
    if (etiquetaActual) {
      capas.push(`[${etiquetaActual}]subtitles=${assName}[vsub]`);
      etiquetaSubs = 'vsub';
    } else {
      // Sin capas previas, los subtitulos se pegan al final del formato.
      cadenas[cadenas.length - 1] += `,subtitles=${assName}`;
    }
  }

  // --- emojis --------------------------------------------------------------
  // No pueden ir dentro del .ass: libass los dibuja en blanco, sin color.
  let emojisPuestos = 0;
  if (opts.emojis && wantSubs) {
    const plan = planificar(clip.segments, clip.start);
    const png = await rasterizar(plan, jobId);
    const utiles = png ? plan.filter(p => png.archivos[p.emoji]) : [];
    if (utiles.length) {
      const base = etiquetaSubs || 'vfmt';
      const f = filtrosOverlay(utiles, png.archivos, { entrada: base });
      f.inputs.forEach((a, i) => {
        entradasExtra.push(a);
        etiquetas.push(`[${siguienteEntrada + i}:v]null[emo${i}]`);
      });
      siguienteEntrada += f.inputs.length;
      capas.push(...f.cadenas);
      etiquetaSubs = f.salida;
      emojisPuestos = f.inputs.length;
    }
  }

  const argsComunes = [
    '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-threads', String(FFMPEG_THREADS),
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100',
    '-movflags', '+faststart', outPath
  ];

  if (capas.length) {
    // -t va ANTES de -i: detras, ffmpeg se lo aplicaria a la siguiente entrada
    // (el emoji) y el clip seguiria de largo hasta el final del video.
    const entradas = ['-y', '-ss', String(clip.start.toFixed(2)), '-t', String(dur.toFixed(2)), '-i', src];
    entradasExtra.forEach(f => {
      if (typeof f === 'string') { entradas.push('-i', f); return; }
      if (f.loop) entradas.push('-loop', '1', '-framerate', String(f.framerate || 30));
      entradas.push('-i', f.file);
    });
    // El modo desenfoque parte el video en dos ramas, asi que `cadenas` puede
    // traer varios eslabones: [0:v] al primero y la etiqueta al ultimo.
    const ramas = cadenas.slice();
    ramas[0] = `[0:v]${ramas[0]}`;
    ramas[ramas.length - 1] = `${ramas[ramas.length - 1]}[vfmt]`;
    const grafo = [...ramas, ...etiquetas, ...capas].join(';');
    await run('ffmpeg', [
      ...entradas,
      '-filter_complex', grafo,
      '-map', `[${etiquetaSubs}]`, '-map', '0:a?',
      ...argsComunes
    ], { cwd: TMP_DIR });
  } else {
    await run('ffmpeg', [
      '-y', '-ss', String(clip.start.toFixed(2)), '-i', src, '-t', String(dur.toFixed(2)),
      '-vf', cadenas.join(';'),
      ...argsComunes
    ], { cwd: TMP_DIR });
  }

  if (opts.outroSuscribete) {
    await agregarOutroSuscribete(outPath, { modo, id });
  }

  const thumbFile = `${id}.jpg`;
  await run('ffmpeg', ['-y', '-ss', '1', '-i', outPath, '-frames:v', '1', '-vf', 'scale=360:-1',
    path.join(OUTPUT_DIR, thumbFile)]).catch(() => {});

  return { id, file: outFile, thumb: thumbFile, seguimiento, motivoSeguimiento, motivoTraduccion,
           emojis: emojisPuestos };
}


export function cleanupTmp(jobId) {
  try {
    for (const f of fs.readdirSync(TMP_DIR)) {
      if (f.startsWith(jobId)) fs.rmSync(path.join(TMP_DIR, f), { force: true, recursive: true });
    }
  } catch { /* sin drama */ }
}

export { soportaSeguimiento, soportaEmojis };

export function cpuInfo() {
  return { cores: os.cpus().length, load: os.loadavg()[0].toFixed(2) };
}
