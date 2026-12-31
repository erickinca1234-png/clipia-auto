// Los mejores momentos, con la duracion EXACTA que pidio el usuario.
// Primero se buscan ideas completas que ya midan eso. Si el rango es muy cerrado
// (59 a 60 s) casi nunca hay: entonces se toma la mejor idea mas corta y se
// alarga con lo que sigue hasta llegar a la duracion pedida.
import { pickWindows } from './seleccion.js';

export function momentos(segments, { min, max, maxClips, totalDuration, heatmap }) {
  const base = { totalDuration, heatmap, maxClips };
  const elegidos = [];
  const libre = c => !elegidos.some(x => c.start < x.end && c.end > x.start);
  const meter = c => {
    const w = ajustar(c, segments, min, max, totalDuration);
    if (w && libre(w) && elegidos.length < maxClips) elegidos.push(w);
  };
  const porNota = l => l.sort((a, b) => b.score - a.score);
  porNota(pickWindows(segments, { ...base, minLen: min, maxLen: max })).forEach(meter);
  for (const parte of [0.7, 0.4, 0.15]) {
    if (elegidos.length >= maxClips) break;
    porNota(pickWindows(segments, { ...base, maxClips: maxClips * 3, minLen: Math.max(3, min * parte), maxLen: max })).forEach(meter);
  }
  return elegidos;
}

function ajustar(c, segments, min, max, total) {
  if (total && total < min) return null;
  let { start, end } = c;
  if (end - start > max) end = start + max; // el aire del final no puede pasarse de lo pedido
  if (end - start < min) {
    // Entre lo permitido, se corta donde termine una frase; si no hay, justo al maximo.
    const cierre = segments.map(s => s.end + 0.15).filter(t => t >= start + min && t <= start + max).pop();
    end = cierre || start + max;
    if (total && end > total) { end = total; start = Math.min(start, Math.max(0, end - min)); }
  }
  if (start === c.start && end === c.end) return c;
  const dentro = segments.filter(s => s.end > start && s.start < end);
  return { ...c, start, end, text: dentro.map(s => s.text).filter(Boolean).join(' ').trim() || c.text, segments: dentro.map(s => ({ start: s.start, end: s.end, text: s.text, words: s.words })) };
}
