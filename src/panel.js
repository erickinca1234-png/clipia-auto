// Escribe la pantalla de la nube (docs/index.html, con el mismo diseño de
// ClipIA) y CALENDARIO.md, que se lee directo en el repositorio.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, CONFIG } from './config.js';
import { resumen } from './resumen.js';

const md = s => String(s ?? '').replace(/[\\|[\]<>*_`]/g, c => `\\${c}`).replace(/\s+/g, ' ');
const f = (d, o) => new Intl.DateTimeFormat('es-CO', { timeZone: CONFIG.zona, ...o }).format(new Date(d));
const hora = d => f(d, { hour: 'numeric', minute: '2-digit' });
const NOMBRE = { programado: 'Programado', publicado: 'Publicado', sin_subir: 'Listo, sin subir', retenido: 'Retenido en privado', borrado: 'Borrado de YouTube' };

export function escribirPanel(estado, canales) {
  const ahora = new Date();
  const futuros = estado.clips.filter(c => new Date(c.publicar) > ahora && c.estado !== 'borrado').sort((a, b) => (a.publicar < b.publicar ? -1 : 1));
  const pasados = estado.clips.filter(c => new Date(c.publicar) <= ahora).sort((a, b) => (a.publicar > b.publicar ? -1 : 1)).slice(0, 30);
  const avisos = estado.avisos || [];
  const datos = JSON.stringify(resumen(estado, canales, CONFIG)).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ' ');
  const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>ClipIA en la nube</title>
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,700;12..96,800&family=Space+Grotesk:wght@400;500;600&family=JetBrains+Mono:wght@500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="estilo.css"><style>nav a.item{text-decoration:none}html{scroll-behavior:smooth}</style></head><body>
<div id="app"><nav><div class="brandmark" style="padding:0 12px 18px"><span class="dot"></span> ClipIA</div>
<a class="item" href="#au-canales">📺 Canales</a><a class="item" href="#au-videos">🎬 Videos</a><a class="item" href="#au-opciones">◧ Opciones</a><a class="item" href="#au-calendario">📅 Calendario</a></nav>
<main><div class="head"><div><h2>Clips automáticos</h2><p class="muted" style="margin:4px 0 0;font-size:14px">De tus canales a tu YouTube, sin tocar nada.</p></div></div><div id="llave"></div><div id="pantalla"></div><footer class="muted" style="font-size:13px">ClipIA convierte videos largos en clips verticales con subtítulos y los programa en el canal de YouTube que su dueño conecta. <a href="privacidad.html">Política de privacidad</a> · <a href="terminos.html">Términos de servicio</a></footer></main></div>
<script>window.DATOS=${datos}</script><script src="automatico.js"></script><script src="nube.js"></script>
</body></html>
`;
  fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs', 'index.html'), html);

  const fila = c => `| ${f(c.publicar, { weekday: 'short', day: 'numeric', month: 'short' })}, ${hora(c.publicar)} | ${c.youtubeId ? `[${md(c.titulo)}](https://youtu.be/${c.youtubeId})` : md(c.titulo)} | ${md(c.canal)} | ${NOMBRE[c.estado]} |`;
  const tabla = xs => ['| Cuándo | Clip | Canal | Estado |', '|---|---|---|---|', ...xs.map(fila)].join('\n');
  fs.writeFileSync(path.join(ROOT, 'CALENDARIO.md'), [
    '# Calendario de clips', `Actualizado: ${f(ahora, { dateStyle: 'medium', timeStyle: 'short' })}`,
    ...avisos.map(a => `> **Aviso:** ${md(a)}`),
    '## Lo que viene', futuros.length ? tabla(futuros) : 'Nada programado todavía.',
    ...(pasados.length ? ['## Lo que ya pasó', tabla(pasados)] : [])
  ].join('\n\n') + '\n');
}
