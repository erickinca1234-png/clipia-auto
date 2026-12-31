// Calendario de publicacion: huecos fijos cada dia, en la hora de tu pais.

function desfase(fecha, zona) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zona, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric'
  }).formatToParts(fecha).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(fecha / 1000) * 1000;
}

function aUtc(anio, mes, dia, hora, minuto, zona) {
  const local = Date.UTC(anio, mes, dia, hora, minuto);
  const primera = local - desfase(new Date(local), zona);
  return new Date(local - desfase(new Date(primera), zona));
}

// YouTube solo acepta fechas futuras; se deja una hora para subir y procesar.
export function huecosLibres({ horarios, zona, dias, ocupados = [], ahora = new Date(), margenMin = 60 }) {
  const horas = horarios.map(h => {
    const m = String(h).match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!m) throw new Error(`Horario no válido en config.json: "${h}". Usa el formato 18:30.`);
    return [Number(m[1]), Number(m[2])];
  }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const tomados = new Set(ocupados.map(o => new Date(o).toISOString()));
  const hoy = new Date(ahora.getTime() + desfase(ahora, zona));
  const libres = [];
  for (let d = 0; d < dias; d++) {
    for (const [h, m] of horas) {
      const f = aUtc(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() + d, h, m, zona);
      if (f - ahora < margenMin * 60000 || tomados.has(f.toISOString())) continue;
      libres.push(f.toISOString());
    }
  }
  return libres;
}
