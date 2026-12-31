import fs from 'node:fs';
import readline from 'node:readline/promises';
import { ARCHIVO_CANALES, leerJson } from './config.js';
import { cambiarCanales, leerFormulario } from './canales.js';
import { cambiarAjustes } from './ajustes.js';
import { ocultarVideos } from './ocultar.js';

export async function preguntarCanales(rl) {
  const lista = leerJson(ARCHIVO_CANALES, []);
  if (lista.length) console.log(`Canales actuales:\n${lista.map(c => `  - ${c.url}`).join('\n')}\n`);
  let texto = await rl.question('Pega uno o varios canales separados por espacios (ejemplo: @uno @dos).\nPara sacar uno, escribe: quitar @canal\nCanales: ');
  if (!texto.trim()) return;
  if (/^quitar\s/i.test(texto)) return cambiarCanales({ texto: texto.slice(7), accion: 'quitar' });
  const p = await rl.question('\n¿Con qué permiso vas a publicar sus clips?\n  1 = son míos\n  2 = el dueño me dio permiso\n  3 = usar solo sus videos con licencia Creative Commons\nNúmero: ');
  const m = await rl.question('\n¿Qué videos?\n  1 = nuevos y virales\n  2 = solo los nuevos\n  3 = solo los más virales\nNúmero (Enter = 1): ');
  return cambiarCanales({ texto, permiso: { 1: 'propio', 2: 'autorizado', 3: 'cc' }[p.trim()], modo: { 2: 'nuevos', 3: 'virales' }[m.trim()] || 'ambos' });
}

if (process.argv[1]?.endsWith('canal.js')) {
  let r;
  try {
    if (process.env.CUERPO != null) {
      const p = leerFormulario(process.env.CUERPO);
      r = p.ocultar ? { cambios: 1, mensajes: [ocultarVideos(p.ocultar)] } : p.ajustes ? { cambios: 1, mensajes: [cambiarAjustes(p.ajustes)] } : cambiarCanales(p);
    }
    else {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      r = await preguntarCanales(rl); rl.close();
    }
  } catch (e) { r = { cambios: 0, mensajes: [e.message] }; }
  const texto = r?.mensajes.join('\n') || 'Sin cambios.';
  console.log(`\n${texto}`);
  if (process.env.RESPUESTA) fs.writeFileSync(process.env.RESPUESTA, texto + '\n');
}
