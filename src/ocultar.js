// Quitar videos de la pantalla. Los que ya tienen clips solo dejan de verse (sus
// clips siguen igual); los que estaban en fila ademas dejan de usarse. Se
// recuerdan en config.json para que el sistema no los vuelva a elegir.
import path from 'node:path';
import { ROOT, leerJson, guardarJson } from './config.js';

const ARCHIVO = path.join(ROOT, 'config.json');
export const ocultos = () => new Set(leerJson(ARCHIVO, {}).ocultos || []);

export function ocultarVideos(ids) {
  const buenos = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(id => /^[\w-]{6,60}$/.test(id)).slice(0, 100);
  if (!buenos.length) throw new Error('No se indicó ningún video.');
  const c = leerJson(ARCHIVO, {});
  guardarJson(ARCHIVO, { ...c, ocultos: [...new Set([...(c.ocultos || []), ...buenos])].slice(-1000) });
  return buenos.length === 1 ? 'Video quitado.' : `${buenos.length} videos quitados.`;
}
