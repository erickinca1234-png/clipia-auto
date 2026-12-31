// Todo lo que muestra la pantalla, ya masticado. Lo usan la pagina de la nube y
// la seccion "Automatico" de ClipIA, para que siempre digan lo mismo.
import { huecosLibres } from './calendario.js';

export function resumen(estado, canales, config) {
  const zona = config.zona, ahora = new Date();
  const f = (d, o) => new Intl.DateTimeFormat('es-CO', { timeZone: zona, ...o }).format(new Date(d));
  const dia = d => new Intl.DateTimeFormat('en-CA', { timeZone: zona, dateStyle: 'short' }).format(new Date(d));
  const clips = estado.clips || [];
  const ver = c => ({ titulo: c.titulo, canal: c.canal, estado: c.estado, youtubeId: c.youtubeId || null, motivo: c.motivo, veces: c.veces || null });
  const futuros = clips.filter(c => new Date(c.publicar) > ahora && c.estado !== 'borrado');
  const libres = huecosLibres({ horarios: config.horarios, zona, dias: config.diasPorDelante, ocupados: futuros.map(c => c.publicar), ahora });
  const dias = new Map();
  for (const x of [...futuros.map(c => ({ en: c.publicar, clip: ver(c) })), ...libres.map(en => ({ en, clip: null }))].sort((a, b) => (a.en < b.en ? -1 : 1))) {
    const k = dia(x.en);
    if (!dias.has(k)) dias.set(k, { nombre: f(x.en, { weekday: 'long', day: 'numeric', month: 'long' }), huecos: [] });
    dias.get(k).huecos.push({ hora: f(x.en, { hour: 'numeric', minute: '2-digit' }), clip: x.clip });
  }
  return {
    repo: /^[\w.-]+\/[\w.-]+$/.test(estado.repo || '') ? estado.repo : null,
    actualizado: estado.ultimaVuelta ? f(estado.ultimaVuelta, { dateStyle: 'medium', timeStyle: 'short' }) : null,
    avisos: (estado.avisos || []).filter(a => !a.startsWith('Aún no hay canales')),
    numeros: { agenda: futuros.length, publicados: clips.filter(c => c.estado === 'publicado').length, canales: canales.length },
    canales: canales.map(c => ({ url: c.url, nombre: estado.canales?.[c.url]?.nombre || c.url.replace(/^https:\/\/(www\.)?(youtube\.com\/)?/, ''), modo: c.modo || 'ambos', permiso: c.permiso })),
    ajustes: {
      clipsPorVideo: config.clipsPorVideo, min: config.duracionClip.min, max: config.duracionClip.max, formato: config.formato,
      subtitulosEstilo: config.subtitulosEstilo, subtitulos: config.subtitulos, traducirAlEspanol: config.traducirAlEspanol, emojis: config.emojis,
      tituloEnPantalla: config.tituloEnPantalla, finalSuscribete: config.finalSuscribete, horarios: config.horarios
    },
    dias: [...dias.values()],
    pasados: clips.filter(c => new Date(c.publicar) <= ahora).sort((a, b) => (a.publicar > b.publicar ? -1 : 1)).slice(0, 30)
      .map(c => ({ ...ver(c), cuando: f(c.publicar, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) }))
  };
}
