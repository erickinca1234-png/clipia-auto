// Guardar desde la pagina de la nube sin pasar por GitHub cada vez. Usa una clave
// que solo puede escribir solicitudes en ESTE repositorio y que se queda en este
// navegador: no se publica ni se manda a nadie mas que a GitHub.
(() => {
  const D = window.DATOS, caja = document.getElementById('pantalla'), zona = document.getElementById('llave');
  const NOMBRE = 'clipia_clave_' + (D.repo || '');
  let memoria = null;
  const leer = () => { try { return localStorage.getItem(NOMBRE) || memoria; } catch { return memoria; } };
  const poner = v => { memoria = v; try { v ? localStorage.setItem(NOMBRE, v) : localStorage.removeItem(NOMBRE); } catch { /* solo dura esta visita */ } };
  const espera = ms => new Promise(r => setTimeout(r, ms));

  async function api(ruta, clave, cuerpo) {
    const r = await fetch(`https://api.github.com/repos/${D.repo}${ruta}`, {
      method: cuerpo ? 'POST' : 'GET', cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${clave}`, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined
    });
    if (r.ok) return r.json();
    if (r.status === 401) { poner(null); pintarLlave(); throw new Error('La clave venció o no es válida. Crea otra arriba, en "Activa el guardado directo".'); }
    if (r.status === 403 || r.status === 404) throw new Error('Esa clave no tiene permiso en este repositorio. Al crearla elige clipia-auto y el permiso Issues: Read and write.');
    throw new Error(`GitHub no respondió bien (${r.status}). Prueba otra vez en un minuto.`);
  }

  function pintarLlave() {
    if (!D.repo) { zona.innerHTML = ''; return; }
    if (leer()) {
      zona.innerHTML = '<p class="muted" style="font-size:13px;margin:0 0 14px">✓ Guardado directo activado en este aparato. <a href="#" data-olvidar>Desactivar</a></p>';
      zona.querySelector('[data-olvidar]').onclick = e => { e.preventDefault(); poner(null); pintarLlave(); };
      return;
    }
    const crear = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({ name: 'ClipIA', description: 'Guardar canales y opciones desde mi pagina', expires_in: '365', issues: 'write' });
    zona.innerHTML = `<form class="card" style="margin-bottom:18px;border-color:var(--blue)"><h3>Activa el guardado directo (una sola vez)</h3>
      <p class="muted" style="margin:4px 0 0">Después guardas todo desde aquí y no vuelves a pasar por GitHub en este aparato.</p>
      <ol style="padding-left:20px;margin:12px 0 14px"><li><a href="${crear}" target="_blank" rel="noopener">Abre esta página de GitHub</a>. Ya viene llena.</li>
      <li>En <b>Repository access</b> elige <b>Only select repositories</b> y marca <b>clipia-auto</b>.</li>
      <li>Pulsa <b>Generate token</b>, copia la clave y pégala aquí.</li></ol>
      <label for="cl">Clave</label><div class="row" style="flex-wrap:wrap"><input id="cl" type="password" autocomplete="off" required placeholder="github_pat_…" style="flex:1;min-width:200px"><button class="btn">Activar</button></div>
      <p class="muted" style="font-size:13px;margin:12px 0 0">Solo sirve para este repositorio y se queda en este navegador. No la compartas ni la actives en un aparato prestado.</p><div data-m></div></form>`;
    zona.querySelector('form').onsubmit = async e => {
      e.preventDefault();
      const v = zona.querySelector('#cl').value.trim(), m = zona.querySelector('[data-m]'), b = zona.querySelector('button');
      const mal = t => { m.innerHTML = '<div class="err" style="margin-top:12px"></div>'; m.firstChild.textContent = t; };
      if (!/^github_pat_\w{30,}$/.test(v)) return mal('Esa no parece la clave. Debe empezar por github_pat_');
      b.disabled = true;
      try { await api('/issues?per_page=1', v); poner(v); pintarLlave(); } catch (x) { mal(x.message); b.disabled = false; }
    };
  }

  const P = { propio: 'es mi canal', autorizado: 'el dueño me dio permiso', cc: 'solo videos Creative Commons' };
  const M = { ambos: 'nuevos y virales', nuevos: 'solo los nuevos', virales: 'solo los más virales' };
  ClipIAAutomatico.pintar(caja, D, {
    async guardar(que, v) {
      if (!D.repo) throw new Error('Esta copia todavía no está en GitHub. Súbela desde ClipIA, en la sección Automático.');
      const clave = leer();
      if (!clave) { zona.scrollIntoView({ block: 'center' }); zona.querySelector('#cl')?.focus({ preventScroll: true }); throw new Error('Primero activa el guardado directo, arriba. Es una sola vez.'); }
      const ajustes = que === 'ajustes', ocultar = que === 'ocultar';
      const { number } = await api('/issues', clave, {
        title: ajustes || ocultar ? 'Ajustes' : 'Canales',
        body: ocultar ? `### Ocultar\n\n${v.ids.join(' ')}` : ajustes ? `### Ajustes\n\n${JSON.stringify(v)}` : `### Canales\n\n${v.texto.trim()}\n\n### Permiso\n\n${P[v.permiso] || ''}\n\n### Videos\n\n${M[v.modo] || ''}\n\n### Qué hacer\n\n${v.accion}`
      });
      if (ajustes) D.ajustes = v;
      // Se espera la respuesta para decir lo que de verdad paso.
      for (let i = 0; i < 30; i++) {
        await espera(window.CLIPIA_ESPERA || 4000);
        const c = await api(`/issues/${number}/comments`, clave).catch(() => []);
        if (c.length) {
          const texto = c[0].body.trim(), ok = !/^No se pudo|^Falta|^No escribiste|^No se indicó|debe estar|no es válido|incompletas/m.test(texto);
          if (ocultar && ok) D.videos = D.videos.filter(x => !v.ids.includes(x.id));
          if (!ajustes && v.accion === 'quitar' && ok) D.canales = D.canales.filter(x => x.url !== v.texto);
          return { ok, mensaje: texto + (ajustes || ocultar || v.accion === 'quitar' ? '' : ' La lista se actualiza aquí en un par de minutos.'), datos: D };
        }
      }
      return { mensaje: 'Enviado. GitHub está ocupado y lo guarda en unos minutos.' };
    }
  });
  pintarLlave();
})();
