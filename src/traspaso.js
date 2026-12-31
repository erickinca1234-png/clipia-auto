// Pasa videos de tu PC a GitHub. Como el repositorio puede ser publico, viajan
// CIFRADOS: solo abre con una llave que vive en tu PC y en los secretos de
// GitHub. Se borran apenas se usan.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

export const ENTREGA = 'traspaso';
export const nombres = id => ({ ficha: `v_${id}.ficha.bin`, video: `v_${id}.video.bin` });
const clave = llave => crypto.createHash('sha256').update(`clipia-traspaso:${llave}`).digest();

// Archivo: 12 bytes de inicio + contenido cifrado + 16 bytes de sello
export async function cifrar(entrada, salida, llave) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', clave(llave), iv);
  fs.writeFileSync(salida, iv);
  await pipeline(fs.createReadStream(entrada), c, fs.createWriteStream(salida, { flags: 'a' }));
  fs.appendFileSync(salida, c.getAuthTag());
}

export async function descifrar(entrada, salida, llave) {
  const total = fs.statSync(entrada).size;
  if (total < 28) throw new Error('El video llegó incompleto desde tu PC.');
  const fd = fs.openSync(entrada, 'r'), iv = Buffer.alloc(12), sello = Buffer.alloc(16);
  fs.readSync(fd, iv, 0, 12, 0); fs.readSync(fd, sello, 0, 16, total - 16); fs.closeSync(fd);
  const d = crypto.createDecipheriv('aes-256-gcm', clave(llave), iv); d.setAuthTag(sello);
  try {
    if (total === 28) fs.writeFileSync(salida, d.final());
    else await pipeline(fs.createReadStream(entrada, { start: 12, end: total - 17 }), d, fs.createWriteStream(salida));
  } catch { fs.rmSync(salida, { force: true }); throw new Error('El video llegó dañado o con otra llave.'); }
}

// Baja un archivo del traspaso y lo abre. false = tu PC aun no lo ha mandado.
export async function recibir(repo, nombre, destino, llave) {
  const r = await fetch(`https://github.com/${repo}/releases/download/${ENTREGA}/${encodeURIComponent(nombre)}`, { signal: AbortSignal.timeout(30 * 60000) });
  if (r.status === 404) return false;
  if (!r.ok) throw new Error(`GitHub no entregó el video (${r.status}).`);
  const tmp = `${destino}.bin`;
  await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(tmp));
  try { await descifrar(tmp, destino, llave); } finally { fs.rmSync(tmp, { force: true }); }
  return true;
}
