// ---------------------------------------------------------------------------
// EMOJIS EN LOS SUBTITULOS
// ---------------------------------------------------------------------------
// Meter el emoji dentro del texto del subtitulo NO funciona: libass (el motor
// que usa ffmpeg para los .ass) dibuja la forma del emoji pero en blanco, sin
// color, porque no lee las fuentes de emoji a color. Se ve como una mancha.
//
// Asi que se hace al reves: se rasteriza cada emoji a un PNG con Pillow, que si
// entiende el color, y se pega encima del video como una calcomania sincronizada
// con la palabra que la dispara.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { TMP_DIR } from './config.js';
import { run, findPython } from './pipeline.js';

export const EMOJI_TAM = 150;        // lado del PNG, sobre un lienzo de 1080
export const EMOJI_MAX = 8;          // por clip: mas que esto es ruido visual
export const EMOJI_SEPARACION = 2.2; // segundos minimos entre dos emojis
export const EMOJI_DURACION = 1.6;   // cuanto se queda en pantalla

// El orden importa: gana la primera regla que coincida. Van primero las
// especificas ("stop loss") y al final las genericas ("dinero").
// El texto se compara SIN tildes: en JavaScript, \b junto a una vocal acentuada
// no marca frontera de palabra, asi que /\bperdi\b/ nunca casaba con "perdí".
// Por eso los patrones van sin tilde y la entrada se normaliza antes.
function limpio(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// El orden importa: gana la primera regla que coincida. Van primero las
// especificas y al final las genericas.
export const MAPA = [
  [/\b(perdi|perdio|perdida|perdidas|pierdes?|pierden|quiebra|quebro|rojo|lost|lose|losing|loss|down|crash)\b/, '📉'],
  [/\b(gane|gano|ganancia|ganancias|subio|crecio|rentable|utilidad|profit|gain|gains|grew|growth|up)\b/, '📈'],
  [/\b(dinero|plata|dolar|dolares|pesos|millones|millon|efectivo|cobrar|pagar|precio|money|cash|dollars|million|billion|price|pay)\b/, '💸'],
  [/\b(banco|broker|cuenta|ahorro|ahorros|deposito|inversion|invertir|bank|invest|savings|account)\b/, '🏦'],
  [/\b(tiempo|anos|meses|horas|minutos|dias|tarde|rapido|lento|time|years|months|hours|minutes|days|fast|slow)\b/, '⏰'],
  [/\b(error|errores|falla|fallo|equivoque|problema|cuidado|peligro|riesgo|mistake|wrong|problem|danger|risk|careful)\b/, '⚠️'],
  [/\b(secreto|oculto|silencioso|escondido|nadie sabe|secret|hidden|nobody knows)\b/, '🤫'],
  [/\b(clave|importante|atencion|ojo|escucha|fundamental|regla|key|important|listen|rule)\b/, '🔑'],
  [/\b(idea|entendi|aprendi|cuenta|pensar|cabeza|mente|estrategia|idea|realized|learned|think|mind)\b/, '💡'],
  [/\b(miedo|susto|nervios|ansiedad|estres|dolor|duele|sueno|fear|scared|stress|anxiety|pain|hurts)\b/, '😰'],
  [/\b(loco|brutal|increible|impresionante|tremendo|nunca|jamas|crazy|insane|incredible|amazing|never)\b/, '🤯'],
  [/\b(gente|personas|clientes|equipo|todos|mayoria|nosotros|people|everyone|team|customers|most)\b/, '👥'],
  [/\b(trabajo|trabajar|esfuerzo|disciplina|constancia|hacer|work|working|effort|discipline|hustle)\b/, '💪'],
  [/\b(crecer|crecimiento|escalar|expandir|despegar|exploto|grow|scale|expand|blew up|took off)\b/, '🚀'],
  [/\b(parar|detener|stop|frena|basta|cerrar|cerre|quit|stopped|shut)\b/, '🛑'],
  [/\b(pregunta|porque|como|cual|quien|donde|why|how|what|who|where)\b/, '❓'],
  [/\b(bien|correcto|listo|logre|funciono|sirve|worked|right|done|success)\b/, '✅'],
  [/\b(video|camara|grabar|canal|contenido|clip|camera|filming|content|channel)\b/, '🎬'],
  [/\b(casa|hogar|familia|hijos|esposa|esposo|house|home|family|kids|wife|husband)\b/, '🏠'],
  [/\b(barcos?|yates?|puerto|boats?|yachts?|marina|ocean|sea|water)\b/, '🛥️'],
  [/\b(lujo|ricos?|millonarios?|billonarios?|luxury|rich|billionaires?|millionaires?)\b/, '💎']
];

export function emojiPara(texto) {
  const t = limpio(texto);
  for (const [re, emo] of MAPA) if (re.test(t)) return emo;
  return null;
}

export function planificar(segments, offset, { max = EMOJI_MAX } = {}) {
  const plan = [];
  let ultimo = -99;
  for (const seg of segments) {
    const palabras = Array.isArray(seg.words) && seg.words.length
      ? seg.words
      : [{ start: seg.start, end: seg.end, text: seg.text || '' }];
    for (const w of palabras) {
      if (plan.length >= max) return plan;
      const t = w.start - offset;
      if (t < 0.2 || t - ultimo < EMOJI_SEPARACION) continue;
      const emo = emojiPara(w.text);
      if (!emo) continue;
      plan.push({ t: +t.toFixed(2), emoji: emo });
      ultimo = t;
    }
  }
  return plan;
}

const RASTERIZAR_PY = `
import sys, json, os
try:
    # Windows manda cp1252 por defecto; Node lee la salida como utf-8.
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass
from PIL import Image, ImageFont, ImageDraw

destino, tam = sys.argv[1], int(sys.argv[2])
emojis = json.loads(sys.argv[3])

CANDIDATAS = [
    "/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf",
    "/usr/share/fonts/noto/NotoColorEmoji.ttf",
    "/usr/local/share/fonts/NotoColorEmoji.ttf",
    "C:\\\\Windows\\\\Fonts\\\\seguiemj.ttf",
    "/System/Library/Fonts/Apple Color Emoji.ttc",
]
ruta = next((f for f in CANDIDATAS if os.path.exists(f)), None)
if not ruta:
    print(json.dumps({"error": "sin-fuente-emoji"})); sys.exit(0)

# Noto Color Emoji solo existe en 109 px; se dibuja a ese tamaño y se reescala.
try:
    fuente = ImageFont.truetype(ruta, 109)
except OSError:
    fuente = ImageFont.truetype(ruta, tam)

hechos = {}
for emo in emojis:
    nombre = os.path.join(destino, "emo-" + "-".join(f"{ord(c):x}" for c in emo) + ".png")
    if not os.path.exists(nombre):
        lienzo = Image.new("RGBA", (160, 160), (0, 0, 0, 0))
        d = ImageDraw.Draw(lienzo)
        try:
            d.text((80, 80), emo, font=fuente, embedded_color=True, anchor="mm")
        except Exception:
            d.text((10, 10), emo, font=fuente, embedded_color=True)
        caja = lienzo.getbbox()
        if caja:
            lienzo = lienzo.crop(caja)
        lienzo = lienzo.resize((tam, tam), Image.LANCZOS)
        lienzo.save(nombre)
    hechos[emo] = nombre

print(json.dumps({"archivos": hechos}))
`;

let _soporte = null;

export async function soportaEmojis() {
  if (_soporte !== null) return _soporte;
  const py = await findPython();
  if (!py) { _soporte = false; return _soporte; }
  try {
    await run(py, ['-c', 'from PIL import Image, ImageFont, ImageDraw']);
    _soporte = true;
  } catch { _soporte = false; }
  return _soporte;
}

export function _reiniciarSoporte() { _soporte = null; }

// Convierte el plan en archivos PNG listos para pegar.
export async function rasterizar(plan, jobId) {
  if (!plan.length) return null;
  if (!await soportaEmojis()) return null;
  const py = await findPython();
  const carpeta = path.join(TMP_DIR, `${jobId}-emo`);
  fs.mkdirSync(carpeta, { recursive: true });
  const script = path.join(TMP_DIR, 'emoji.py');
  fs.writeFileSync(script, RASTERIZAR_PY);
  const unicos = [...new Set(plan.map(p => p.emoji))];
  try {
    const { out } = await run(py, [script, carpeta, String(EMOJI_TAM), JSON.stringify(unicos)]);
    const data = JSON.parse(out.trim().split('\n').pop());
    if (data.error || !data.archivos) return null;
    return { carpeta, archivos: data.archivos };
  } catch { return null; }
}

// Arma los trozos de filtro de ffmpeg. Devuelve las entradas extra (-i) y las
// cadenas de overlay que se enganchan al final del grafo de video.
export function filtrosOverlay(plan, archivos, { entrada = 'vsub', altura = 1920 } = {}) {
  const inputs = [];
  const cadenas = [];
  let anterior = entrada;

  plan.forEach((p, i) => {
    const archivo = archivos[p.emoji];
    if (!archivo) return;
    const idx = inputs.length;
    inputs.push(archivo);
    const salida = `v${i}`;
    // Justo encima del bloque de subtitulos, centrado.
    const y = Math.round(altura - 300 - EMOJI_TAM - 130);
    cadenas.push(
      `[${anterior}][emo${idx}]overlay=x=(W-w)/2:y=${y}:` +
      `enable='between(t,${p.t.toFixed(2)},${(p.t + EMOJI_DURACION).toFixed(2)})'[${salida}]`
    );
    anterior = salida;
  });

  return { inputs, cadenas, salida: anterior };
}
