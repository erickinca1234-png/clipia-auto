// Pantalla "Automatico" de ClipIA. La misma en tu PC y en la nube: lo unico que
// cambia es como se guardan los cambios (opciones.guardar).
window.ClipIAAutomatico = (() => {
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ESTADO = { programado: ['Programado', 'g'], publicado: ['Publicado', 'g'], sin_subir: ['Listo, sin subir', 'a'], retenido: ['Retenido en privado', 'a'], borrado: ['Borrado de YouTube', 'a'] };
  const PERMISO = { propio: 'Es tuyo', autorizado: 'Con permiso del dueño', cc: 'Solo Creative Commons' };
  const MODO = { ambos: 'nuevos y virales', nuevos: 'solo nuevos', virales: 'solo virales' };
  const op = (v, t, sel) => `<option value="${v}"${v === sel ? ' selected' : ''}>${t}</option>`;
  const css = `.au textarea{width:100%;background:var(--panel-2);border:1px solid var(--line);color:var(--text);border-radius:10px;padding:11px 13px;resize:vertical;min-height:84px}
.au textarea:focus{outline:none;border-color:var(--blue);box-shadow:0 0 0 3px rgba(91,140,255,.18)}.au .card{margin-bottom:18px}.au h3{margin-bottom:4px}
.au .campos{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:14px;margin:14px 0}.au .checks{display:flex;flex-wrap:wrap;gap:10px 20px;margin:4px 0 16px}
.au .checks label{display:flex;gap:8px;align-items:center;color:var(--text);margin:0;font-size:14px}.au .fin{display:flex;justify-content:flex-end;gap:12px;align-items:center;flex-wrap:wrap}
.au .fila{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:12px 0;border-top:1px solid var(--line)}.au .fila div{min-width:0;overflow-wrap:anywhere}
.au .dias{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:14px;margin-top:14px;align-items:start}.au .dia{background:var(--panel-2);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.au .dia b::first-letter{text-transform:uppercase}.au .dia b{display:block}.au .hu{display:grid;grid-template-columns:90px 1fr;gap:8px;padding:9px 0 0;font-size:13.5px;overflow-wrap:anywhere}.au .hu .tc{padding-top:2px;white-space:nowrap}
.au .hu a,.au td a{color:var(--text)}.au small{display:block;color:var(--muted);font-size:12.5px}.au small.g{color:var(--green)}.au small.a{color:var(--amber)}
.au ol{margin:12px 0 16px;padding-left:20px}.au li{padding:3px 0}.au li.ok{color:var(--green)}.au .avi{background:rgba(255,180,58,.08);border:1px solid rgba(255,180,58,.35);color:#FFDFA8;padding:11px 14px;border-radius:10px;margin-bottom:12px;font-size:14px}.au .rol{overflow-x:auto}`;

  function clip(c) {
    if (!c) return '<span class="muted">Libre</span>';
    const [t, k] = ESTADO[c.estado] || [c.estado, 'a'];
    const tit = c.youtubeId ? `<a href="https://youtu.be/${encodeURIComponent(c.youtubeId)}" target="_blank" rel="noopener">${h(c.titulo)}</a>` : h(c.titulo);
    return `${tit}<small>${h(c.canal)} · ${c.motivo === 'viral' ? `viral, ${h(String(c.veces).replace('.', ','))} veces lo normal` : 'video nuevo'}</small><small class="${k}">${h(t)}</small>`;
  }

  function nube(d, o) {
    if (d.repo) return `<div class="card"><h3>☁️ Trabajando en la nube</h3><p class="muted" style="margin:0 0 14px">GitHub revisa tus canales cada 4 horas, saca los clips y los programa. Tu PC puede estar apagado.${d.actualizado ? ` Última vuelta: ${h(d.actualizado)}` : ''}</p>
      <div class="row" style="flex-wrap:wrap"><a class="btn sm" style="text-decoration:none" target="_blank" rel="noopener" href="https://github.com/${h(d.repo)}/actions">Ver qué está haciendo</a>${o.montar ? '<button class="btn ghost sm" data-montar>Actualizar la app en GitHub</button>' : ''}</div></div>`;
    if (!o.montar) return '';
    const l = d.local || {};
    const paso = (ok, t) => `<li class="${ok ? 'ok' : ''}">${ok ? '✓ ' : ''}${t}</li>`;
    return `<div class="card"><h3>☁️ Llévalo a la nube</h3><p class="muted" style="margin:0">Se sube a tu GitHub y desde ahí trabaja solo, sin gastar tu PC.</p>
      <ol>${paso(d.canales.length > 0, 'Agrega al menos un canal, aquí abajo.')}${paso(l.youtube, l.youtube ? `YouTube conectado: ${h(l.youtube)}` : 'Conecta tu YouTube en la sección Cuenta.')}${paso(l.github, l.github ? 'Archivos de GitHub en su lugar.' : 'Descomprime automatizacion-github.zip dentro de la carpeta clipia-auto.')}</ol>
      <button class="btn" data-montar${d.canales.length && l.youtube && l.github ? '' : ' disabled'}>Subir a GitHub y encender</button>
      <p class="muted" style="font-size:13px;margin:12px 0 0">Se abre una ventana para entrar a tu GitHub. El permiso de tu YouTube se guarda allí como secreto, sin que nadie lo vea.</p></div>`;
  }

  function pintar(el, d, o) {
    const a = d.ajustes;
    el.className = 'au';
    el.innerHTML = `<style>${css}</style>
    <div class="statgrid"><div class="stattile b"><div class="schip">📅</div><div class="snum">${d.numeros.agenda}</div><div class="slabel">Clips en el calendario</div></div>
      <div class="stattile g"><div class="schip">✓</div><div class="snum">${d.numeros.publicados}</div><div class="slabel">Publicados solos</div></div>
      <div class="stattile a"><div class="schip">📺</div><div class="snum">${d.numeros.canales}</div><div class="slabel">Canales vigilados</div></div></div>
    <div data-msg aria-live="polite"></div>${d.avisos.map(x => `<div class="avi">${h(x)}</div>`).join('')}
    ${nube(d, o)}
    <form class="card" id="au-canales" data-canales><h3>Canales de donde salen los clips</h3><p class="muted" style="margin:0 0 14px">Se toman sus videos nuevos y los más virales. Puedes pegar varios.</p>
      <label for="au-c">Canales, uno por línea</label><textarea id="au-c" name="texto" required placeholder="@canal1&#10;@canal2"></textarea>
      <div class="campos"><div><label for="au-p">¿Con qué permiso?</label><select id="au-p" name="permiso" required><option value="">Elige una opción</option>${op('propio', 'Es mi canal')}${op('autorizado', 'El dueño me dio permiso')}${op('cc', 'Solo sus videos Creative Commons')}</select></div>
      <div><label for="au-m">¿Qué videos?</label><select id="au-m" name="modo">${op('ambos', 'Nuevos y virales')}${op('nuevos', 'Solo los nuevos')}${op('virales', 'Solo los más virales')}</select></div></div>
      <div class="fin"><button class="btn">Agregar canales</button></div>
      ${d.canales.length ? `<div style="margin-top:16px">${d.canales.map(c => `<div class="fila"><div>${h(c.nombre)}<small>${h(MODO[c.modo])} · ${h(PERMISO[c.permiso] || 'falta indicar el permiso')}</small></div><button type="button" class="btn danger sm" data-quitar="${h(c.url)}" aria-label="Quitar ${h(c.nombre)}">Quitar</button></div>`).join('')}</div>` : ''}</form>
    <form class="card" id="au-opciones" data-ajustes><h3>Cómo salen los clips</h3><p class="muted" style="margin:0">El título se escribe solo, según el video y lo que se dice en el clip.</p>
      <div class="campos"><div><label for="au-n">Clips por video</label><input id="au-n" type="number" name="clipsPorVideo" min="1" max="10" value="${a.clipsPorVideo}"></div>
      <div><label for="au-i">Duración mínima (s)</label><input id="au-i" type="number" name="min" min="5" max="180" value="${a.min}"></div>
      <div><label for="au-x">Duración máxima (s)</label><input id="au-x" type="number" name="max" min="5" max="180" value="${a.max}"></div>
      <div><label for="au-f">Formato</label><select id="au-f" name="formato">${op('seguimiento', 'Vertical, siguiendo a quien habla', a.formato)}${op('recorte', 'Vertical, centrado', a.formato)}${op('desenfoque', 'Vertical, fondo desenfocado', a.formato)}${op('dividido', 'Pantalla dividida', a.formato)}</select></div>
      <div><label for="au-e">Estilo del subtítulo</label><select id="au-e" name="subtitulosEstilo">${op('contorno', 'Letra con contorno', a.subtitulosEstilo)}${op('caja', 'Letra en caja', a.subtitulosEstilo)}</select></div>
      <div><label for="au-h">Horas de publicación</label><input id="au-h" type="text" name="horarios" value="${h(a.horarios.join(', '))}" aria-describedby="au-hs"><small id="au-hs" style="margin-top:5px">Cada hora es un clip al día. Formato 24 h.</small></div></div>
      <div class="checks">${[['subtitulos', 'Subtítulos quemados'], ['traducirAlEspanol', 'Traducir subtítulos al español'], ['emojis', 'Emojis en los subtítulos'], ['tituloEnPantalla', 'Título arriba del clip'], ['finalSuscribete', 'Aviso de "Suscríbete" al final']].map(([k, t]) => `<label><input type="checkbox" name="${k}"${a[k] ? ' checked' : ''}> ${t}</label>`).join('')}</div>
      <div class="fin"><button class="btn">Guardar opciones</button></div></form>
    <div class="card" id="au-calendario"><h3>Calendario</h3><p class="muted" style="margin:0">YouTube publica cada clip a su hora.</p><div class="dias">${d.dias.map(x => `<div class="dia"><b>${h(x.nombre)}</b>${x.huecos.map(u => `<div class="hu"><span class="tc">${h(u.hora)}</span><div>${clip(u.clip)}</div></div>`).join('')}</div>`).join('')}</div>
      ${d.pasados.length ? `<h3 style="margin:22px 0 8px">Lo que ya pasó</h3><div class="rol"><table><thead><tr><th>Fecha</th><th>Clip</th></tr></thead><tbody>${d.pasados.map(c => `<tr><td>${h(c.cuando)}</td><td>${clip(c)}</td></tr>`).join('')}</tbody></table></div>` : ''}</div>`;

    const decir = (t, k = 'err') => { const m = el.querySelector('[data-msg]'); m.innerHTML = `<div class="${k}" style="margin-bottom:14px">${h(t)}</div>`; m.scrollIntoView({ block: 'center' }); };
    const hacer = async (b, que, datos) => {
      const t = b.textContent; b.disabled = true; b.textContent = 'Un momento…';
      try {
        const r = await o.guardar(que, datos);
        if (r?.datos) {
          // Al repintar no se pierde lo que estaba escrito en el otro formulario.
          const otro = que === 'canales' ? '[data-ajustes]' : '[data-canales]';
          const antes = [...el.querySelector(otro).elements].filter(x => x.name).map(x => [x.name, x.value, x.checked]);
          pintar(el, r.datos, o);
          for (const [n, v, c] of antes) { const x = el.querySelector(otro).elements[n]; if (x) { x.value = v; if (x.type === 'checkbox') x.checked = c; } }
        }
        if (r?.mensaje) { const m = el.querySelector('[data-msg]'); m.innerHTML = `<div class="${r.ok === false ? 'err' : 'okmsg'}" style="margin-bottom:14px">${h(r.mensaje)}</div>`; m.scrollIntoView({ block: 'center' }); }
      } catch (e) { decir(e.message); }
      if (b.isConnected) { b.disabled = false; b.textContent = t; }
    };
    el.querySelector('[data-canales]').onsubmit = e => { e.preventDefault(); const f = new FormData(e.target); hacer(e.submitter || e.target.querySelector('.fin .btn'), 'canales', { accion: 'agregar', texto: f.get('texto'), permiso: f.get('permiso'), modo: f.get('modo') }); };
    el.querySelectorAll('[data-quitar]').forEach(b => { b.onclick = () => { if (confirm('¿Quitar este canal? Lo que ya está programado se publica igual.')) hacer(b, 'canales', { accion: 'quitar', texto: b.dataset.quitar }); }; });
    el.querySelector('[data-ajustes]').onsubmit = e => {
      e.preventDefault(); const f = e.target.elements;
      const v = { horarios: f.horarios.value.split(/[\s,;]+/).filter(Boolean).map(x => x.padStart(5, '0')) };
      for (const k of ['clipsPorVideo', 'min', 'max']) v[k] = Number(f[k].value);
      for (const k of ['formato', 'subtitulosEstilo']) v[k] = f[k].value;
      for (const k of ['subtitulos', 'traducirAlEspanol', 'emojis', 'tituloEnPantalla', 'finalSuscribete']) v[k] = f[k].checked;
      hacer(e.submitter || e.target.querySelector('.fin .btn'), 'ajustes', v);
    };
    el.querySelectorAll('[data-montar]').forEach(b => { b.onclick = () => hacer(b, 'montar', {}); });
  }
  return { pintar };
})();
