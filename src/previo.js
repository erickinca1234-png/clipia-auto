// Revision de un segundo antes de instalar nada en GitHub: si no hay canales o
// el calendario ya esta lleno, la vuelta termina ahi y casi no gasta minutos.
import fs from 'node:fs';
import { CONFIG, ARCHIVO_CANALES, ARCHIVO_ESTADO, leerJson } from './config.js';
import { huecosLibres } from './calendario.js';
const canales = leerJson(ARCHIVO_CANALES, []), { clips = [] } = leerJson(ARCHIVO_ESTADO, {});
const ocupados = clips.filter(c => ['programado', 'sin_subir'].includes(c.estado)).map(c => c.publicar);
const libres = huecosLibres({ horarios: CONFIG.horarios, zona: CONFIG.zona, dias: CONFIG.diasPorDelante, ocupados }).length;
const motivo = CONFIG.motor === 'pc' ? 'Los cortes los hace tu PC.' : !canales.length ? 'Todavía no hay canales.' : !libres ? 'El calendario ya está lleno.' : '';
console.log(motivo || `${libres} espacios libres en el calendario: a trabajar.`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `seguir=${!motivo}\n`);
