// Una vuelta en tu PC: baja los cambios de GitHub, trabaja y sube el calendario.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, TMP_DIR } from './config.js';

const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
const candado = path.join(TMP_DIR, 'en-marcha.txt');
const vivo = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
if (fs.existsSync(candado) && vivo(Number(fs.readFileSync(candado, 'utf8')))) {
  console.log('Ya hay una vuelta en marcha. Se deja terminar.'); process.exit(0);
}
fs.writeFileSync(candado, String(process.pid));
try {
  const conGit = fs.existsSync(path.join(ROOT, '.git')) && git('remote').stdout?.trim();
  const guardarEnGit = () => {
    git('add', 'datos', 'docs', 'CALENDARIO.md', 'canales.json', 'config.json');
    if (git('diff', '--cached', '--quiet').status !== 0) git('commit', '-m', 'Calendario al día');
  };
  const traer = () => {
    guardarEnGit();
    const r = git('pull', '--rebase', '-X', 'theirs');
    if (r.status !== 0) { git('rebase', '--abort'); console.log('No se pudo sincronizar con GitHub; se sigue con lo que hay en este PC.'); }
  };
  if (conGit) traer();
  if (!process.argv.includes('--solo-sincronizar')) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'motor.js')], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
    process.exitCode = r.status ?? 1;
  }
  if (conGit) {
    traer();
    const r = git('push');
    console.log(r.status === 0 ? 'Calendario actualizado en GitHub.' : `No se pudo subir a GitHub: ${r.stderr.trim().slice(-200)}`);
  }
} finally { fs.rmSync(candado, { force: true }); }
