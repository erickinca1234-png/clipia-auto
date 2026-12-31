// Que videos vale la pena trabajar. Funciones puras: no tocan red ni disco.

const mediana = xs => {
  const o = xs.filter(x => x > 0).sort((a, b) => a - b);
  return o.length ? o[Math.floor(o.length / 2)] : 0;
};

export function sirve(v, limites) {
  if (['is_live', 'is_upcoming', 'post_live'].includes(v.estado)) return false;
  if (!v.duracion) return true; // sin dato: se decide con la ficha completa
  return v.duracion >= limites.minMinutos * 60 && v.duracion <= limites.maxMinutos * 60;
}

// Nuevo = aparece por encima de todo lo que ya se conocia del canal. Asi, si
// el dueño borra videos y asoman unos viejos al final de la lista, no cuentan.
export function videosNuevos(videos, conocidos) {
  if (!conocidos) return videos.slice(0, 1); // primera vez: solo el mas reciente
  const ya = new Set(conocidos);
  const corte = videos.findIndex(v => ya.has(v.id));
  return videos.slice(0, corte === -1 ? 3 : corte).filter(v => !ya.has(v.id));
}

// Viral = cuantas veces supera lo NORMAL de ese canal. Un video con 50 mil
// vistas es enorme en un canal que suele hacer 5 mil y flojo en uno de 1 millon.
export function videosVirales(videos, minimo) {
  const normal = mediana(videos.map(v => v.vistas));
  if (!normal) return [];
  return videos.map(v => ({ ...v, veces: Number((v.vistas / normal).toFixed(1)) }))
    .filter(v => v.veces >= minimo)
    .sort((a, b) => b.veces - a.veces);
}

// Reparte por turnos entre canales, para que uno solo no llene el calendario.
export function porTurnos(listas) {
  const salida = [];
  for (let i = 0; listas.some(l => i < l.length); i++) {
    for (const l of listas) if (i < l.length) salida.push(l[i]);
  }
  return salida;
}

// Motivo para no usar un video ya consultado, o null si sirve.
export function rechazo(v, ficha, { minMinutos, maxMinutos }) {
  if (ficha.duracion && (ficha.duracion < minMinutos * 60 || ficha.duracion > maxMinutos * 60)) return 'duración fuera de lo configurado';
  if (v.permiso === 'cc' && !/creative commons/i.test(ficha.licencia || '')) return 'no tiene licencia Creative Commons';
  return null;
}
