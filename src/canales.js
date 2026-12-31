// Lista de canales: una sola forma de agregarlos, vengan de la ventana, del
// formulario de GitHub o de la pagina del calendario.
import { ARCHIVO_CANALES, leerJson, guardarJson } from './config.js';
import { normalizarCanal } from './fuentes.js';

const PERMISOS = { 'es mi canal': 'propio', 'el dueño me dio permiso': 'autorizado', 'solo videos creative commons': 'cc' };
const MODOS = { 'nuevos y virales': 'ambos', 'solo los nuevos': 'nuevos', 'solo los más virales': 'virales' };
const elegir = (mapa, v) => { const t = String(v || '').trim().toLowerCase(); return mapa[t] || (Object.values(mapa).includes(t) ? t : null); };

// Un problema en un canal no impide guardar los demas.
export function cambiarCanales({ texto, accion = 'agregar', permiso, modo }) {
  const quitar = /quitar/i.test(accion);
  const p = elegir(PERMISOS, permiso), m = elegir(MODOS, modo) || 'ambos';
  const trozos = [...new Set(String(texto || '').split(/[\s,;]+/).map(t => t.replace(/^[-*]+(?=[@h])/, '')).filter(Boolean))].slice(0, 50);
  if (!trozos.length) throw new Error('No escribiste ningún canal.');
  if (!quitar && !p) throw new Error('Falta indicar con qué permiso usas esos canales.');
  let lista = leerJson(ARCHIVO_CANALES, []);
  const mensajes = []; let cambios = 0;
  for (const t of trozos) {
    try {
      const url = normalizarCanal(t);
      const resto = lista.filter(c => c.url.toLowerCase() !== url.toLowerCase());
      if (quitar && resto.length === lista.length) throw new Error(`${url} no estaba en la lista.`);
      lista = quitar ? resto : [...resto, { url, modo: m, permiso: p, activo: true }];
      cambios++;
      mensajes.push(`${quitar ? 'Quitado' : 'Guardado'}: ${url}`);
    } catch (e) { mensajes.push(`No se pudo: ${e.message}`); }
  }
  if (cambios) guardarJson(ARCHIVO_CANALES, lista);
  return { cambios, mensajes };
}

// Lee el texto que deja el formulario: "### Canales\n\n@uno\n@dos\n\n### Permiso\n\n..."
export function leerFormulario(cuerpo) {
  const campos = {};
  for (const b of `\n${String(cuerpo || '').replace(/\r/g, '')}`.split(/\n###\s+/).slice(1)) {
    const [t, ...r] = b.split('\n');
    campos[t.trim().toLowerCase()] = r.join('\n').trim();
  }
  if (campos.ajustes) { try { return { ajustes: JSON.parse(campos.ajustes) }; } catch { throw new Error('Las opciones llegaron incompletas.'); } }
  if (campos.ocultar) return { ocultar: campos.ocultar.split(/[\s,]+/) };
  return { texto: campos.canales, accion: campos['qué hacer'], permiso: campos.permiso, modo: campos.videos };
}
