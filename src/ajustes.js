// Cambios de opciones desde la pantalla. Solo se aceptan estos campos y rangos.
import path from 'node:path';
import { ROOT, leerJson, guardarJson } from './config.js';

const ARCHIVO = path.join(ROOT, 'config.json');
const num = (v, min, max, n) => { const x = Number(v); if (!Number.isFinite(x) || x < min || x > max) throw new Error(`${n} debe estar entre ${min} y ${max}.`); return x; };
const una = (v, ops, n) => { if (!ops.includes(v)) throw new Error(`${n} no es válido.`); return v; };

export function cambiarAjustes(a) {
  if (!a || typeof a !== 'object') throw new Error('No llegaron las opciones.');
  const c = leerJson(ARCHIVO, {});
  // Cualquier duracion que admite un Short. Si vienen al reves, se acomodan solas.
  const [min, max] = [num(a.min, 5, 180, 'La duración mínima'), num(a.max, 5, 180, 'La duración máxima')].sort((x, y) => x - y);
  const horarios = [...new Set((Array.isArray(a.horarios) ? a.horarios : []).map(h => String(h).trim()).filter(Boolean))].sort();
  if (!horarios.length || horarios.length > 12 || horarios.some(h => !/^([01]\d|2[0-3]):[0-5]\d$/.test(h))) throw new Error('Pon entre 1 y 12 horas de publicación, con formato 18:30.');
  guardarJson(ARCHIVO, {
    ...c, horarios, duracionClip: { min, max },
    clipsPorVideo: Math.round(num(a.clipsPorVideo, 1, 10, 'Clips por video')),
    formato: una(a.formato, ['seguimiento', 'recorte', 'desenfoque', 'dividido'], 'El formato'),
    subtitulosEstilo: una(a.subtitulosEstilo, ['contorno', 'caja'], 'El estilo del subtítulo'),
    subtitulos: a.subtitulos === true, traducirAlEspanol: a.traducirAlEspanol === true, emojis: a.emojis === true,
    tituloEnPantalla: a.tituloEnPantalla === true, finalSuscribete: a.finalSuscribete === true
  });
  return 'Opciones guardadas. Valen para los próximos clips.';
}
