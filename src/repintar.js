// Rehace la pantalla con lo ultimo guardado, sin buscar ni cortar nada.
import { ARCHIVO_CANALES, ARCHIVO_ESTADO, leerJson } from './config.js';
import { escribirPanel } from './panel.js';
const estado = { canales: {}, cola: [], videos: {}, clips: [], ...leerJson(ARCHIVO_ESTADO, {}) };
if (process.env.GITHUB_REPOSITORY) estado.repo = process.env.GITHUB_REPOSITORY;
escribirPanel(estado, leerJson(ARCHIVO_CANALES, []));
