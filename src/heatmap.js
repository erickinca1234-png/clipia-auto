// ---------------------------------------------------------------------------
// HEATMAP DE "MAS REPETIDO" DE YOUTUBE
// ---------------------------------------------------------------------------
// YouTube calcula, para cada video publico con suficientes vistas, una franja
// de calor debajo de la barra de progreso: que tanto la gente rebobina y se
// vuelve a quedar viendo cada tramo del video. Es la funcion "Momentos mas
// repetidos" que se ve en el reproductor. Eso es, literalmente, "las partes
// mas vistas del video" medido con espectadores reales — no adivinado por
// texto, como hacia seleccion.js hasta ahora.
//
// yt-dlp ya trae ese dato dentro del JSON de info del video (--dump-single-json),
// bajo la clave "heatmap": una lista de tramos {start_time, end_time, value}
// con value entre 0 y 1 (1 = el tramo mas repetido de ESE video en concreto).
//
// No todos los videos lo tienen: hace falta que sea publico, de un canal con
// historial y con vistas suficientes para que YouTube lo calcule. Cuando no
// esta, las funciones de aqui devuelven null o [] — nunca lanzan error — y el
// resto del sistema sigue funcionando exactamente como antes, solo con la
// transcripcion.
//
// Este archivo es puro: no toca disco ni red. Quien llama a yt-dlp y consigue
// el JSON (con la misma logica de cookies/reintentos que ya usa la descarga
// del video) es pipeline.js, en la funcion fetchHeatmap.

/**
 * A partir del JSON que entrega `yt-dlp --dump-single-json`, saca el heatmap
 * de repeticion si el video lo trae.
 * @param {any} info - el objeto ya parseado (JSON.parse del stdout de yt-dlp)
 * @returns {{start:number, end:number, value:number}[]} vacio si no hay heatmap
 */
export function heatmapDesdeInfo(info) {
  const crudo = Array.isArray(info?.heatmap) ? info.heatmap : [];
  if (!crudo.length) return [];
  return crudo
    .map(h => ({
      start: Number(h.start_time),
      end: Number(h.end_time),
      value: Number(h.value)
    }))
    .filter(h => Number.isFinite(h.start) && Number.isFinite(h.end) &&
                 Number.isFinite(h.value) && h.end > h.start)
    .sort((a, b) => a.start - b.start);
}

// Cuanto se solapan un tramo del heatmap y el rango [desde, hasta).
const solapa = (h, desde, hasta) => Math.max(0, Math.min(h.end, hasta) - Math.max(h.start, desde));

/**
 * Promedio de repeticion dentro de [desde, hasta), ponderado por cuanto de
 * cada tramo del heatmap cae dentro del rango. Sirve para juzgar el clip
 * completo.
 * @returns {number|null} null si no hay heatmap o no hay solape
 */
export function promedioEnRango(heatmap, desde, hasta) {
  if (!heatmap?.length || hasta <= desde) return null;
  let suma = 0, peso = 0;
  for (const h of heatmap) {
    const s = solapa(h, desde, hasta);
    if (s > 0) { suma += h.value * s; peso += s; }
  }
  return peso > 0 ? suma / peso : null;
}

/**
 * El valor mas alto que toca el rango [desde, hasta). Sirve para no diluir
 * un pico angosto y muy marcado dentro de una ventana larga: un clip de 50s
 * que contiene 4s de un pico altísimo merece credito por eso, aunque el
 * promedio del resto del clip sea bajo.
 * @returns {number|null}
 */
export function maximoEnRango(heatmap, desde, hasta) {
  if (!heatmap?.length || hasta <= desde) return null;
  let max = null;
  for (const h of heatmap) {
    if (solapa(h, desde, hasta) > 0) max = max == null ? h.value : Math.max(max, h.value);
  }
  return max;
}

/**
 * El tramo donde mas se repite todo el video. Util para logs o para mostrarle
 * al usuario "el minuto mas visto fue el 3:12", si mas adelante se quiere
 * exponer en el panel.
 */
export function picoMaximo(heatmap) {
  if (!heatmap?.length) return null;
  return heatmap.reduce((mejor, h) => (h.value > (mejor?.value ?? -1) ? h : mejor), null);
}
