// ---------------------------------------------------------------------------
// SELECCION DE MOMENTOS
// ---------------------------------------------------------------------------
// El problema del motor anterior era que podia empezar un clip en CUALQUIER
// segmento de Whisper. Whisper corta por pausas de respiracion, no por ideas,
// asi que la mitad de los clips arrancaban a media frase.
//
// Aqui se hace al reves: primero se reconstruyen las "unidades de idea" (una
// frase completa), y un clip SOLO puede empezar donde empieza una idea y SOLO
// puede terminar donde una idea se cierra. Despues se puntua, dando mucho mas
// peso a los primeros segundos, que son los que deciden si alguien se queda.
//
// NOVEDAD — audiencia real de YouTube: cuando el video viene de una URL de
// YouTube, pipeline.js consigue con yt-dlp el heatmap de "mas repetido" (ver
// heatmap.js) y lo pasa aqui en pickWindows({ heatmap }). Ese dato es
// EXACTAMENTE "las partes mas vistas del video", medido con espectadores
// reales, asi que pesa mas que cualquier señal de texto (ver PESOS.repeticionReal
// mas abajo). El texto sigue decidiendo DONDE cortar (que el clip abra y
// cierre una idea completa), pero QUE tramo del video vale la pena ahora lo
// dice primero la gente que ya lo vio. Si no hay heatmap (archivo subido,
// video privado, pocas vistas), este puntaje queda en 0 para todos los
// candidatos por igual y el resultado es identico al de antes.

import { promedioEnRango, maximoEnRango } from './heatmap.js';

export const PAUSA_IDEA = 0.55;      // silencio que separa dos ideas
export const PAUSA_RESPIRO = 0.32;   // silencio minimo para considerar "arranque limpio"

function norm(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Palabras que NO pueden abrir un clip: dependen de algo que se dijo antes.
// Si un clip empieza en "...y entonces el tipo me dijo", el espectador esta
// perdido desde el segundo cero.
const CONTINUACION = [
  'y', 'e', 'o', 'u', 'pero', 'porque', 'pues', 'entonces', 'asi que', 'o sea',
  'ademas', 'tambien', 'tampoco', 'sino', 'aunque', 'mientras', 'ya que',
  'por eso', 'por lo tanto', 'de hecho', 'es decir', 'incluso', 'luego',
  'despues', 'total que', 'bueno', 'digamos', 'and', 'but', 'so', 'because',
  'then', 'also', 'however', 'anyway'
];

// Pronombres y adverbios que apuntan a algo ya mencionado. Abrir con esto deja
// al clip sin sujeto: "eso fue lo que paso" -> ¿que fue?
const SIN_REFERENTE = [
  'eso', 'esto', 'ese', 'esa', 'esos', 'esas', 'aquello', 'aquel',
  'el', 'ella', 'ellos', 'ellas', 'le', 'les', 'lo', 'la', 'ahi', 'alli',
  'asi', 'dicho', 'ambos', 'that', 'this', 'it', 'they', 'there'
];

// Basura de intro y de cierre de canal. Nunca es un buen clip.
const RELLENO_CANAL = [
  'hola a todos', 'hola que tal', 'bienvenidos', 'bienvenido a', 'buenas',
  'suscribete', 'suscribanse', 'dale like', 'dejame un like', 'comenta abajo',
  'activa la campanita', 'antes de empezar', 'en el video de hoy',
  'nos vemos en el proximo', 'hasta la proxima', 'gracias por ver',
  'welcome back', 'subscribe', 'like and subscribe', 'smash that like',
  'in today s video', 'before we start', 'thanks for watching'
];

const GANCHOS = [
  'nadie te dice', 'la verdad es', 'lo que nadie', 'te voy a contar', 'escucha esto',
  'presta atencion', 'esto cambio', 'el error', 'el secreto', 'la clave', 'imagina',
  'nunca', 'jamas', 'increible', 'no vas a creer', 'lo peor', 'lo mejor',
  'resulta que', 'aqui esta', 'el problema', 'la razon', 'descubri', 'me di cuenta',
  'en realidad', 'la mayoria', 'la gente cree', 'esto es lo que', 'de repente',
  'lo mas loco', 'te explico', 'el truco', 'la trampa', 'nadie sabe', 'te apuesto',
  'never', 'the truth', 'nobody tells', 'here is why', 'the secret', 'imagine',
  'what if', 'the problem', 'i realized', 'most people', 'this changed'
];

const EMOCION = [
  'increible', 'brutal', 'terrible', 'gigante', 'historico', 'peligroso',
  'sorprendente', 'impactante', 'grave', 'urgente', 'millones', 'muerte',
  'guerra', 'amor', 'miedo', 'dinero', 'exito', 'fracaso', 'crisis', 'record',
  'crazy', 'insane', 'huge', 'shocking', 'dangerous'
];

const MULETILLAS = ['eh', 'este', 'mmm', 'o sea', 'digamos', 'um', 'uh', 'like'];

// Los ganchos de verdad no son solo frases hechas: son FORMAS de decir las
// cosas. Una confesion con cifra ("yo perdi tres mil dolares") engancha mas que
// cualquier "escucha esto", y no aparece en ninguna lista de frases.
const GANCHOS_PATRON = [
  // Confesion personal con numero: perdi / gane / me costo / pase de ... 3000
  /\b(perd[ií]|gan[éeè]|me cost[óo]|invert[ií]|pas[ée] de|termin[ée])\b[^.]{0,60}?(\d|mil|millon)/,
  // Reencuadre: "no es X, es Y" — desmonta lo que el espectador creia
  /\bno es\b[^.]{0,50}?,?\s*\bes\b/,
  /\bno (por|porque)\b[^.]{0,40}?,\s*(eso|es)\b/,
  // Contraste que promete giro
  /\b(y aun as[ií]|aun as[ií]|sin embargo|lo curioso es|lo raro es|y resulta)\b/,
  // Contrario a la creencia general
  /\b(la mayor[ií]a|casi nadie|todo el mundo|nadie) (de la gente )?(cree|piensa|sabe|habla|dice)\b/,
  // Instruccion directa al espectador
  /\b(lo primero que|si (est[áa]s|quieres|haces)|deja de|nunca (hagas|pongas))\b/,
  // Consecuencia dramatica
  /\b(se (fue|va) a cero|lo perd[ií] todo|termin[ée] en rojo|qued[ée] sin)\b/
];

function ganchosPatron(texto) {
  let n = 0;
  for (const re of GANCHOS_PATRON) if (re.test(texto)) n++;
  return n;
}

const CIERRA_FRASE = /[.!?…]["'”’)]?\s*$/;

function empiezaCon(texto, lista) {
  const t = norm(texto).replace(/^[^a-z0-9¿¡]+/, '');
  return lista.some(p => t === p || t.startsWith(p + ' '));
}

// ---------------------------------------------------------------------------
// 1. Reconstruir unidades de idea
// ---------------------------------------------------------------------------
// Con marcas por palabra (faster-whisper) se corta por puntuacion Y por pausa
// real, que es lo mas fiel. Sin ellas se cae a los segmentos tal cual vienen.
export function construirUnidades(segments) {
  const conPalabras = segments.some(s => Array.isArray(s.words) && s.words.length);
  const unidades = [];

  if (conPalabras) {
    let actual = null;
    let ultimaFin = null;
    for (const seg of segments) {
      const palabras = Array.isArray(seg.words) && seg.words.length
        ? seg.words
        : [{ start: seg.start, end: seg.end, text: seg.text || '' }];
      for (const w of palabras) {
        if (!w.text) continue;
        const hueco = ultimaFin == null ? 99 : w.start - ultimaFin;
        const cerrar = actual && (hueco >= PAUSA_IDEA || CIERRA_FRASE.test(actual.text));
        if (!actual || cerrar) {
          if (actual) unidades.push(actual);
          actual = { start: w.start, end: w.end, text: w.text, words: [w], pausaAntes: hueco };
        } else {
          actual.text += ' ' + w.text;
          actual.end = w.end;
          actual.words.push(w);
        }
        ultimaFin = w.end;
      }
    }
    if (actual) unidades.push(actual);
  } else {
    for (const seg of segments) {
      const previa = unidades[unidades.length - 1];
      unidades.push({
        start: seg.start,
        end: seg.end,
        text: (seg.text || '').trim(),
        words: seg.words || [],
        pausaAntes: previa ? seg.start - previa.end : 99
      });
    }
  }

  // Cada unidad necesita saber si cierra frase y cuanto silencio la sigue.
  for (let i = 0; i < unidades.length; i++) {
    const u = unidades[i];
    u.terminaFrase = CIERRA_FRASE.test(u.text);
    u.pausaDespues = unidades[i + 1] ? unidades[i + 1].start - u.end : 99;
    u.palabras = u.text.split(/\s+/).filter(Boolean).length;
  }
  return unidades.filter(u => u.end > u.start && u.text.trim());
}

// ---------------------------------------------------------------------------
// 2. Reglas de corte
// ---------------------------------------------------------------------------
export function esArranqueLimpio(unidades, i) {
  const u = unidades[i];
  const previa = unidades[i - 1];
  // Tiene que haber una frontera real antes: silencio, fin de frase, o el
  // principio del video.
  const frontera = !previa || previa.terminaFrase || u.pausaAntes >= PAUSA_RESPIRO;
  if (!frontera) return false;
  // Y no puede arrancar colgado de lo anterior.
  if (empiezaCon(u.text, CONTINUACION)) return false;
  return true;
}

export function esCierreLimpio(unidades, j) {
  const u = unidades[j];
  return u.terminaFrase || u.pausaDespues >= 0.7 || j === unidades.length - 1;
}

// ---------------------------------------------------------------------------
// 3. Puntuacion
// ---------------------------------------------------------------------------
// Cada rasgo se mide por separado y se normaliza a 0..1; el puntaje final es
// una suma ponderada. Asi se puede ver POR QUE gano un clip y ajustar un peso
// sin romper los demas.
//
// El cambio grande respecto a la version anterior: la duracion ya no suma. Antes
// un clip largo acumulaba mas coincidencias de gancho y por eso siempre ganaban
// los de 50 segundos, aunque el momento bueno estuviera enterrado en el medio.
//
// repeticionReal es el rasgo mas nuevo y el de mayor peso: no sale del texto,
// sale del heatmap real de YouTube (ver arriba). Cuando no hay heatmap vale 0
// para todos, asi que no cambia nada del comportamiento anterior.

export const PESOS = {
  repeticionReal: 4.6,  // audiencia real de YouTube — el rasgo mas fuerte cuando existe
  ganchoEntrada: 3.4,   // lo que decide si se quedan en los primeros segundos
  preguntaEntrada: 1.6,
  emocion: 1.2,
  concrecion: 1.3,      // cifras y datos verificables
  densidad: 1.4,        // habla sin huecos muertos
  variedad: 1.0,        // no repetir las mismas palabras
  cierre: 1.8,          // termina la idea
  autonomia: 2.2,       // se entiende sin el resto del video
  formato: 1.0          // duracion comoda para vertical
};

// Palabras vacias: no dicen nada del tema, estorban al comparar dos clips.
const VACIAS = new Set(`de la que el en y a los se del las un por con no una su para es al lo como mas
pero sus le ya o este si porque esta entre cuando muy sin sobre tambien me hasta hay donde quien desde
todo nos durante todos uno les ni contra otros ese eso ante ellos e esto mi antes algunos que unos yo
otro otras otra tanto esa estos mucho quienes nada muchos cual sea poco ella estar haber estas estaba
estamos algunas algo nosotros mi mis tu te ti tus ellas nosotras vosotros vosotras os mio mia son fue
ser soy eres somos era eran the a of and to in is it you that was for on are as with his they be at`
  .split(/\s+/).filter(Boolean));

function contenido(texto) {
  return norm(texto).replace(/[^a-z0-9ñ\s]/g, ' ').split(/\s+/)
    .filter(w => w.length > 2 && !VACIAS.has(w));
}

const sat = (x, tope) => Math.min(1, Math.max(0, x / tope));

export function puntuar(texto, { unidadInicio, unidadFin, duracion, posicionRelativa, minLen, maxLen, repeticion }) {
  const t = norm(texto);
  const palabras = t.split(/\s+/).filter(Boolean);
  if (palabras.length < 12) return { total: -99, motivos: ['muy corto'], partes: {} };

  const entrada = palabras.slice(0, 15).join(' ');
  const entradaOriginal = texto.split(/\s+/).slice(0, 15).join(' ');
  const p = {};

  // --- Audiencia real de YouTube --------------------------------------------
  // repeticion llega ya calculada desde pickWindows (promedio + pico del
  // heatmap dentro de este rango). Si el video no trae heatmap, repeticion es
  // null y este rasgo no suma ni resta nada.
  p.repeticionReal = repeticion == null ? 0 : Math.min(1, Math.max(0, repeticion));

  // --- Entrada: los primeros segundos valen por todo el resto ---------------
  let ganchos = 0;
  for (const g of GANCHOS) if (entrada.includes(norm(g))) ganchos++;
  ganchos += ganchosPatron(entrada);
  // Un gancho tardio cuenta, pero mucho menos: el momento bueno deberia estar
  // al principio del clip, no en el segundo 30.
  let ganchosTarde = 0;
  for (const g of GANCHOS) if (!entrada.includes(norm(g)) && t.includes(norm(g))) ganchosTarde++;
  ganchosTarde += Math.max(0, ganchosPatron(t) - ganchosPatron(entrada));
  p.ganchoEntrada = sat(ganchos + ganchosTarde * 0.25, 2);

  p.preguntaEntrada = /[?¿]/.test(entradaOriginal) ? 1 : sat((texto.match(/[?¿]/g) || []).length * 0.3, 1);

  // --- Cuerpo --------------------------------------------------------------
  let emo = 0;
  for (const e of EMOCION) if (t.includes(e)) emo++;
  p.emocion = sat(emo, 3);

  const cifras = (texto.match(/\d[\d.,]*/g) || []).length;
  const magnitudes = (t.match(/\b(mil|millones|por ciento|porciento|dolares|pesos|anos|veces)\b/g) || []).length;
  p.concrecion = sat(cifras + magnitudes, 4);

  const ritmo = palabras.length / Math.max(duracion, 1);   // palabras por segundo
  p.densidad = ritmo < 1.3 ? 0 : sat(ritmo - 1.3, 1.1);

  let muletillas = 0;
  for (const m of MULETILLAS) muletillas += t.split(' ' + m + ' ').length - 1;
  const unicas = new Set(palabras).size / palabras.length;
  p.variedad = Math.max(0, sat(unicas, 0.75) - sat(muletillas, 8));

  // --- Cierre --------------------------------------------------------------
  p.cierre = unidadFin.terminaFrase ? 1 : 0.15;

  // --- Autonomia: ¿se entiende este clip solo? ------------------------------
  let autonomia = 1;
  if (empiezaCon(unidadInicio.text, SIN_REFERENTE)) autonomia -= 0.55;
  for (const r of RELLENO_CANAL) if (t.includes(norm(r))) { autonomia -= 0.8; break; }
  if (posicionRelativa < 0.04) autonomia -= 0.35;     // presentacion
  if (posicionRelativa > 0.94) autonomia -= 0.35;     // despedida
  p.autonomia = Math.max(0, autonomia);

  // --- Formato: duracion comoda --------------------------------------------
  // Lo ideal esta en el primer tercio del rango pedido, no en el tope. Un clip
  // de 28 s bien cerrado rinde mas que uno de 50 s que se va por las ramas.
  const ideal = minLen + (maxLen - minLen) * 0.35;
  p.formato = Math.max(0, 1 - Math.abs(duracion - ideal) / Math.max(maxLen - minLen, 1));

  let total = 0;
  for (const k of Object.keys(PESOS)) total += (p[k] || 0) * PESOS[k];

  // Motivos legibles: los dos rasgos que mas aportaron.
  const ETIQUETA = {
    repeticionReal: 'la gente en YouTube ya repitió esta parte',
    ganchoEntrada: 'abre con gancho', preguntaEntrada: 'abre con pregunta',
    emocion: 'lenguaje con carga', concrecion: 'da cifras concretas',
    densidad: 'habla sin huecos', variedad: 'no se repite',
    cierre: 'cierra la idea', autonomia: 'se entiende solo', formato: 'duración justa'
  };
  const motivos = Object.keys(PESOS)
    .map(k => ({ k, v: (p[k] || 0) * PESOS[k] }))
    .sort((a, b) => b.v - a.v).slice(0, 2)
    .filter(x => x.v > 0.6).map(x => ETIQUETA[x.k]);
  if (!unidadFin.terminaFrase) motivos.push('queda abierto');

  return { total, motivos, partes: p };
}

// Sin transcripcion solo hay ritmo de voz (y, si existe, el heatmap real).
function puntuarActividad(unidades, duracion, repeticion) {
  const habla = unidades.reduce((a, u) => a + (u.end - u.start), 0);
  const base = (habla / Math.max(duracion, 1)) * 7 + Math.min(unidades.length / 3, 2.5);
  const boost = repeticion == null ? 0 : Math.min(1, Math.max(0, repeticion)) * 6;
  const motivos = repeticion != null && repeticion > 0.4
    ? ['ritmo de audio', 'la gente en YouTube ya repitió esta parte']
    : ['ritmo de audio'];
  return { total: base + boost, motivos, partes: {} };
}

// ---------------------------------------------------------------------------
// 4. Parecido entre clips
// ---------------------------------------------------------------------------
// Dos clips pueden no solaparse ni un segundo y aun asi contar LA MISMA historia
// con otras palabras. Se comparan por pares de palabras de contenido: es lo que
// distingue "misma idea" de "mismo tema".
export function parecido(textoA, textoB) {
  const pares = txt => {
    const w = contenido(txt);
    const s = new Set(w);
    for (let i = 0; i < w.length - 1; i++) s.add(w[i] + ' ' + w[i + 1]);
    return s;
  };
  const A = pares(textoA), B = pares(textoB);
  if (!A.size || !B.size) return 0;
  let comunes = 0;
  for (const x of A) if (B.has(x)) comunes++;
  return comunes / Math.min(A.size, B.size);
}

// ---------------------------------------------------------------------------
// 5. Armar y elegir
// ---------------------------------------------------------------------------
export const SEPARACION_CLIPS = 3;     // separacion en la vuelta de diversidad
export const SEPARACION_RELLENO = 0;   // en relleno basta con que no se solapen
export const PARECIDO_MAX = 0.42;    // por encima de esto, es el mismo clip contado igual

// heatmap: opcional, [{start, end, value}] — lo entrega pipeline.js cuando el
// origen es una URL de YouTube (ver fetchHeatmap en pipeline.js). Si se omite
// o viene vacio, pickWindows se comporta exactamente igual que antes.
export function pickWindows(segments, { minLen = 22, maxLen = 58, maxClips = 6, totalDuration = 0, heatmap = [] } = {}) {
  if (!segments?.length) return [];
  const unidades = construirUnidades(segments);
  if (!unidades.length) return [];
  const hayTexto = unidades.some(u => /[a-zA-ZáéíóúñÁÉÍÓÚÑ]{3}/.test(u.text));
  const total = totalDuration || unidades[unidades.length - 1].end;
  const hayHeatmap = Array.isArray(heatmap) && heatmap.length > 0;

  // Repeticion real de YouTube para el rango [desde, hasta): mezcla el
  // promedio del tramo (para no premiar un clip largo con un segundo bueno
  // perdido en medio de relleno) con el pico maximo que toca (para no diluir
  // un momento muy marcado dentro de una ventana ancha).
  const repeticionDe = (desde, hasta) => {
    if (!hayHeatmap) return null;
    const prom = promedioEnRango(heatmap, desde, hasta);
    const max = maximoEnRango(heatmap, desde, hasta);
    if (prom == null && max == null) return null;
    return 0.55 * (prom ?? 0) + 0.45 * (max ?? 0);
  };

  const candidatos = [];
  for (let i = 0; i < unidades.length; i++) {
    if (!esArranqueLimpio(unidades, i)) continue;
    let texto = '';
    for (let j = i; j < unidades.length; j++) {
      texto += (texto ? ' ' : '') + unidades[j].text;
      const dur = unidades[j].end - unidades[i].start;
      if (dur > maxLen) break;
      if (dur < minLen) continue;
      if (!esCierreLimpio(unidades, j)) continue;

      const trozo = unidades.slice(i, j + 1);
      const repeticion = repeticionDe(unidades[i].start, unidades[j].end);
      const p = hayTexto
        ? puntuar(texto, {
            unidadInicio: unidades[i], unidadFin: unidades[j], duracion: dur,
            posicionRelativa: unidades[i].start / Math.max(total, 1), minLen, maxLen,
            repeticion
          })
        : puntuarActividad(trozo, dur, repeticion);

      const aireIn = Math.min(0.45, Math.max(0.12, (unidades[i].pausaAntes || 0.4) * 0.6));
      const aireOut = Math.min(0.6, Math.max(0.15, (unidades[j].pausaDespues || 0.5) * 0.6));

      candidatos.push({
        start: Math.max(0, unidades[i].start - aireIn),
        end: unidades[j].end + aireOut,
        score: p.total,
        motivos: p.motivos,
        partes: p.partes,
        repeticionYoutube: repeticion,
        text: texto.trim(),
        segments: trozo.map(u => ({ start: u.start, end: u.end, text: u.text, words: u.words }))
      });
      }
  }

  if (!candidatos.length) return [];
  candidatos.sort((a, b) => b.score - a.score);

  const elegidos = [];
  const libre = (c, hueco) => !elegidos.some(x =>
    c.start < x.end + hueco && c.end > x.start - hueco);
  const nuevo = c => !elegidos.some(x => parecido(c.text, x.text) > PARECIDO_MAX);

  // --- Vuelta 1: uno por zona ----------------------------------------------
  // El video se parte en tantas zonas como clips se pidieron. En esta vuelta
  // solo entra un clip por zona, asi los primeros que salen recorren el video
  // entero en vez de amontonarse en el minuto bueno.
  const nZonas = Math.max(1, maxClips);
  const zonaDe = c => Math.min(nZonas - 1, Math.floor(((c.start + c.end) / 2) / Math.max(total, 1) * nZonas));
  const zonasUsadas = new Set();

  for (const c of candidatos) {
    if (elegidos.length >= maxClips) break;
    if (c.score <= 0) break;
    const z = zonaDe(c);
    if (zonasUsadas.has(z) || !libre(c, SEPARACION_CLIPS) || !nuevo(c)) continue;
    zonasUsadas.add(z);
    elegidos.push(c);
  }

  // --- Vuelta 2: rellenar --------------------------------------------------
  // Si un video tiene su mejor material concentrado en un tramo, es legitimo
  // sacar varios clips de ahi. Lo unico que se sigue exigiendo es que no se
  // pisen y que no cuenten la misma historia.
  if (elegidos.length < maxClips) {
    for (const c of candidatos) {
      if (elegidos.length >= maxClips) break;
      if (c.score <= 0) break;
      // Aqui se afloja la separacion: si el material bueno esta concentrado,
      // dos clips seguidos son legitimos mientras cuenten cosas distintas.
      if (!libre(c, SEPARACION_RELLENO) || !nuevo(c)) continue;
      elegidos.push(c);
    }
  }

  return elegidos.sort((a, b) => a.start - b.start);
}
