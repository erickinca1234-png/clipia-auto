// Subida programada a tu canal. El calendario lo cumple YouTube mismo: el clip
// se sube privado con fecha (publishAt) y YouTube lo hace publico a esa hora,
// aunque tu PC y GitHub esten apagados.
import fs from 'node:fs';
import { ARCHIVO_CREDENCIALES, leerJson } from './config.js';

export class SinPermiso extends Error {}
export class LimiteDiario extends Error {}

export function credenciales() {
  const crudo = String(process.env.YOUTUBE_CREDENCIALES || '').trim();
  let c = null;
  if (crudo) { try { c = JSON.parse(crudo); } catch { throw new SinPermiso('El secreto YOUTUBE_CREDENCIALES está mal pegado. Abre EMPEZAR.bat y conecta de nuevo.'); } }
  else c = leerJson(ARCHIVO_CREDENCIALES, null);
  return c?.client_id && c?.client_secret && c?.refresh_token ? c : null;
}

export async function abrirSesion(c) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token, grant_type: 'refresh_token' })
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok && d.access_token) return d.access_token;
  if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(d.error)) {
    throw new SinPermiso('Google venció o quitó el permiso para subir a tu canal. Abre EMPEZAR.bat y conecta de nuevo. ' +
      'Si te pasa cada 7 días, tu app de Google sigue en "Pruebas": pásala a "En producción".');
  }
  throw new Error(`Google no respondió bien al pedir permiso (${r.status}).`);
}

function explicar(status, d) {
  const razon = d?.error?.errors?.[0]?.reason || '';
  const msg = d?.error?.message || `error ${status}`;
  if (/quotaExceeded|uploadLimitExceeded|rateLimitExceeded/i.test(razon) || status === 429) {
    return new LimiteDiario(`YouTube llegó a su límite de subidas por hoy (${razon || status}).`);
  }
  if (status === 401 || /youtubeSignupRequired|insufficientPermissions/.test(razon)) return new SinPermiso(`YouTube no aceptó el permiso: ${msg}`);
  return new Error(`YouTube rechazó el video: ${msg}`);
}

export async function subirProgramado(token, { archivo, titulo, descripcion, etiquetas, publicar }) {
  const tamano = fs.statSync(archivo).size;
  const inicio = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', signal: AbortSignal.timeout(60000),
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(tamano)
    },
    body: JSON.stringify({
      snippet: { title: titulo.slice(0, 100), description: descripcion, tags: etiquetas, categoryId: '24' },
      status: { privacyStatus: 'private', publishAt: publicar, selfDeclaredMadeForKids: false }
    })
  });
  if (!inicio.ok) throw explicar(inicio.status, await inicio.json().catch(() => null));
  const destino = inicio.headers.get('location');
  if (!destino) throw new Error('YouTube no dio la dirección para subir el archivo.');
  const r = await fetch(destino, {
    method: 'PUT', signal: AbortSignal.timeout(15 * 60000),
    headers: { 'Content-Type': 'video/mp4' }, body: fs.readFileSync(archivo)
  });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d?.id) throw explicar(r.status, d);
  return d.id;
}

// A que canal se suben los clips, para mostrarlo en pantalla.
export async function miCanal(token) {
  const r = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  const c = (await r.json().catch(() => null))?.items?.[0];
  return c ? { id: c.id, nombre: c.snippet?.title || '', foto: c.snippet?.thumbnails?.default?.url || '' } : null;
}

// { idDeYoutube: 'public' | 'private' | 'unlisted' }. Los borrados no aparecen.
export async function comoEstan(token, ids) {
  const salida = {};
  for (let i = 0; i < ids.length; i += 50) {
    const u = new URL('https://www.googleapis.com/youtube/v3/videos');
    u.searchParams.set('part', 'status'); u.searchParams.set('id', ids.slice(i, i + 50).join(','));
    const r = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw explicar(r.status, d);
    for (const v of d.items || []) salida[v.id] = v.status?.privacyStatus;
  }
  return salida;
}
