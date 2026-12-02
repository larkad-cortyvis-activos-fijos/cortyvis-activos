'use strict';
/* Verificación de activos fijos · L'Arkad · Cortyvis 2026
   App web sin conexión. Los datos del cliente se cargan desde un paquete local y se guardan solo en este teléfono. */
const APP_VER = '1.2.0';
/* Licencias: código firmado por el titular (L´Arkad). Si un cliente compra la app, se cambia el titular, el correo y la clave pública. */
const LIC = { titular: 'L´Arkad', correo: 'larkad.369@gmail.com',
  pub: { kty: 'EC', crv: 'P-256', x: 'oIxmm9Gg6r79grGX0o0XbNskNR2teHznib1Yqb-ZR1E', y: 'pMTz2SEyL9g9QV6_5tA2tybGk8xXreHUeUPygKRmhec', ext: true },
  graciaHasta: '2026-12-09' /* teléfonos de campo que ya trabajaban sin licencia */ };
const ROL_TXT = { CAMPO: 'Campo (registra)', CONSULTA: 'Consulta (solo lectura)' };
const $ = s => document.querySelector(s);
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
const now = () => new Date().toISOString();
const fmtFecha = iso => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString('es-EC') + ' ' + d.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' }); };
const money = n => (n === '' || n == null || isNaN(+n)) ? '—' : 'USD ' + (+n).toLocaleString('es-EC', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const ESTADOS = { PENDIENTE: 'Pendiente', EN_PROCESO: 'En proceso', CORROBORADA: 'Corroborada', ETIQUETADA_PEND: 'Etiquetada · pend. aprobación', POR_CONCILIAR: 'Por conciliar', CERRADA: 'Cerrada', NO_ENCONTRADA: 'No encontrada' };
const VEST = { ORIGINAL: 'Por confirmar', CONFIRMADO: 'Confirmado', PROPUESTO: 'Candidato (conciliación)', APROBADO: 'Aprobado', RECHAZADO: 'Rechazado', REEMPLAZADO: 'Reemplazado' };
const ROLES = { PRINCIPAL: 'Principal', MEJORA: 'Mejora', ACCESORIO: 'Accesorio', UNIDAD: 'Unidad de cuenta agrupada', MODULO: 'Módulo' };
const MOTIVOS = ['La serie de la placa coincide con esta cuenta', 'Por descripción, marca y modelo', 'Por ubicación / centro de costo', 'Informado por técnico de Cortyvis', 'Máquina encontrada en planta (no estaba vinculada)', 'Otro (detallar)'];
const EST_FIS = ['ACTIVO', 'INACTIVO', 'CHATARRA', 'DESARMADA'];
const ORIGEN = { SUGERIDO: 'Sugerido L´Arkad', LEVANTAMIENTO: '1er levantamiento', ELEGIDO_LISTA: 'Elegido de la lista', SERIE_PLACA: 'Por serie de la placa', REASIGNADO: 'Búsqueda manual', AGREGADO: 'Agregado', NUEVO: 'Máquina nueva' };
const CONF_COL = { ALTA: 'st-CERRADA', MEDIA: 'st-EN_PROCESO', BAJA: 'st-ETIQUETADA_PEND', 'SIN CUENTA LIBRE': 'st-PENDIENTE', 'SIN SUGERENCIA': 'st-NO_ENCONTRADA' };
/* Serie útil para comparar: al menos 4 caracteres y que no sea un año (en el levantamiento a veces se anotó el año como serie) */
const serieUtil = s => { const n = norm(s); return n.length >= 4 && !/^(19|20)\d\d$/.test(n) ? n : ''; };
/* La placa está lista para decidir el código: serie escrita y foto, o placa ilegible con motivo */
const placaLista = st => (st.placa.ilegible && st.placa.motivoIlegible.trim()) || (serieUtil(st.placa.serie) && st.fotos.PLACA);
function cuentasPorSerie(serie) {
  const s = serieUtil(serie); if (!s) return [];
  return [...S.cuentas.values()].filter(c => serieUtil(c.serie) === s || (s.length >= 5 && norm(c.nombre).includes(s)));
}

/* ---------------- IndexedDB ---------------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('cortyvis-activos', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('kv'); d.createObjectStore('m', { keyPath: 'id' }); d.createObjectStore('fotos'); d.createObjectStore('log', { autoIncrement: true }); };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode); const s = t.objectStore(store); let out;
      const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  },
  get(store, key) { return this.tx(store, 'readonly', s => s.get(key)); },
  put(store, val, key) { return this.tx(store, 'readwrite', s => key === undefined ? s.put(val) : s.put(val, key)); },
  del(store, key) { return this.tx(store, 'readwrite', s => s.delete(key)); },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  keys(store) { return this.tx(store, 'readonly', s => s.getAllKeys()); },
};

/* ---------------- Estado global ---------------- */
const S = { rol: null, lic: null, dev: '', gracia: false, set: {}, pkg: null, cuentas: new Map(), maqPkg: new Map(), st: new Map(), stack: [], coordHasta: 0, urls: new Map(), filtroSec: 'TODAS', contab: { q: '', otros: false, vendidas: false, ubic: '' } };

async function saveSet() { await DB.put('kv', S.set, 'settings'); }
async function log(id, accion, detalle) { await DB.put('log', { ts: now(), verificador: S.set.verificador || '', planta: S.set.planta || '', id, accion, detalle: detalle || '' }); }

function indexar() {
  S.cuentas = new Map(); S.maqPkg = new Map();
  if (!S.pkg) return;
  S.pkg.cuentas.forEach(c => S.cuentas.set(c.cod, c));
  S.pkg.maquinas.forEach(m => S.maqPkg.set(m.id, m));
}
function base(id) { const m = S.maqPkg.get(id); if (m) return m; const st = S.st.get(id); return st && st.base ? st.base : null; }
function maquinasPlanta() {
  const out = S.pkg ? S.pkg.maquinas.slice() : [];
  for (const st of S.st.values()) if (st.nuevo && st.planta === S.set.planta) out.push(st.base);
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
function secciones() {
  const map = new Map();
  maquinasPlanta().forEach(b => { if (!map.has(b.seccion)) map.set(b.seccion, { id: b.seccion, nombres: new Set(), maq: [] }); const s = map.get(b.seccion); if (b.seccionNombre) s.nombres.add(b.seccionNombre); s.maq.push(b); });
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id)).map(s => ({ id: s.id, nombre: [...s.nombres].join(' / '), maq: s.maq }));
}
function defState(b) {
  return { id: b.id, planta: b.planta, seccion: b.seccion, nuevo: false, base: null, existe: null, placa: { serie: '', marca: '', modelo: '', anio: '', ilegible: false, motivoIlegible: '' },
    modeloFoto: null, estadoFisico: '', ubicacionOk: null, ubicacionNueva: '', obs: '', tecnico: { req: false, motivo: '' },
    vinculos: b.sug && b.sug.cod ? [{ cod: b.sug.cod, rol: 'PRINCIPAL', unidad: '', estado: 'ORIGINAL', origen: 'SUGERIDO', conf: b.sug.conf, motivo: '', reemplaza: '', ts: '' }] : [],
    sinCuenta: false, conciliar: null, moduloDe: '', codNuevo: '', sticker: { escaneado: false, ts: '' }, fotos: {}, verificador: '', actualizado: '', touched: false };
}
function getSt(id) { let st = S.st.get(id); if (!st) { const b = base(id); if (!b) return null; st = defState(b); } return st; }
async function guardar(st, accion, detalle) {
  st.touched = true; st.actualizado = now(); st.verificador = S.set.verificador || '';
  S.st.set(st.id, st); await DB.put('m', st);
  if (accion) await log(st.id, accion, detalle);
}
const activos = st => st.vinculos.filter(v => v.estado !== 'REEMPLAZADO' && v.estado !== 'RECHAZADO');

function estadoDe(st) {
  if (!st || !st.touched) return 'PENDIENTE';
  if (st.existe === false) return 'NO_ENCONTRADA';
  return faltantes(st).length ? 'EN_PROCESO' : (st.sticker.escaneado && st.fotos.STICKER ? ((st.conciliar || st.vinculos.some(v => v.estado === 'PROPUESTO') || st.tecnico.req) ? 'POR_CONCILIAR' : 'CERRADA') : 'CORROBORADA');
}
function faltantes(st) {
  const f = [];
  if (st.existe !== true) f.push('confirmar que existe');
  if (!(st.fotos.PLACA || (st.placa.ilegible && st.placa.motivoIlegible.trim()))) f.push('foto de la placa (o motivo de placa ilegible)');
  if (st.nuevo ? !st.fotos.MODELO : !(st.modeloFoto === 'ACTUAL' || (st.modeloFoto === 'NUEVA' && st.fotos.MODELO))) f.push('foto del modelo');
  if (!st.estadoFisico) f.push('estado físico');
  if (!st.conciliar && (activos(st).length ? st.vinculos.some(v => v.estado === 'ORIGINAL') : !st.sinCuenta)) f.push(activos(st).length ? 'confirmar o cambiar el código de activo' : 'elegir código de activo o marcar "sin código"');
  if (st.nuevo && !st.fotos.PROVISIONAL && !st.sticker.escaneado) f.push('foto del rótulo provisional');
  return f;
}

/* Índice de cuentas vinculadas (levantamiento + cambios de este teléfono) */
function vinculadas() {
  const map = new Map(); const add = (cod, id) => { if (!map.has(cod)) map.set(cod, new Set()); map.get(cod).add(id); };
  (S.pkg ? S.pkg.vinculosLevantamiento || [] : []).forEach(v => { if (!S.st.has(v.id)) add(v.cod, v.id); });
  for (const st of S.st.values()) activos(st).forEach(v => add(v.cod, st.id));
  return map;
}
function semaforo(st, b, c) {
  if (!c) return 'gris';
  const serie = serieUtil(st.placa.serie) || serieUtil(b.serie), cs = serieUtil(c.serie);
  if (serie && cs) return (serie === cs || (serie.length >= 4 && cs.length >= 4 && (serie.includes(cs) || cs.includes(serie)))) ? 'verde' : 'rojo';
  const mk = norm(st.placa.marca || b.marca), cm = norm(c.marca || c.fabricante), md = norm(st.placa.modelo || b.modelo), cmd = norm(c.modelo);
  const okM = mk && cm && (mk.includes(cm) || cm.includes(mk)), okMd = md && cmd && (md.includes(cmd) || cmd.includes(md));
  if (okM || okMd) return 'amarillo';
  if (mk && cm && md && cmd) return 'rojo';
  return 'gris';
}
function alertasCuenta(c, st, v, vinc) {
  const a = [];
  if (!c) { a.push(['bad', 'La cuenta no existe en la Consulta de Cortyvis.']); return a; }
  if (c.estadoLibros === 'VENDIDO') a.push(['bad', 'Vendido según libros, pero presente en planta (fecha de venta ' + esc(c.fVenta) + '). Requiere aprobación del coordinador.']);
  if (c.grupo !== '0003' && c.grupo !== '0004') a.push(['warn', 'Fuera del universo principal: grupo ' + esc(c.grupo) + ' ' + esc(c.grupoNombre || '') + '. Requiere aprobación.']);
  if (c.estadoLibros === 'DEPRECIADO') a.push(['info', 'Totalmente depreciado: vida útil cumplida el ' + esc(c.fDesinc) + '. Verificar igual.']);
  if (c.estadoLibros === 'SIN MODULO') a.push(['warn', 'La cuenta no figura en el Módulo de activos.']);
  const otros = [...(vinc.get(c.cod) || [])].filter(x => x !== st.id);
  if (v.rol !== 'UNIDAD' && otros.length) a.push(['warn', 'Esta cuenta también está vinculada a: ' + otros.map(esc).join(', ') + '. Si son varias máquinas de una misma cuenta, use el rol "Unidad".']);
  if (c.cantidad > 1 || v.rol === 'UNIDAD') { const n = (vinc.get(c.cod) || new Set()).size; a.push([n === c.cantidad ? 'info' : 'warn', 'Cuenta agrupada: ' + n + ' encontrada(s) de ' + c.cantidad + ' según libros.']); }
  return a;
}
const requiereAprob = c => !c || c.estadoLibros === 'VENDIDO' || c.estadoLibros === 'SIN MODULO' || (c.grupo !== '0003' && c.grupo !== '0004');

/* ---------------- Fotos ---------------- */
function comprimir(file, max = 1600, q = 0.8) {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      let w = img.naturalWidth, h = img.naturalHeight; const k = Math.min(1, max / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k);
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url); cv.toBlob(b => b ? res(b) : rej(new Error('No se pudo procesar la foto')), 'image/jpeg', q);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Formato de foto no soportado')); };
    img.src = url;
  });
}
function tomarFoto(id, tipo) {
  const inp = $('#fileCam'); inp.value = '';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      toast('Guardando foto…');
      const blob = await comprimir(f);
      const key = id + '_' + tipo;
      await DB.put('fotos', { blob, ts: now(), exportado: false }, key);
      if (S.urls.has(key)) { URL.revokeObjectURL(S.urls.get(key)); S.urls.delete(key); }
      const st = getSt(id); st.fotos[tipo] = true;
      if (tipo === 'MODELO' && !st.nuevo) st.modeloFoto = 'NUEVA';
      await guardar(st, 'FOTO_' + tipo, Math.round(blob.size / 1024) + ' KB');
      toast('Foto guardada'); render();
    } catch (e) { alerta('No se pudo guardar la foto', esc(e.message)); }
  };
  inp.click();
}
async function urlFoto(key) {
  if (S.urls.has(key)) return S.urls.get(key);
  const r = await DB.get('fotos', key); if (!r) return '';
  const u = URL.createObjectURL(r.blob); S.urls.set(key, u); return u;
}

/* ---------------- UI helpers ---------------- */
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => { t.style.display = 'none'; }, 2200); }
function modal(html, onMount) {
  const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = '<div class="sheet">' + html + '</div>';
  m.addEventListener('click', e => { if (e.target === m) m.remove(); });
  document.body.appendChild(m); if (onMount) onMount(m); return m;
}
function alerta(titulo, html) { const m = modal('<h2>' + esc(titulo) + '</h2><div style="margin-bottom:12px">' + html + '</div><button class="btn block" data-x>Entendido</button>'); m.querySelector('[data-x]').onclick = () => m.remove(); }
function confirmar(titulo, html, okTxt) {
  return new Promise(res => {
    const m = modal('<h2>' + esc(titulo) + '</h2><div style="margin-bottom:12px">' + html + '</div><div class="row"><button class="btn sec grow" data-n>Cancelar</button><button class="btn grow" data-s>' + esc(okTxt || 'Aceptar') + '</button></div>');
    m.querySelector('[data-n]').onclick = () => { m.remove(); res(false); };
    m.querySelector('[data-s]').onclick = () => { m.remove(); res(true); };
  });
}
function pedirMotivo(titulo, extra) {
  return new Promise(res => {
    const m = modal('<h2>' + esc(titulo) + '</h2>' + (extra || '') + '<label class="f">Motivo</label><select id="mSel">' + MOTIVOS.map(x => '<option>' + esc(x) + '</option>').join('') + '</select><label class="f">Detalle</label><textarea id="mTxt" placeholder="Explique brevemente"></textarea><div class="row" style="margin-top:12px"><button class="btn sec grow" data-n>Cancelar</button><button class="btn grow" data-s>Guardar</button></div>');
    m.querySelector('[data-n]').onclick = () => { m.remove(); res(null); };
    m.querySelector('[data-s]').onclick = () => {
      const sel = m.querySelector('#mSel').value, txt = m.querySelector('#mTxt').value.trim();
      if (sel.startsWith('Otro') && !txt) { toast('Detalle el motivo'); return; }
      m.remove(); res(txt ? sel + ': ' + txt : sel);
    };
  });
}
function chip(e) { return '<span class="chip st-' + e + '">' + ESTADOS[e] + '</span>'; }
function setHeader(t, sub) { $('#hTitle').textContent = t; $('#hSub').textContent = sub || ((S.set.planta ? 'Planta ' + S.set.planta.slice(1) : '') + (S.set.verificador ? ' · ' + S.set.verificador : '')); $('#hBack').classList.toggle('hide', S.stack.length < 2); }
function go(name, params, replace) { if (replace) S.stack.pop(); S.stack.push({ name, params: params || {} }); render(); window.scrollTo(0, 0); }
function back() { if (S.stack.length > 1) { S.stack.pop(); render(); } }
function tabRoot(name) { S.stack = [{ name, params: {} }]; render(); window.scrollTo(0, 0); }

/* ---------------- Render ---------------- */
const TABS = { CAMPO: ['secciones', 'contabilidad', 'coordinador', 'exportar'], CONSULTA: ['tablero', 'secciones', 'contabilidad'], VENCIDA: ['exportar'] };
const esRO = () => S.rol === 'CONSULTA';
async function render() {
  document.body.classList.toggle('ro', esRO());
  document.body.classList.toggle('pc', window.innerWidth >= 1000);
  const libres = ['licencia', 'consultaqr'];
  let v = S.stack[S.stack.length - 1] || { name: 'licencia', params: {} };
  if (!S.rol) { if (!libres.includes(v.name)) S.stack = [{ name: 'licencia', params: {} }]; }
  else if (S.rol === 'VENCIDA') { if (![...libres, 'exportar'].includes(v.name)) S.stack = [{ name: 'licencia', params: {} }]; }
  else {
    const listo = S.pkg && S.set.verificador;
    if (!listo && !['inicio', 'licencia', 'ajustes'].includes(v.name)) S.stack = [{ name: 'inicio', params: {} }];
  }
  v = S.stack[S.stack.length - 1];
  const tabs = S.rol && (S.rol === 'VENCIDA' || (S.pkg && S.set.verificador)) ? TABS[S.rol] : [];
  $('#tabs').classList.toggle('hide', !tabs.length || libres.includes(v.name) || v.name === 'inicio');
  document.querySelectorAll('#tabs button').forEach(b => { b.classList.toggle('hide', !tabs.includes(b.dataset.t)); b.classList.toggle('on', b.dataset.t === S.stack[0].name); });
  $('#fab').classList.toggle('hide', !tabs.length || !['secciones', 'seccion', 'ficha', 'tablero'].includes(v.name));
  const views = { inicio: vInicio, ajustes: vAjustes, secciones: vSecciones, seccion: vSeccion, ficha: vFicha, contabilidad: vContabilidad, coordinador: vCoordinador, exportar: vExportar,
    tablero: vTablero, licencia: vLicencia, consultaqr: vConsultaQR };
  await views[v.name](v.params);
}

/* ---------------- Licencia ---------------- */
const b64uDec = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
async function idDispositivo() {
  let id = await DB.get('kv', 'dispositivo');
  if (!id) { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = crypto.getRandomValues(new Uint8Array(12)); id = [...r].map(x => a[x % a.length]).join('').replace(/(.{4})(.{4})(.{4})/, '$1-$2-$3'); await DB.put('kv', id, 'dispositivo'); }
  return id;
}
async function verificarLicencia(codigo) {
  const [p, s] = String(codigo || '').trim().split('.'); if (!p || !s) throw new Error('El código está incompleto.');
  const bytes = b64uDec(p); const key = await crypto.subtle.importKey('jwk', LIC.pub, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64uDec(s), bytes);
  if (!ok) throw new Error('El código no es válido.');
  const l = JSON.parse(new TextDecoder().decode(bytes));
  if (l.d !== S.dev) throw new Error('El código es de otro dispositivo (' + l.d + '). Este dispositivo es ' + S.dev + '.');
  l.vencida = new Date().toISOString().slice(0, 10) > l.x; return l;
}
async function aplicarLicencia() {
  S.lic = null; S.rol = null; S.gracia = false;
  const cod = await DB.get('kv', 'licencia');
  if (cod) { try { S.lic = await verificarLicencia(cod); } catch (e) { S.lic = null; } }
  const hoy = new Date().toISOString().slice(0, 10);
  if (S.lic && !S.lic.vencida) S.rol = S.lic.r;
  else if (S.lic && S.lic.vencida && S.lic.r === 'CAMPO') S.rol = 'VENCIDA';
  else if (!S.lic && S.set.planta && S.st.size > 0 && S.set.verificador && hoy <= LIC.graciaHasta) { S.rol = 'CAMPO'; S.gracia = true; }
  if (S.rol === 'CONSULTA' && !S.set.verificador && S.lic) { S.set.verificador = S.lic.n; await saveSet(); }
}
function vLicencia() {
  setHeader('Licencia de uso', LIC.titular + ' · Verificación de activos');
  const l = S.lic, dias = l ? Math.ceil((new Date(l.x + 'T23:59:59') - new Date()) / 86400000) : 0;
  const asunto = encodeURIComponent('Solicitud de licencia · App de activos fijos');
  $('#app').innerHTML = `
  <div class="card"><h3>Este dispositivo</h3>
    <div style="font-size:24px;font-weight:700;letter-spacing:2px;color:var(--esm);text-align:center;margin:6px 0">${esc(S.dev)}</div>
    ${l ? `<div class="alert ${l.vencida ? 'bad' : 'info'}">Licencia ${esc(ROL_TXT[l.r] || l.r)} para <b>${esc(l.n)}</b> · ${l.vencida ? 'venció el ' + esc(l.x) : 'vigente hasta ' + esc(l.x) + ' (' + dias + ' días)'}</div>`
      : S.gracia ? `<div class="alert">Período de gracia hasta ${esc(LIC.graciaHasta)}. Solicite su licencia.</div>` : '<p class="muted">Este dispositivo no tiene licencia.</p>'}
    ${S.rol === 'VENCIDA' ? '<div class="alert">Su avance está guardado. Puede exportarlo mientras renueva la licencia.</div>' : ''}</div>
  <div class="card"><h3>1. Solicitar o renovar la autorización</h3>
    <p class="muted">Se envía por correo a ${esc(LIC.correo)}. La licencia dura 30 días y se renueva por un período igual.</p>
    <input type="text" id="lNom" placeholder="Nombre y cargo (p. ej. Contadora general)" value="${esc(l ? l.n : S.set.verificador || '')}">
    <a class="btn sec block" id="lMail" style="margin-top:8px;text-decoration:none" href="#">Solicitar por correo</a></div>
  <div class="card"><h3>2. Ingresar el código recibido</h3>
    <textarea id="lCod" placeholder="Pegue aquí el código de licencia" style="min-height:90px;font-size:13px"></textarea>
    <button class="btn block" id="lAct" style="margin-top:8px">Activar</button></div>
  ${S.rol && S.rol !== 'VENCIDA' ? '<button class="btn sec block" id="lVolver" style="margin-bottom:10px">Volver a la app</button>' : ''}
  ${S.rol === 'VENCIDA' ? '<button class="btn sec block" id="lExp" style="margin-bottom:10px">Exportar mi avance</button>' : ''}
  <button class="btn sec block" id="lQR">Consulta de código (sin licencia)</button>
  <p class="muted" style="text-align:center">Versión ${APP_VER}</p>`;
  $('#lMail').onclick = e => { e.preventDefault(); const n = $('#lNom').value.trim(); if (!n) { toast('Escriba su nombre y cargo'); return; }
    const body = encodeURIComponent(`Solicito ${l ? 'la renovación de la' : 'una'} licencia de la app de activos fijos.\n\nNombre y cargo: ${n}\nID del dispositivo: ${S.dev}\nEquipo: ${navigator.userAgent.slice(0, 120)}\nFecha: ${new Date().toLocaleString('es-EC')}`);
    location.href = `mailto:${LIC.correo}?subject=${asunto}&body=${body}`; };
  $('#lAct').onclick = async () => {
    try { const lic = await verificarLicencia($('#lCod').value); if (lic.vencida) throw new Error('Ese código ya venció (' + lic.x + ').');
      await DB.put('kv', $('#lCod').value.trim(), 'licencia'); await aplicarLicencia(); await log('', 'LICENCIA', lic.r + ' ' + lic.n + ' hasta ' + lic.x);
      alerta('Licencia activada', `${esc(ROL_TXT[lic.r] || lic.r)} para <b>${esc(lic.n)}</b>, vigente hasta ${esc(lic.x)}.`); S.stack = [{ name: S.pkg && S.set.verificador ? (S.rol === 'CONSULTA' ? 'tablero' : 'secciones') : 'inicio', params: {} }]; render();
    } catch (e) { alerta('No se pudo activar', esc(e.message)); } };
  if ($('#lVolver')) $('#lVolver').onclick = () => tabRoot(S.pkg && S.set.verificador ? (S.rol === 'CONSULTA' ? 'tablero' : 'secciones') : 'inicio');
  if ($('#lExp')) $('#lExp').onclick = () => tabRoot('exportar');
  $('#lQR').onclick = () => go('consultaqr');
}
/* Consulta gratuita: muestra solo el código de activo asignado a una máquina */
function vConsultaQR(p) {
  setHeader('Consulta de código', 'Sin licencia · solo lectura');
  const buscar = code => { code = String(code || '').trim().toUpperCase(); S.qr = code; render(); };
  const code = S.qr || ''; const b = code ? base(code) : null; const st = b ? S.st.get(code) : null;
  let res = '';
  if (code && !S.pkg) res = '<div class="alert">Primero cargue el paquete de la planta.</div>';
  else if (code && !b) res = `<div class="alert">El código <b>${esc(code)}</b> no está en el paquete cargado.</div>`;
  else if (b) {
    const v = st ? activos(st).find(x => x.rol === 'PRINCIPAL') : null; const cod = v ? v.cod : (b.sug && b.sug.cod) || ''; const c = cod ? S.cuentas.get(cod) : null;
    const est = st && estadoDe(st) === 'CERRADA' ? 'Conciliado' : 'Pendiente de conciliación';
    res = `<div class="card"><div class="kv"><span>Máquina</span><span><b>${esc(b.id)}</b> · ${esc(b.desc)}</span><span>Sección</span><span>${esc(b.seccion)} ${esc(b.seccionNombre)}</span>
      <span>Código de activo</span><span><b>${esc(cod) || '—'}</b></span><span>Nombre contable</span><span>${c ? esc(c.nombre) : '—'}</span><span>Estado</span><span>${est}</span></div></div>`;
  }
  $('#app').innerHTML = `<div class="card"><p class="muted" style="margin-top:0">Muestra el código de activo contable de una máquina. ${S.pkg ? 'Paquete: Planta ' + esc(S.pkg.meta.planta.slice(1)) : ''}</p>
    <div class="row"><input type="text" id="qC" class="grow" placeholder="P1-S01-0001" value="${esc(code)}" autocapitalize="characters" style="flex:1"><button class="btn" id="qB">Buscar</button></div>
    <div class="row" style="margin-top:8px"><button class="btn sec grow" id="qS">Escanear QR</button><button class="btn sec grow" id="qP">${S.pkg ? 'Cambiar paquete' : 'Cargar paquete'}</button></div></div>${res}
    <button class="btn sec block" id="qV">← Volver</button>`;
  $('#qB').onclick = () => buscar($('#qC').value); $('#qS').onclick = () => escanear(buscar);
  $('#qP').onclick = async () => { await cargarPaquete(true); }; $('#qV').onclick = () => { S.qr = ''; S.stack = [{ name: S.rol ? 'inicio' : 'licencia', params: {} }]; render(); };
}

/* ----- Inicio / configuración ----- */
function vInicio() {
  setHeader('Verificación de activos', 'L´Arkad · Cortyvis 2026');
  const app = $('#app');
  app.innerHTML = `
  <div class="card"><h3>1. Cargar el paquete de la planta</h3>
    <p class="muted">Archivo <b>Paquete_Cortyvis_P1.json</b> o <b>P2.json</b>. Cárguelo con Wi-Fi; después la app funciona sin internet.</p>
    ${S.pkg ? `<div class="alert info">Paquete cargado: Planta ${esc(S.pkg.meta.planta.slice(1))} · ${S.pkg.meta.maquinas} máquinas · ${S.pkg.meta.cuentas} cuentas · generado ${esc(S.pkg.meta.generado)}</div>` : ''}
    ${S.pkg && (S.pkg.meta.version || 1) < 2 ? '<div class="alert bad">Este paquete es de la versión anterior (sin enlace sugerido). Cargue el paquete nuevo.</div>' : ''}
    <button class="btn ${S.pkg ? 'sec' : ''} block" id="bPkg" style="margin-top:10px">${S.pkg ? 'Cargar otro paquete' : 'Elegir archivo del paquete'}</button>
  </div>
  <div class="card"><h3>2. Nombre del verificador</h3>
    <input type="text" id="iVer" placeholder="Ej.: Verificador 1 · Nombre" value="${esc(S.set.verificador || '')}">
    <button class="btn block" id="bVer" style="margin-top:10px" ${S.pkg ? '' : 'disabled'}>Empezar</button>
  </div>
  <div class="card"><h3>${esRO() ? '3. Cargar el avance (ZIP)' : 'Restaurar un avance'}</h3><p class="muted">${esRO() ? 'Cargue el ZIP de avance que le envía L´Arkad (primero el inicial y luego los diarios).' : 'Solo si cambió de teléfono o borró los datos, o para recibir el avance consolidado: elija el ZIP.'}</p>
    <button class="btn sec block" id="bRest">${esRO() ? 'Cargar avance (ZIP)' : 'Restaurar desde ZIP'}</button></div>
  ${S.gracia ? `<div class="alert">Período de gracia hasta ${esc(LIC.graciaHasta)}: solicite su licencia en Ajustes → Licencia.</div>` : ''}
  <button class="btn sec block" id="bLic" style="margin-bottom:10px">Licencia (${esc(S.lic ? ROL_TXT[S.lic.r] + ' · hasta ' + S.lic.x : S.gracia ? 'período de gracia' : 'sin licencia')})</button>
  <p class="muted" style="text-align:center">Versión ${APP_VER} · Dispositivo ${esc(S.dev)} · Los datos se guardan solo en este dispositivo.</p>`;
  $('#bPkg').onclick = () => cargarPaquete();
  $('#bRest').onclick = restaurar;
  $('#bLic').onclick = () => go('licencia');
  $('#bVer').onclick = async () => {
    const n = $('#iVer').value.trim(); if (!n) { toast('Escriba su nombre'); return; }
    S.set.verificador = n; await saveSet(); tabRoot(esRO() ? 'tablero' : 'secciones');
  };
}
function elegirArchivo(accept) {
  return new Promise(res => { const inp = $('#fileAny'); inp.value = ''; inp.accept = accept; inp.onchange = () => res(inp.files[0] || null); inp.click(); });
}
async function cargarPaquete() {
  const f = await elegirArchivo('.json,application/json'); if (!f) return;
  try {
    toast('Leyendo paquete…');
    const pkg = JSON.parse(await f.text());
    if (!pkg.meta || pkg.meta.tipo !== 'CORTYVIS-PAQUETE') throw new Error('El archivo no es un paquete de la app.');
    await DB.put('kv', pkg, 'pkg_' + pkg.meta.planta);
    S.set.planta = pkg.meta.planta; S.set.paquetes = [...new Set([...(S.set.paquetes || []), pkg.meta.planta])]; await saveSet();
    S.pkg = pkg; indexar(); toast('Paquete de la Planta ' + pkg.meta.planta.slice(1) + ' cargado'); if (S.rol === 'CONSULTA' && !S.set.verificador && S.lic) { S.set.verificador = S.lic.n; await saveSet(); } render();
  } catch (e) { alerta('No se pudo cargar el paquete', esc(e.message)); }
}
function vAjustes() {
  setHeader('Ajustes');
  const otras = (S.set.paquetes || []).filter(p => p !== S.set.planta);
  $('#app').innerHTML = `
  <div class="card"><h3>Verificador</h3><input type="text" id="iVer" value="${esc(S.set.verificador || '')}"><button class="btn sec block" id="bVer" style="margin-top:8px">Guardar nombre</button></div>
  <div class="card"><h3>Planta activa: ${esc(S.set.planta || '')}</h3>
    ${otras.map(p => `<button class="btn sec block" data-pl="${p}" style="margin-bottom:8px">Cambiar a la Planta ${p.slice(1)}</button>`).join('')}
    <button class="btn sec block" id="bPkg">Cargar otro paquete</button></div>
  <div class="card"><h3>${esRO() ? 'Avance' : 'Respaldo'}</h3><button class="btn sec block" id="bRest">${esRO() ? 'Cargar avance (ZIP)' : 'Restaurar desde ZIP'}</button></div>
  <div class="card"><h3>Licencia</h3><p class="muted">${esc(S.lic ? ROL_TXT[S.lic.r] + ' · ' + S.lic.n + ' · vigente hasta ' + S.lic.x : S.gracia ? 'Período de gracia hasta ' + LIC.graciaHasta : 'Sin licencia')} · Dispositivo ${esc(S.dev)}</p><button class="btn sec block" id="bLic">Ver / renovar licencia</button></div>
  <div class="card"><h3>Almacenamiento</h3><p class="muted" id="stor">Calculando…</p></div>
  <p class="muted" style="text-align:center">Versión ${APP_VER}</p>`;
  $('#bVer').onclick = async () => { const n = $('#iVer').value.trim(); if (n) { S.set.verificador = n; await saveSet(); toast('Guardado'); setHeader('Ajustes'); } };
  $('#bPkg').onclick = () => cargarPaquete(); $('#bRest').onclick = restaurar; $('#bLic').onclick = () => go('licencia');
  document.querySelectorAll('[data-pl]').forEach(b => b.onclick = async () => { const p = await DB.get('kv', 'pkg_' + b.dataset.pl); if (!p) return; S.pkg = p; S.set.planta = b.dataset.pl; await saveSet(); indexar(); tabRoot(esRO() ? 'tablero' : 'secciones'); });
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { $('#stor').textContent = 'Usado: ' + (e.usage / 1048576).toFixed(1) + ' MB de ' + (e.quota / 1048576).toFixed(0) + ' MB disponibles.'; });
}

/* ----- Secciones ----- */
function conteo(lista) {
  const c = { PENDIENTE: 0, EN_PROCESO: 0, CORROBORADA: 0, ETIQUETADA_PEND: 0, POR_CONCILIAR: 0, CERRADA: 0, NO_ENCONTRADA: 0 };
  lista.forEach(b => c[estadoDe(S.st.get(b.id))]++); return c;
}
function barra(c, total) {
  const seg = [['CERRADA', '#2E7D4F'], ['POR_CONCILIAR', '#7B5EA7'], ['ETIQUETADA_PEND', '#D98E2B'], ['CORROBORADA', '#3B82B5'], ['NO_ENCONTRADA', '#B3261E'], ['EN_PROCESO', '#E0B54A']];
  return '<div class="bar">' + seg.map(([k, col]) => c[k] ? `<i style="width:${100 * c[k] / total}%;background:${col}"></i>` : '').join('') + '</div>';
}
function vSecciones() {
  setHeader('Planta ' + S.set.planta.slice(1));
  const secs = secciones(), todas = maquinasPlanta(), c = conteo(todas);
  const cierres = S.set.secciones || {};
  $('#app').innerHTML = `
  <div class="card"><div class="row"><div class="grow"><b>${todas.length} máquinas</b> <span class="muted">· ${c.CERRADA} cerradas · ${c.POR_CONCILIAR + c.ETIQUETADA_PEND} por conciliar · ${c.CORROBORADA} sin sticker · ${c.NO_ENCONTRADA} no encontradas · ${c.PENDIENTE + c.EN_PROCESO} por revisar</span></div><button class="btn sec small" id="bAj">Ajustes</button></div>
    <div style="margin-top:8px">${barra(c, todas.length)}</div>
    <input type="search" id="q" placeholder="Buscar por código, código L´Arkad, serie o descripción" style="margin-top:10px">
    <div id="res" class="list"></div></div>
  <div class="card list">${secs.map(s => { const k = conteo(s.maq); const ci = cierres[S.set.planta + '-' + s.id] || {};
    return `<div class="secitem" data-sec="${s.id}"><span class="n">${s.id}</span><div class="grow"><div><b>${esc(s.nombre)}</b> ${ci.final ? '<span class="tag">Cierre final</span>' : ci.parcial ? '<span class="tag">Cierre parcial</span>' : ''}</div>
      <div class="muted">${s.maq.length} máq. · ${k.CERRADA} cerradas · ${k.POR_CONCILIAR} por conciliar · ${k.PENDIENTE + k.EN_PROCESO} por revisar</div><div style="margin-top:5px">${barra(k, s.maq.length)}</div></div><span>›</span></div>`; }).join('')}</div>`;
  $('#bAj').onclick = () => go('ajustes');
  document.querySelectorAll('[data-sec]').forEach(e => e.onclick = () => go('seccion', { sec: e.dataset.sec }));
  $('#q').oninput = () => {
    const q = norm($('#q').value); const r = $('#res');
    if (q.length < 2) { r.innerHTML = ''; return; }
    const hits = todas.filter(b => [b.id, b.codOrig, b.serie, b.desc, b.codContOrig, b.sug && b.sug.cod, b.marca].some(x => norm(x).includes(q))).slice(0, 25);
    r.innerHTML = hits.map(itemMaq).join('') || '<p class="muted">Sin resultados</p>'; ligarItems(r);
  };
}
function itemMaq(b) {
  const st = S.st.get(b.id), e = estadoDe(st);
  const alerta = st && (st.tecnico.req || st.vinculos.some(v => v.estado === 'PROPUESTO')) ? ' ⚠' : '';
  return `<div class="it" data-id="${esc(b.id)}">${b.thumb ? `<img src="${b.thumb}" alt="">` : '<img alt="">'}<div class="grow"><div><b>${esc(b.id)}</b>${st && st.nuevo ? '<span class="tag">Nueva</span>' : ''}${alerta}</div><div class="muted">${esc(b.desc || '(sin descripción)')} · ${esc(b.marca || '')} ${esc(b.serie ? '· S/N ' + b.serie : '')}</div></div>${chip(e)}</div>`;
}
function ligarItems(root) { root.querySelectorAll('[data-id]').forEach(e => e.onclick = () => go('ficha', { id: e.dataset.id })); }
function vSeccion(p) {
  const sec = secciones().find(s => s.id === p.sec) || { id: p.sec, nombre: '', maq: [] };
  setHeader(sec.id + ' · ' + sec.nombre);
  const f = S.filtroSec;
  const filtrar = b => { const st = S.st.get(b.id), e = estadoDe(st);
    if (f === 'PEND') return e === 'PENDIENTE' || e === 'EN_PROCESO';
    if (f === 'ALERT') return st && (st.tecnico.req || st.conciliar || st.vinculos.some(v => v.estado === 'PROPUESTO') || e === 'CORROBORADA' || e === 'ETIQUETADA_PEND' || e === 'POR_CONCILIAR');
    if (f === 'CERR') return e === 'CERRADA' || e === 'NO_ENCONTRADA';
    return true; };
  const lista = sec.maq.filter(filtrar);
  $('#app').innerHTML = `
  <div class="seg" style="margin-bottom:10px">${[['TODAS', 'Todas'], ['PEND', 'Por revisar'], ['ALERT', 'Por conciliar / seguim.'], ['CERR', 'Cerradas']].map(([k, t]) => `<button data-f="${k}" class="${f === k ? 'on' : ''}">${t}</button>`).join('')}</div>
  <div class="card list" id="lst">${lista.map(itemMaq).join('') || '<p class="muted">No hay máquinas en este filtro.</p>'}</div>
  <button class="btn sec block" id="bNueva">+ Registrar máquina nueva en ${esc(sec.id)}</button>`;
  document.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filtroSec = b.dataset.f; render(); });
  ligarItems($('#lst'));
  $('#bNueva').onclick = () => nuevaMaquina(sec.id, sec.nombre);
}
function siguienteId(sec) {
  let max = 0; maquinasPlanta().filter(b => b.seccion === sec).forEach(b => { const n = parseInt(b.id.split('-')[2], 10); if (n < 900 && n > max) max = n; });
  return S.set.planta + '-' + sec + '-' + String(max + 1).padStart(4, '0');
}
async function nuevaMaquina(sec, nombre, cuenta) {
  const id = siguienteId(sec);
  const ok = await confirmar('Registrar máquina nueva', `Se asignará el código <b>${esc(id)}</b> en la sección ${esc(sec)}.${cuenta ? '<br>Quedará vinculada a la cuenta <b>' + esc(cuenta.cod) + '</b> ' + esc(cuenta.nombre) + ' (propuesto).' : ''}<br><br>Escriba ese número en una cinta y péguela en la máquina; luego tome la foto del rótulo provisional.`, 'Registrar');
  if (!ok) return;
  const b = { id, planta: S.set.planta, seccion: sec, seccionNombre: nombre || '', codOrig: '', codContOrig: '', desc: cuenta ? cuenta.nombre : '', marca: cuenta ? cuenta.marca : '', modelo: cuenta ? cuenta.modelo : '', anio: '', serie: '', pais: '', estado: '', thumb: '' };
  const st = defState(b); st.nuevo = true; st.base = b; st.existe = true;
  if (cuenta) st.vinculos.push({ cod: cuenta.cod, rol: 'PRINCIPAL', unidad: '', estado: 'PROPUESTO', origen: 'NUEVO', motivo: 'Máquina encontrada en planta (Buscar en contabilidad)', reemplaza: '', ts: now() });
  await marcarConciliar(st, cuenta ? 'Máquina nueva, código candidato ' + cuenta.cod : 'Máquina nueva (no estaba en el primer levantamiento)');
  await guardar(st, 'MAQUINA_NUEVA', cuenta ? 'Vinculada a ' + cuenta.cod : '');
  go('ficha', { id });
}

/* ----- Ficha ----- */
async function vFicha(p) {
  const id = p.id, b = base(id); if (!b) { back(); return; }
  const st = getSt(id), e = estadoDe(S.st.get(id) ? st : null), vinc = vinculadas();
  setHeader(id, b.seccion + ' · ' + (b.seccionNombre || ''));
  const fu = {}; for (const t of ['PLACA', 'MODELO', 'STICKER', 'PROVISIONAL']) fu[t] = st.fotos[t] ? await urlFoto(id + '_' + t) : '';
  const falt = S.st.has(id) ? faltantes(st) : [];
  const vis = st.vinculos.filter(v => v.estado !== 'RECHAZADO');
  const inp = (k, lbl, val, dis) => `<div><label class="f">${lbl}</label><input type="text" data-k="${k}" value="${esc(val)}" ${dis ? 'disabled' : ''}></div>`;
  const tarjetaV = (v, i) => {
    const c = S.cuentas.get(v.cod); const sem = semaforo(st, b, c); const al = v.estado === 'REEMPLAZADO' ? [] : alertasCuenta(c, st, v, vinc);
    const fila = (lbl, a, bb) => { const na = norm(a), nb = norm(bb); const cls = na && nb ? (na === nb || na.includes(nb) || nb.includes(na) ? 'eq' : 'diff') : ''; return `<tr><td>${lbl}</td><td class="${cls}">${esc(a) || '—'}</td><td class="${cls}">${esc(bb) || '—'}</td></tr>`; };
    return `<div class="card" style="${v.estado === 'REEMPLAZADO' ? 'opacity:.55' : ''}">
      <div class="row"><div class="grow"><span class="sem ${sem}"></span><b>${esc(v.cod)}</b> <span class="tag">${ROLES[v.rol] || v.rol}${v.unidad ? ' ' + esc(v.unidad) : ''}</span> <span class="tag">${esc(ORIGEN[v.origen] || v.origen || '')}</span></div><span class="chip">${VEST[v.estado]}</span></div>
      ${v.origen === 'SUGERIDO' && v.conf ? `<div style="margin-top:6px"><span class="chip ${CONF_COL[v.conf] || ''}">Confianza ${esc(v.conf)}</span> <span class="muted">${esc(b.sug && b.sug.mot || '')}</span></div>` : ''}
      <div class="muted" style="margin:4px 0 6px">${c ? esc(c.nombre) + ' · Grupo ' + esc(c.grupo) + ' · ' + esc(c.estadoLibros) + ' · Libros ' + money(c.libros) : 'Cuenta no encontrada'}</div>
      ${c && v.estado !== 'REEMPLAZADO' ? `<table class="cmp"><tr><th></th><th>Planta (placa / levantamiento)</th><th>Cortyvis</th></tr>
        ${fila('Serie', st.placa.serie || b.serie, c.serie)}${fila('Marca', st.placa.marca || b.marca, c.marca || c.fabricante)}${fila('Modelo', st.placa.modelo || b.modelo, c.modelo)}
        <tr><td>Ubicación</td><td>${esc(b.seccionNombre)}</td><td>${esc(c.ubicacion || c.cc)}</td></tr><tr><td>Compra</td><td>${esc(st.placa.anio || b.anio) || '—'}</td><td>${esc(c.fechaCompra || c.fInc) || '—'}</td></tr></table>` : ''}
      ${al.map(([k, t]) => `<div class="alert ${k === 'warn' ? '' : k}">${t}</div>`).join('')}
      ${v.motivo ? `<div class="muted" style="margin-top:6px">Motivo: ${esc(v.motivo)}${v.reemplaza ? ' · reemplaza a ' + esc(v.reemplaza) : ''}</div>` : ''}
      ${v.estado === 'REEMPLAZADO' ? '' : `<div class="row" style="margin-top:8px">
        ${v.estado === 'ORIGINAL' ? `<button class="btn small" data-a="vconf" data-i="${i}" ${bloqueado(st, v) ? 'disabled' : ''}>Confirmar</button>` : ''}
        ${['ORIGINAL', 'CONFIRMADO', 'APROBADO'].includes(v.estado) ? `<button class="btn sec small" data-a="vcamb" data-i="${i}">Buscar otro código</button>` : ''}
        ${v.estado === 'PROPUESTO' || v.estado === 'CONFIRMADO' ?`<button class="btn sec small" data-a="vquitar" data-i="${i}">Deshacer</button>` : ''}</div>
        ${v.estado === 'ORIGINAL' && bloqueado(st, v) ? '<div class="muted" style="margin-top:6px">Para confirmar: escriba la serie de la placa y tome su foto (o marque placa ilegible con motivo).</div>' : ''}`}
    </div>`;
  };
  const ph = (t, lbl, btn) => `<div class="ph"><div class="lbl">${lbl}</div>${fu[t] ? `<img src="${fu[t]}" data-zoom="${fu[t]}">` : ''}<button class="btn ${fu[t] ? 'sec' : ''} small block" data-a="foto" data-t="${t}">${fu[t] ? 'Repetir' : btn}</button></div>`;
  $('#app').innerHTML = `
  <div class="card"><div class="row"><div class="grow"><b style="font-size:17px">${esc(id)}</b>${st.nuevo ? '<span class="tag">Nueva</span>' : ''}</div>${chip(e)}</div>
    ${falt.length && st.existe !== false ? `<div class="alert">Falta: ${falt.map(esc).join(' · ')}</div>` : ''}
    ${b.thumb ? `<img class="photo" style="margin-top:10px" src="${b.thumb}" data-zoom="${b.thumb}" alt="Foto del levantamiento">` : ''}
    <div class="kv" style="margin-top:10px">
      <span>Código L´Arkad</span><span>${esc(b.codOrig) || '—'}</span><span>Descripción</span><span>${esc(b.desc) || '—'}</span>
      <span>Marca / modelo</span><span>${esc(b.marca)} ${esc(b.modelo)}</span><span>Año · País</span><span>${esc(b.anio) || '—'} · ${esc(b.pais) || '—'}</span>
      <span>Serie</span><span>${esc(b.serie) || '—'}</span><span>Estado (1.ª visita)</span><span>${esc(b.estado) || '—'}</span>
      ${b.codContOrig ? `<span>Enlace 1.er levant.</span><span>${esc(b.codContOrig)} <span class="muted">(solo referencia)</span></span>` : ''}
      ${b.obsLevantamiento ? `<span>Obs.</span><span>${esc(b.obsLevantamiento)}</span>` : ''}</div></div>

  ${st.nuevo ? `<div class="card"><h3>Datos de la máquina nueva</h3><div class="grid2">
    <div style="grid-column:1/3"><label class="f">Descripción</label><input type="text" data-b="desc" value="${esc(b.desc)}"></div>
    ${['marca', 'modelo', 'anio', 'serie', 'pais'].map(k => `<div><label class="f">${{ marca: 'Marca', modelo: 'Modelo', anio: 'Año', serie: 'Serie', pais: 'País' }[k]}</label><input type="text" data-b="${k}" value="${esc(b[k])}"></div>`).join('')}</div></div>` : ''}

  <div class="card"><h3>1. ¿La máquina está en planta?</h3>
    <div class="seg"><button data-a="existe" data-v="1" class="${st.existe === true ? 'on' : ''}">Sí, está aquí</button><button data-a="existe" data-v="0" class="${st.existe === false ? 'on' : ''}">No encontrada</button></div>
    ${st.existe === false ? '<div class="alert">No pegue su sticker: guárdelo para devolverlo. Detalle en Observaciones dónde se buscó.</div>' : ''}</div>

  <div class="${st.existe === false ? 'hide' : ''}">
  <div class="card"><h3>2. Placa</h3>
    <div class="ph-row">${ph('PLACA', 'Foto de la placa', 'Tomar foto de la placa')}</div>
    <div class="grid2">${inp('placa.serie', 'Serie leída en la placa', st.placa.serie)}${inp('placa.marca', 'Marca', st.placa.marca)}${inp('placa.modelo', 'Modelo', st.placa.modelo)}${inp('placa.anio', 'Año', st.placa.anio)}</div>
    <label class="row" style="margin-top:10px;font-size:14px"><input type="checkbox" data-c="placa.ilegible" ${st.placa.ilegible ? 'checked' : ''}> La placa no existe o es ilegible</label>
    ${st.placa.ilegible ? `<input type="text" data-k="placa.motivoIlegible" placeholder="Motivo (obligatorio)" value="${esc(st.placa.motivoIlegible)}" style="margin-top:6px">` : ''}</div>

  <div class="card"><h3>3. Foto del modelo</h3>
    ${st.nuevo ? `<div class="ph-row">${ph('MODELO', 'Foto del modelo', 'Tomar foto')}</div>` : `
    <div class="seg"><button data-a="modelo" data-v="ACTUAL" class="${st.modeloFoto === 'ACTUAL' ? 'on' : ''}">Usar la foto actual</button><button data-a="modelo" data-v="NUEVA" class="${st.modeloFoto === 'NUEVA' ? 'on' : ''}">Tomar una nueva</button></div>
    ${st.modeloFoto === 'NUEVA' ? `<div class="ph-row" style="margin-top:8px">${ph('MODELO', 'Foto nueva del modelo', 'Tomar foto')}</div>` : ''}`}</div>

  <div class="card"><h3>4. Estado y ubicación</h3>
    <div class="seg">${EST_FIS.map(x => `<button data-a="estf" data-v="${x}" class="${st.estadoFisico === x ? 'on' : ''}">${x[0] + x.slice(1).toLowerCase()}</button>`).join('')}</div>
    <label class="f">Ubicación</label>
    <div class="seg"><button data-a="ubic" data-v="1" class="${st.ubicacionOk === true ? 'on' : ''}">Correcta (${esc(b.seccion)})</button><button data-a="ubic" data-v="0" class="${st.ubicacionOk === false ? 'on' : ''}">Está en otro lugar</button></div>
    ${st.ubicacionOk === false ? `<input type="text" data-k="ubicacionNueva" placeholder="¿Dónde está?" value="${esc(st.ubicacionNueva)}" style="margin-top:6px">` : ''}</div>

  <div class="card"><h3>5. Código de activo (contabilidad)</h3>
    ${b.sug && !b.sug.cod ? `<div class="alert ${b.sug.conf === 'SIN SUGERENCIA' ? 'bad' : ''}">${b.sug.conf === 'SIN SUGERENCIA' ? 'Sin sugerencia: ninguna cuenta de Cortyvis se parece. Registre bien los datos de la placa; se revisa en escritorio.' : 'Sin cuenta libre: las cuentas parecidas ya se sugirieron para otras máquinas. Revise las opciones o registre los datos de la placa.'}</div>` : ''}
    ${bloqueSerie(st)}
    ${st.conciliar ? `<div class="alert info" style="border-color:#7B5EA7">Enviada a conciliación ${esc(fmtFecha(st.conciliar.ts))}${st.conciliar.motivo ? ': ' + esc(st.conciliar.motivo) : ''}. El código se define con la contadora y el técnico.</div>
      <button class="btn sec small" data-a="desconc" style="margin-top:6px">Quitar de conciliación</button>`
      : (!activos(st).some(v => ['CONFIRMADO', 'APROBADO'].includes(v.estado)) ? `<button class="btn block" data-a="conc" style="margin-top:8px;background:#7B5EA7;border-color:#7B5EA7">Enviar a conciliación</button>
      <p class="muted" style="margin:4px 0 0">Úselo cuando no esté completamente seguro del código: la máquina queda lista en campo y el código se concilia al final.</p>` : '')}
    ${vis.length ? '' : `<label class="row" style="font-size:14px;margin-top:8px"><input type="checkbox" data-c="sinCuenta" ${st.sinCuenta ? 'checked' : ''}> Confirmo que no tiene código de activo (sobrante)</label>`}
  </div>
  ${vis.map(v => tarjetaV(v, st.vinculos.indexOf(v))).join('')}
  ${opcionesHtml(st, b)}
  <div class="row" style="margin-bottom:10px"><button class="btn sec grow" data-a="vadd">+ Agregar otro código</button></div>
  <div class="card"><h3>6. Otros datos</h3>
    ${inp('moduloDe', 'Es módulo de (código de la máquina principal)', st.moduloDe)}
    ${inp('codNuevo', 'Código nuevo (solo si se rehace la codificación)', st.codNuevo)}
    <label class="row" style="margin-top:10px;font-size:14px"><input type="checkbox" data-c="tecnico.req" ${st.tecnico.req ? 'checked' : ''}> Requiere técnico de Cortyvis</label>
    ${st.tecnico.req ? `<input type="text" data-k="tecnico.motivo" placeholder="¿Qué no cuadra?" value="${esc(st.tecnico.motivo)}" style="margin-top:6px">` : ''}
  </div>
  <div class="card"><h3>7. Etiquetado</h3>
    ${st.nuevo ? `<div class="ph-row" style="margin-bottom:8px">${ph('PROVISIONAL', 'Rótulo provisional (cinta)', 'Foto del rótulo')}</div>` : ''}
    ${st.sticker.escaneado ? `<div class="alert info">Sticker escaneado y verificado ${esc(fmtFecha(st.sticker.ts))}.</div>` : `<p class="muted">${st.nuevo ? 'Cuando tenga el sticker impreso, escanéelo aquí antes de pegarlo.' : 'Escanee el sticker antes de pegarlo: la app comprueba que corresponde a esta máquina.'}</p>`}
    <button class="btn ${st.sticker.escaneado ? 'sec' : ''} block" data-a="escSticker">${st.sticker.escaneado ? 'Volver a escanear' : 'Escanear sticker'}</button>
    ${st.sticker.escaneado ? `<div class="ph-row" style="margin-top:8px">${ph('STICKER', 'Foto del sticker pegado (visible)', 'Tomar foto del sticker')}</div>` : ''}
  </div>
  </div>
  <div class="card"><h3>Observaciones</h3><textarea data-k="obs" placeholder="Notas de la verificación">${esc(st.obs)}</textarea></div>
  ${st.actualizado ? `<p class="muted" style="text-align:center">Última modificación: ${esc(fmtFecha(st.actualizado))} · ${esc(st.verificador)}</p>` : ''}`;
  ligarFicha(id);
}
/* Confirmar un código sugerido de confianza MEDIA o BAJA exige antes la serie y la foto de la placa */
function bloqueado(st, v) { return v.origen === 'SUGERIDO' && v.conf !== 'ALTA' && !placaLista(st); }
const principal = st => st.vinculos.find(v => v.rol === 'PRINCIPAL' && ['ORIGINAL', 'CONFIRMADO', 'APROBADO', 'PROPUESTO'].includes(v.estado));
function bloqueSerie(st) {
  const s = serieUtil(st.placa.serie);
  if (!s) return '<p class="muted" style="margin:0">Al escribir la serie de la placa (sección 2), la app la busca en la contabilidad de Cortyvis.</p>';
  const hits = cuentasPorSerie(st.placa.serie), act = activos(st).map(v => v.cod);
  if (!hits.length) return `<div class="alert">La serie <b>${esc(st.placa.serie)}</b> no aparece en la contabilidad de Cortyvis.</div>`;
  if (hits.some(c => act.includes(c.cod))) return `<div class="alert info">La serie de la placa confirma el código <b>${esc(hits.find(c => act.includes(c.cod)).cod)}</b>.</div>`;
  return `<div class="alert">La serie <b>${esc(st.placa.serie)}</b> aparece en otro código:</div>` + hits.slice(0, 4).map(c =>
    `<div class="row" style="margin-top:6px"><div class="grow"><b>${esc(c.cod)}</b> <span class="tag">${esc(c.estadoLibros)}</span><div class="muted">${esc(c.nombre)}${c.serie ? ' · S/N ' + esc(c.serie) : ''}</div></div><button class="btn small" data-a="vserie" data-cod="${esc(c.cod)}">Usar este código</button></div>`).join('');
}
function opcionesHtml(st, b) {
  if (!b.sug) return '';
  const act = activos(st).map(v => v.cod);
  const ops = [...(b.sug.eq || []).map(cod => ({ cod, tipo: 'Equivalente' })), ...(b.sug.alts || []).map(a => ({ cod: a.cod, tipo: a.pts + ' pts' }))]
    .filter(o => !act.includes(o.cod) && S.cuentas.has(o.cod));
  if (!ops.length) return '';
  const vinc = vinculadas();
  const lista = ops.map(o => { const c = S.cuentas.get(o.cod); const otras = [...(vinc.get(o.cod) || [])].filter(x => x !== st.id);
    return `<div class="row" style="border-top:1px solid var(--lin);padding:8px 0"><div class="grow"><b>${esc(c.cod)}</b> <span class="tag">${esc(o.tipo)}</span> <span class="tag">${esc(c.estadoLibros)}</span>
      <div class="muted">${esc(c.nombre)}${c.serie ? ' · S/N ' + esc(c.serie) : ''}${c.modelo ? ' · ' + esc(c.modelo) : ''}${otras.length ? ' · sugerida para ' + otras.map(esc).join(', ') : ''}</div></div>
      <button class="btn sec small" data-a="velegir" data-cod="${esc(c.cod)}">Elegir</button></div>`; }).join('');
  const abierto = !(b.sug.conf === 'ALTA' && act.length);
  return `<div class="card"><details ${abierto ? 'open' : ''}><summary><b style="color:var(--esm)">Otras opciones sugeridas (${ops.length})</b></summary>
    <p class="muted" style="margin:6px 0">Equivalente = mismo puntaje que la sugerida: distinga con la serie o el modelo de la placa.</p>${lista}</details></div>`;
}
async function usarCodigo(id, cod, origen) {
  const st = getSt(id); const c = S.cuentas.get(cod); if (!c) return;
  if (origen === 'ELEGIDO_LISTA' && !st.fotos.PLACA && !(st.placa.ilegible && st.placa.motivoIlegible.trim())) { alerta('Primero la foto de la placa', 'Tome la foto de la placa antes de elegir otro código; es la evidencia del cambio.'); return; }
  const otras = [...(vinculadas().get(cod) || [])].filter(x => x !== id);
  if (otras.length && !await confirmar('Código ya sugerido para otra máquina', `<b>${esc(cod)}</b> está asignado a ${otras.map(esc).join(', ')}. Si lo usa aquí, esa máquina quedará con alerta y habrá que revisarla.`, 'Usar igual')) return;
  const ant = principal(st);
  if (ant) { ant.estado = 'REEMPLAZADO'; ant.ts = now(); }
  const apr = requiereAprob(c);
  const mot = (origen === 'SERIE_PLACA' ? 'La serie de la placa coincide con este código' : 'Elegido de las opciones sugeridas') + (apr ? ' · requiere aprobación (vendido, fuera del universo o sin Módulo)' : '');
  st.vinculos.push({ cod, rol: 'PRINCIPAL', unidad: '', estado: apr ? 'PROPUESTO' : 'CONFIRMADO', origen, motivo: mot, reemplaza: ant ? ant.cod : '', ts: now() });
  if (st.existe == null) st.existe = true; st.sinCuenta = false;
  if (apr) await marcarConciliar(st, 'Código ' + cod + ' vendido, fuera del universo o sin Módulo'); else if (!st.vinculos.some(x => x.estado === 'PROPUESTO')) st.conciliar = null;
  await guardar(st, 'CODIGO_' + origen, (ant ? ant.cod + ' → ' : '') + cod); render();
}
function setPath(o, path, val) { const ks = path.split('.'); let x = o; while (ks.length > 1) x = x[ks.shift()]; x[ks[0]] = val; }
function ligarFicha(id) {
  const app = $('#app');
  if (esRO()) { app.querySelectorAll('input,textarea,select').forEach(e => e.disabled = true); app.querySelectorAll('[data-zoom]').forEach(el => el.onclick = () => modal(`<img src="${el.dataset.zoom}" style="width:100%;border-radius:10px"><button class="btn block" style="margin-top:10px" onclick="this.closest('.modal').remove()">Cerrar</button>`)); return; }
  app.querySelectorAll('[data-k]').forEach(el => el.onchange = async () => { const st = getSt(id); setPath(st, el.dataset.k, el.value.trim()); if (el.dataset.k.startsWith('placa.') && !st.existe) st.existe = true; await guardar(st, 'EDITAR', el.dataset.k + ' = ' + el.value.trim()); render(); });
  app.querySelectorAll('[data-b]').forEach(el => el.onchange = async () => { const st = getSt(id); st.base[el.dataset.b] = el.value.trim(); await guardar(st, 'EDITAR', 'datos.' + el.dataset.b); });
  app.querySelectorAll('[data-c]').forEach(el => el.onchange = async () => { const st = getSt(id); setPath(st, el.dataset.c, el.checked); await guardar(st, 'EDITAR', el.dataset.c + ' = ' + el.checked); render(); });
  app.querySelectorAll('[data-zoom]').forEach(el => el.onclick = () => modal(`<img src="${el.dataset.zoom}" style="width:100%;border-radius:10px"><button class="btn block" style="margin-top:10px" onclick="this.closest('.modal').remove()">Cerrar</button>`));
  app.querySelectorAll('[data-a]').forEach(el => el.onclick = () => accion(id, el.dataset.a, el.dataset));
}
async function marcarConciliar(st, motivo) { st.conciliar = { ts: now(), motivo: motivo || '', por: S.set.verificador || '' }; if (st.existe == null) st.existe = true; }
async function accion(id, a, d) {
  if (esRO()) return;
  const st = getSt(id); const b = base(id);
  if (a === 'conc') {
    const m = modal(`<h2>Enviar a conciliación</h2><p>La máquina queda lista en campo (datos, fotos y sticker) y su código de activo se define al final con la contadora y el técnico.</p>
      <label class="f">Motivo (opcional)</label><select id="cS"><option>Sin serie en la contabilidad de Cortyvis</option><option>Varias cuentas iguales: no se distingue cuál es</option><option>Placa ilegible</option><option>No hay cuenta parecida (posible alta)</option><option>Datos de placa no coinciden con la cuenta</option><option>Otro</option></select>
      <textarea id="cT" placeholder="Detalle (opcional)" style="margin-top:6px"></textarea><div class="row" style="margin-top:12px"><button class="btn sec grow" data-n>Cancelar</button><button class="btn grow" data-s>Enviar</button></div>`);
    m.querySelector('[data-n]').onclick = () => m.remove();
    m.querySelector('[data-s]').onclick = async () => { const t = m.querySelector('#cT').value.trim(); const mot = m.querySelector('#cS').value + (t ? ': ' + t : ''); m.remove();
      await marcarConciliar(st, mot); await guardar(st, 'ENVIAR_CONCILIACION', mot); render(); };
    return;
  }
  if (a === 'desconc') { st.conciliar = null; await guardar(st, 'QUITAR_CONCILIACION', ''); return render(); }
  if (a === 'existe') { st.existe = d.v === '1'; await guardar(st, 'EXISTE', String(st.existe)); return render(); }
  if (a === 'modelo') { if (d.v === 'NUEVA') { st.modeloFoto = 'NUEVA'; await guardar(st); return tomarFoto(id, 'MODELO'); } st.modeloFoto = 'ACTUAL'; st.existe = st.existe == null ? true : st.existe; await guardar(st, 'FOTO_MODELO', 'Usa la foto actual'); return render(); }
  if (a === 'estf') { st.estadoFisico = d.v; if (st.existe == null) st.existe = true; await guardar(st, 'ESTADO', d.v); return render(); }
  if (a === 'ubic') { st.ubicacionOk = d.v === '1'; await guardar(st, 'UBICACION', d.v === '1' ? 'Correcta' : 'Otro lugar'); return render(); }
  if (a === 'foto') { if (st.existe == null) { st.existe = true; await guardar(st); } return tomarFoto(id, d.t); }
  if (a === 'vconf') {
    const v = st.vinculos[+d.i]; const c = S.cuentas.get(v.cod);
    if (bloqueado(st, v)) { alerta('Falta la placa', 'Para confirmar un código de confianza ' + esc(v.conf) + ', escriba la serie de la placa y tome su foto (o marque placa ilegible con motivo).'); return; }
    if (requiereAprob(c)) {
      if (!await confirmar('Este código se concilia', 'El código ' + esc(v.cod) + ' está vendido en libros, fuera del grupo 0003/0004 o sin Módulo. Quedará como <b>candidato</b> y la máquina pasará a conciliación con la contadora y el técnico.', 'Enviar a conciliación')) return;
      v.estado = 'PROPUESTO'; v.motivo = 'Candidato: vendido, fuera del universo o sin Módulo'; await marcarConciliar(st, 'Código ' + v.cod + ' vendido, fuera del universo o sin Módulo');
    } else { v.estado = 'CONFIRMADO'; if (!st.vinculos.some(x => x.estado === 'PROPUESTO')) st.conciliar = null; }
    v.ts = now(); await guardar(st, 'CUENTA_' + v.estado, v.cod); return render();
  }
  if (a === 'vcamb') {
    if (!st.fotos.PLACA && !(st.placa.ilegible && st.placa.motivoIlegible)) { alerta('Primero la foto de la placa', 'Para cambiar el código de activo, tome antes la foto de la placa como evidencia.'); return; }
    const v = st.vinculos[+d.i];
    const c = await buscarCuenta('Nuevo código de activo para ' + id, v.cod); if (!c) return;
    const m = await pedirMotivo('Cambiar ' + v.cod + ' → ' + c.cod); if (!m) return;
    v.estado = 'REEMPLAZADO'; v.ts = now();
    st.vinculos.push({ cod: c.cod, rol: v.rol, unidad: v.unidad, estado: 'PROPUESTO', origen: 'REASIGNADO', motivo: m, reemplaza: v.cod, ts: now() });
    await marcarConciliar(st, 'Código candidato ' + c.cod + ' por búsqueda manual: ' + m);
    await guardar(st, 'CUENTA_REASIGNADA', v.cod + ' → ' + c.cod + ' · ' + m); return render();
  }
  if (a === 'vquitar') {
    const v = st.vinculos[+d.i];
    if (v.origen === 'LEVANTAMIENTO' || v.origen === 'SUGERIDO') { v.estado = 'ORIGINAL'; v.motivo = ''; }
    else { st.vinculos.splice(+d.i, 1); if (v.reemplaza) { const o = st.vinculos.find(x => x.cod === v.reemplaza && x.estado === 'REEMPLAZADO'); if (o) o.estado = 'ORIGINAL'; } }
    await guardar(st, 'CUENTA_DESHACER', v.cod); return render();
  }
  if (a === 'velegir') return usarCodigo(id, d.cod, 'ELEGIDO_LISTA');
  if (a === 'vserie') return usarCodigo(id, d.cod, 'SERIE_PLACA');
  if (a === 'vadd') {
    const rol = await elegirRol(); if (!rol) return;
    const c = await buscarCuenta('Agregar código de activo (' + ROLES[rol] + ')'); if (!c) return;
    const m = await pedirMotivo('Agregar ' + c.cod); if (!m) return;
    let unidad = '';
    if (rol === 'UNIDAD') { let n = 0; for (const s of S.st.values()) s.vinculos.forEach(v => { if (v.cod === c.cod && v.rol === 'UNIDAD' && v.estado !== 'RECHAZADO') n = Math.max(n, parseInt((v.unidad || 'U0').slice(1), 10)); }); unidad = 'U' + String(n + 1).padStart(2, '0'); }
    if (st.existe == null) st.existe = true;
    st.sinCuenta = false;
    st.vinculos.push({ cod: c.cod, rol, unidad, estado: 'PROPUESTO', origen: 'AGREGADO', motivo: m, reemplaza: '', ts: now() });
    await marcarConciliar(st, 'Código adicional candidato ' + c.cod + ' (' + ROLES[rol] + '): ' + m);
    await guardar(st, 'CUENTA_AGREGADA', c.cod + ' ' + rol + ' ' + unidad + ' · ' + m); return render();
  }
  if (a === 'escSticker') {
    escanear(async code => {
      if (code !== id) { alerta('Este sticker no es de esta máquina', `Escaneó <b>${esc(code)}</b>, pero la ficha abierta es <b>${esc(id)}</b>.<br><br>No lo pegue. Busque el sticker correcto.`); return; }
      const pu = st.fotos.PLACA ? await urlFoto(id + '_PLACA') : '';
      const ok = await confirmar('Comprobar antes de pegar', `${pu ? `<img src="${pu}" class="photo">` : '<div class="alert">No hay foto de la placa.</div>'}<div class="kv" style="margin-top:8px"><span>Serie registrada</span><span><b>${esc(st.placa.serie || b.serie || '—')}</b></span><span>Marca / modelo</span><span>${esc(st.placa.marca || b.marca)} ${esc(st.placa.modelo || b.modelo)}</span></div><p>¿La placa de la máquina coincide con estos datos?</p>`, 'Sí, coincide');
      if (!ok) return;
      st.sticker = { escaneado: true, ts: now() }; if (st.existe == null) st.existe = true;
      await guardar(st, 'STICKER_VERIFICADO', code); render(); toast('Pegue el sticker y tome la foto');
    });
  }
}
function elegirRol() {
  return new Promise(res => {
    const m = modal('<h2>¿Qué relación tiene la cuenta con esta máquina?</h2>' + Object.entries(ROLES).map(([k, t]) => `<button class="btn sec block" data-r="${k}" style="margin-bottom:8px">${t}</button>`).join('') + '<p class="muted">Unidad: varias máquinas comparten una misma cuenta. Mejora o accesorio: una máquina con varias cuentas. Módulo: parte de una máquina registrada aparte.</p><button class="btn sec block" data-n>Cancelar</button>');
    m.querySelectorAll('[data-r]').forEach(b => b.onclick = () => { m.remove(); res(b.dataset.r); });
    m.querySelector('[data-n]').onclick = () => { m.remove(); res(null); };
  });
}
function buscarCuenta(titulo, excluir) {
  return new Promise(res => {
    let otros = false;
    const m = modal(`<h2>${esc(titulo)}</h2><input type="search" id="bq" placeholder="Código, nombre, marca o serie"><label class="row" style="font-size:14px;margin:8px 0"><input type="checkbox" id="bo"> Incluir otros grupos (fuera de 0003 y 0004)</label><div id="br" class="list"></div><button class="btn sec block" data-n style="margin-top:10px">Cancelar</button>`);
    const vinc = vinculadas();
    const pintar = () => {
      const q = norm(m.querySelector('#bq').value);
      let l = [...S.cuentas.values()].filter(c => c.cod !== excluir && (otros || c.grupo === '0003' || c.grupo === '0004'));
      if (q) l = l.filter(c => [c.cod, c.nombre, c.marca, c.serie, c.modelo, c.ubicacion].some(x => norm(x).includes(q)));
      m.querySelector('#br').innerHTML = l.slice(0, 60).map(c => { const v = vinc.get(c.cod);
        return `<div class="it" data-c="${esc(c.cod)}"><div class="grow"><div><b>${esc(c.cod)}</b> <span class="tag">${esc(c.estadoLibros)}</span>${c.grupo !== '0003' && c.grupo !== '0004' ? '<span class="tag">Grupo ' + esc(c.grupo) + '</span>' : ''}</div><div>${esc(c.nombre)}</div><div class="muted">${esc(c.marca)} ${c.serie ? '· S/N ' + esc(c.serie) : ''} · ${esc(c.ubicacion || c.cc)}${v ? ' · vinculada a ' + [...v].map(esc).join(', ') : ''}</div></div></div>`; }).join('') + (l.length > 60 ? `<p class="muted">${l.length - 60} resultados más: afine la búsqueda.</p>` : '') || '<p class="muted">Sin resultados</p>';
      m.querySelectorAll('[data-c]').forEach(e => e.onclick = () => { m.remove(); res(S.cuentas.get(e.dataset.c)); });
    };
    m.querySelector('#bq').oninput = pintar; m.querySelector('#bo').onchange = e => { otros = e.target.checked; pintar(); };
    m.querySelector('[data-n]').onclick = () => { m.remove(); res(null); };
    pintar();
  });
}

/* ----- Escáner QR ----- */
let scanStream = null;
function escanear(cb) {
  const ov = document.createElement('div'); ov.id = 'scan';
  ov.innerHTML = '<video playsinline muted></video><div class="ov"></div><div class="bt"><button class="btn sec grow" data-man>Escribir código</button><button class="btn warn grow" data-x>Cerrar</button></div>';
  document.body.appendChild(ov);
  const video = ov.querySelector('video'), cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
  let vivo = true, last = 0;
  const cerrar = () => { vivo = false; if (scanStream) scanStream.getTracks().forEach(t => t.stop()); scanStream = null; ov.remove(); };
  const fin = code => { cerrar(); cb(String(code).trim().toUpperCase()); };
  ov.querySelector('[data-x]').onclick = cerrar;
  ov.querySelector('[data-man]').onclick = () => {
    const m = modal('<h2>Escribir código</h2><input type="text" id="mc" placeholder="P1-S01-0001" autocapitalize="characters"><button class="btn block" style="margin-top:10px" data-s>Aceptar</button>');
    m.style.zIndex = 70; m.querySelector('[data-s]').onclick = () => { const v = m.querySelector('#mc').value.trim(); m.remove(); if (v) fin(v); };
  };
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }).then(s => {
    scanStream = s; video.srcObject = s; video.play();
    const loop = t => {
      if (!vivo) return;
      if (t - last > 180 && video.readyState >= 2) {
        last = t; const w = video.videoWidth, h = video.videoHeight; const k = Math.min(1, 720 / Math.max(w, h));
        cv.width = Math.round(w * k); cv.height = Math.round(h * k); ctx.drawImage(video, 0, 0, cv.width, cv.height);
        const img = ctx.getImageData(0, 0, cv.width, cv.height); const r = window.jsQR ? jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' }) : null;
        if (r && r.data) { if (navigator.vibrate) navigator.vibrate(80); fin(r.data); return; }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }).catch(e => { toast('No se pudo abrir la cámara: ' + e.message); });
}
function abrirPorQR() {
  escanear(code => {
    if (base(code)) { const b = base(code); if (b.planta !== S.set.planta) { alerta('Sticker de otra planta', esc(code) + ' pertenece a la Planta ' + esc(b.planta.slice(1)) + '.'); return; } go('ficha', { id: code }); return; }
    const pl = code.slice(0, 2);
    if (/^P\d-S\d\d-\d{4}$/.test(code) && pl !== S.set.planta) { alerta('Sticker de otra planta', esc(code) + ' corresponde a la Planta ' + esc(pl.slice(1)) + '. Cambie de planta en Ajustes si corresponde.'); return; }
    alerta('Código no encontrado', 'El código <b>' + esc(code) + '</b> no está en el paquete de esta planta.');
  });
}

/* ----- Buscar en contabilidad ----- */
function vContabilidad() {
  setHeader('Buscar en contabilidad');
  const f = S.contab, vinc = vinculadas();
  const ubics = [...new Set([...S.cuentas.values()].map(c => c.ubicacion || c.cc).filter(Boolean))].sort();
  let l = [...S.cuentas.values()].filter(c => !vinc.has(c.cod) && (f.otros || c.grupo === '0003' || c.grupo === '0004') && (f.vendidas || c.estadoLibros !== 'VENDIDO'));
  if (f.ubic) l = l.filter(c => (c.ubicacion || c.cc) === f.ubic);
  const q = norm(f.q); if (q) l = l.filter(c => [c.cod, c.nombre, c.marca, c.serie, c.modelo].some(x => norm(x).includes(q)));
  l.sort((a, b) => (b.libros || 0) - (a.libros || 0));
  $('#app').innerHTML = `
  <div class="card"><p class="muted" style="margin-top:0">Códigos de activo de Cortyvis que no están sugeridos ni vinculados a ninguna máquina. Si encuentra uno en planta, regístrelo como máquina nueva.</p>
    <input type="search" id="q" placeholder="Código, nombre, marca o serie" value="${esc(f.q)}">
    <label class="f">Ubicación / centro de costo</label><select id="u"><option value="">Todas</option>${ubics.map(u => `<option ${u === f.ubic ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>
    <label class="row" style="font-size:14px;margin-top:8px"><input type="checkbox" id="o" ${f.otros ? 'checked' : ''}> Incluir otros grupos</label>
    <label class="row" style="font-size:14px;margin-top:4px"><input type="checkbox" id="v" ${f.vendidas ? 'checked' : ''}> Incluir vendidas según libros</label></div>
  <p class="muted">${l.length} códigos sin máquina (ordenados por valor en libros).</p>
  <div class="card list" id="lst">${l.slice(0, 80).map(c => `<div class="it" data-c="${esc(c.cod)}"><div class="grow"><div><b>${esc(c.cod)}</b> <span class="tag">${esc(c.estadoLibros)}</span> <span class="tag">${money(c.libros)}</span></div><div>${esc(c.nombre)}</div><div class="muted">${esc(c.marca)} ${c.serie ? '· S/N ' + esc(c.serie) : ''} · ${esc(c.ubicacion || c.cc)}${c.cantidad > 1 ? ' · ' + c.cantidad + ' unidades en libros' : ''}</div></div></div>`).join('') || '<p class="muted">Nada que mostrar.</p>'}</div>`;
  const up = () => { S.contab.q = $('#q').value; S.contab.ubic = $('#u').value; S.contab.otros = $('#o').checked; S.contab.vendidas = $('#v').checked; render(); };
  $('#q').onchange = up; $('#u').onchange = up; $('#o').onchange = up; $('#v').onchange = up;
  document.querySelectorAll('#lst [data-c]').forEach(e => e.onclick = () => {
    const c = S.cuentas.get(e.dataset.c); const secs = secciones();
    const m = modal(`<h2>${esc(c.cod)}</h2><div class="kv"><span>Nombre</span><span>${esc(c.nombre)}</span><span>Grupo</span><span>${esc(c.grupo)} ${esc(c.grupoNombre)}</span><span>Marca / modelo</span><span>${esc(c.marca)} ${esc(c.modelo)}</span><span>Serie</span><span>${esc(c.serie) || '—'}</span><span>Ubicación</span><span>${esc(c.ubicacion || c.cc)}</span><span>Compra</span><span>${esc(c.fechaCompra || c.fInc)}</span><span>Estado libros</span><span>${esc(c.estadoLibros)}</span><span>Costo / libros</span><span>${money(c.costo)} / ${money(c.libros)}</span></div>
      ${esRO() ? '<div class="row" style="margin-top:12px"><button class="btn sec grow" data-n>Cerrar</button></div>' : `<label class="f">Registrar como máquina nueva en la sección</label><select id="s">${secs.map(s => `<option value="${s.id}">${s.id} · ${esc(s.nombre)}</option>`).join('')}</select>
      <div class="row" style="margin-top:12px"><button class="btn sec grow" data-n>Cerrar</button><button class="btn grow" data-s>Registrar</button></div>`}`);
    m.querySelector('[data-n]').onclick = () => m.remove();
    if (!esRO()) m.querySelector('[data-s]').onclick = () => { const s = secs.find(x => x.id === m.querySelector('#s').value); m.remove(); nuevaMaquina(s.id, s.nombre, c); };
  });
}

/* ----- Tablero (consulta, pensado para PC) ----- */
function vTablero() {
  const pl = S.set.planta; setHeader('Tablero · Planta ' + pl.slice(1), (S.lic ? S.lic.n + ' · ' : '') + 'solo lectura');
  const T = S.tab = S.tab || { q: '' }; const q = norm(T.q);
  const todas = maquinasPlanta(), k = conteo(todas), secs = secciones();
  const nuevas = todas.filter(b => { const st = S.st.get(b.id); return st && st.nuevo; }).length;
  // Universo cuentas: enlazadas = código confirmado en una máquina cerrada (cualquier planta)
  const enl = new Set(); for (const st of S.st.values()) if (estadoDe(st) === 'CERRADA') activos(st).forEach(v => { if (['CONFIRMADO', 'APROBADO'].includes(v.estado)) enl.add(v.cod); });
  const cand = new Map(); for (const st of S.st.values()) if (estadoDe(st) !== 'CERRADA') activos(st).forEach(v => { if (!cand.has(v.cod)) cand.set(v.cod, []); cand.get(v.cod).push(st.id); });
  const univ = [...S.cuentas.values()].filter(c => (c.grupo === '0003' || c.grupo === '0004') && c.estadoLibros !== 'VENDIDO');
  const abiertas = univ.filter(c => !enl.has(c.cod)); const valAb = abiertas.reduce((s, c) => s + (+c.libros || 0), 0);
  const conc = todas.filter(b => { const st = S.st.get(b.id); return st && (estadoDe(st) === 'POR_CONCILIAR' || st.conciliar); });
  const filtM = conc.filter(b => !q || [b.id, b.desc, b.marca, b.serie].concat((S.st.get(b.id).vinculos || []).map(v => v.cod)).some(x => norm(x).includes(q)));
  const filtC = abiertas.filter(c => !q || [c.cod, c.nombre, c.marca, c.modelo, c.serie].some(x => norm(x).includes(q))).sort((a, b) => (b.libros || 0) - (a.libros || 0));
  const kpi = (n, t, col) => `<div class="kpi"><b style="color:${col || 'var(--esm)'}">${n}</b><span>${t}</span></div>`;
  const plantas = (S.set.paquetes || []);
  $('#app').innerHTML = `
  ${plantas.length > 1 ? `<div class="seg" style="margin-bottom:10px">${plantas.map(p => `<button data-pl="${p}" class="${p === pl ? 'on' : ''}">Planta ${p.slice(1)}</button>`).join('')}</div>` : ''}
  <div class="card"><h3>Universo 1 · Máquinas (levantamiento + nuevas)</h3><div class="kpis">
    ${kpi(todas.length, 'máquinas')}${kpi(k.CERRADA, 'cerradas (seguras)', '#2E7D4F')}${kpi(k.POR_CONCILIAR + k.ETIQUETADA_PEND, 'por conciliar', '#7B5EA7')}
    ${kpi(k.PENDIENTE + k.EN_PROCESO + k.CORROBORADA, 'por revisar en planta', '#B7791F')}${kpi(k.NO_ENCONTRADA, 'no encontradas', '#B3261E')}${kpi(nuevas, 'nuevas (no estaban)')}</div>
    <div style="margin-top:10px">${barra(k, todas.length || 1)}</div></div>
  <div class="card"><h3>Universo 2 · Códigos de activo 0003 y 0004 (no vendidos)</h3><div class="kpis">
    ${kpi(univ.length, 'códigos')}${kpi(univ.length - abiertas.length, 'enlazados a máquina cerrada', '#2E7D4F')}${kpi(abiertas.length, 'abiertos', '#7B5EA7')}${kpi(money(valAb), 'valor en libros abierto', '#7B5EA7')}</div></div>
  <div class="card"><h3>Avance por sección</h3><div class="tw"><table class="tbl"><tr><th>Sección</th><th>Nombre</th><th>Máq.</th><th>Cerradas</th><th>Por conciliar</th><th>Por revisar</th><th>No encontr.</th><th style="width:30%">Avance</th></tr>
    ${secs.map(s => { const c = conteo(s.maq); return `<tr><td><b>${s.id}</b></td><td>${esc(s.nombre)}</td><td>${s.maq.length}</td><td>${c.CERRADA}</td><td>${c.POR_CONCILIAR + c.ETIQUETADA_PEND}</td><td>${c.PENDIENTE + c.EN_PROCESO + c.CORROBORADA}</td><td>${c.NO_ENCONTRADA}</td><td>${barra(c, s.maq.length)}</td></tr>`; }).join('')}</table></div></div>
  <div class="card"><input type="search" id="tq" placeholder="Filtrar máquinas y códigos (código, descripción, marca, serie)" value="${esc(T.q)}"></div>
  <div class="card"><h3>Máquinas por conciliar (${filtM.length})</h3><div class="tw"><table class="tbl"><tr><th>Máquina</th><th>Sección</th><th>Descripción</th><th>Placa: serie · marca · modelo</th><th>Código(s) candidato(s)</th><th>Motivo</th></tr>
    ${filtM.slice(0, 400).map(b => { const st = S.st.get(b.id); const cs = activos(st).map(v => v.cod).join(', ');
      return `<tr data-id="${esc(b.id)}" class="lnk"><td><b>${esc(b.id)}</b></td><td>${esc(b.seccion)}</td><td>${esc(b.desc)}</td><td>${esc([st.placa.serie || (st.placa.ilegible ? 'ilegible' : ''), st.placa.marca, st.placa.modelo].filter(Boolean).join(' · '))}</td><td>${esc(cs) || '—'}</td><td>${esc(st.conciliar ? st.conciliar.motivo : 'Código candidato por definir')}</td></tr>`; }).join('') || '<tr><td colspan="6" class="muted">Ninguna</td></tr>'}</table></div></div>
  <div class="card"><h3>Códigos de activo abiertos (${filtC.length})</h3><div class="tw"><table class="tbl"><tr><th>Código</th><th>Nombre contable</th><th>Marca · modelo · serie</th><th>Centro de costo</th><th>Estado libros</th><th style="text-align:right">Valor libros</th><th>Candidato de</th></tr>
    ${filtC.slice(0, 400).map(c => `<tr><td><b>${esc(c.cod)}</b></td><td>${esc(c.nombre)}</td><td>${esc([c.marca || c.fabricante, c.modelo, c.serie].filter(Boolean).join(' · '))}</td><td>${esc(c.cc)}</td><td>${esc(c.estadoLibros)}</td><td style="text-align:right">${money(c.libros)}</td><td>${esc((cand.get(c.cod) || []).join(', '))}</td></tr>`).join('')}</table></div>
    ${filtC.length > 400 ? `<p class="muted">Se muestran 400 de ${filtC.length}; use el filtro.</p>` : ''}</div>
  <div class="row"><button class="btn sec grow" id="tAj">Ajustes y avance</button></div>`;
  $('#tq').onchange = () => { T.q = $('#tq').value; render(); };
  document.querySelectorAll('tr[data-id]').forEach(e => e.onclick = () => go('ficha', { id: e.dataset.id }));
  document.querySelectorAll('[data-pl]').forEach(b => b.onclick = async () => { const p = await DB.get('kv', 'pkg_' + b.dataset.pl); if (!p) return; S.pkg = p; S.set.planta = b.dataset.pl; await saveSet(); indexar(); render(); });
  $('#tAj').onclick = () => go('ajustes');
}

/* ----- Coordinador ----- */
async function vCoordinador() {
  setHeader('Coordinador');
  if (Date.now() > S.coordHasta) {
    const nuevo = !S.set.pin;
    $('#app').innerHTML = `<div class="card"><h3>${nuevo ? 'Crear PIN de coordinador' : 'Ingresar PIN'}</h3><p class="muted">${nuevo ? 'Este PIN protege las aprobaciones en este teléfono. Lo ingresa solo el coordinador.' : 'Solo el coordinador aprueba cambios y cierra secciones.'}</p>
      <input type="password" id="p1" inputmode="numeric" placeholder="PIN (4 a 6 dígitos)">${nuevo ? '<input type="password" id="p2" inputmode="numeric" placeholder="Repita el PIN" style="margin-top:8px">' : ''}
      <button class="btn block" id="bp" style="margin-top:10px">${nuevo ? 'Crear PIN' : 'Entrar'}</button></div>`;
    $('#bp').onclick = async () => {
      const p1 = $('#p1').value.trim();
      if (nuevo) { if (!/^\d{4,6}$/.test(p1) || p1 !== $('#p2').value.trim()) { toast('Los PIN no coinciden o no tienen 4 a 6 dígitos'); return; } S.set.pin = p1; await saveSet(); }
      else if (p1 !== S.set.pin) { toast('PIN incorrecto'); return; }
      S.coordHasta = Date.now() + 20 * 60000; render();
    };
    return;
  }
  const conc = [], tecn = [];
  for (const st of S.st.values()) { if (st.planta !== S.set.planta) continue; if (st.conciliar || st.vinculos.some(v => v.estado === 'PROPUESTO')) conc.push(st); if (st.tecnico.req) tecn.push(st); }
  const secs = secciones(), cierres = S.set.secciones || {};
  $('#app').innerHTML = `
  <div class="card"><div class="row"><h3 class="grow" style="margin:0">Por conciliar (${conc.length})</h3><button class="btn sec small" id="bLock">Salir</button></div>
    <p class="muted">El código de estas máquinas se define con la contadora y el técnico. El coordinador no aprueba códigos.</p>
    ${conc.slice(0, 60).map(st => { const cand = st.vinculos.filter(v => ['ORIGINAL', 'PROPUESTO'].includes(v.estado)).map(v => v.cod).join(', ');
      return `<div class="it" data-go="${esc(st.id)}"><div class="grow"><b>${esc(st.id)}</b> <span class="muted">${esc((base(st.id) || {}).desc || '')}</span><div class="muted">${cand ? 'Candidato: ' + esc(cand) + ' · ' : ''}${esc(st.conciliar ? st.conciliar.motivo : '')}</div></div></div>`; }).join('') || '<p class="muted">Ninguna.</p>'}
    ${conc.length > 60 ? `<p class="muted">… y ${conc.length - 60} más (ver la exportación).</p>` : ''}</div>
  <div class="card"><h3>Requieren técnico (${tecn.length})</h3>${tecn.map(st => `<div class="it" data-go="${esc(st.id)}"><div class="grow"><b>${esc(st.id)}</b><div class="muted">${esc(st.tecnico.motivo)}</div></div></div>`).join('') || '<p class="muted">Ninguna.</p>'}</div>
  <div class="card"><h3>Cierre por sección</h3>${secs.map(s => { const k = conteo(s.maq), ci = cierres[S.set.planta + '-' + s.id] || {};
      const puedeP = !k.PENDIENTE && !k.EN_PROCESO, puedeF = puedeP && !k.CORROBORADA;
      return `<div style="border-top:1px solid var(--lin);padding:9px 0"><div><b>${s.id}</b> ${esc(s.nombre)}</div>
      <div class="muted">${s.maq.length} máq. · ${k.CERRADA} cerradas · ${k.CORROBORADA} sin sticker · ${k.POR_CONCILIAR + k.ETIQUETADA_PEND} por conciliar · ${k.NO_ENCONTRADA} no encontradas · ${k.PENDIENTE + k.EN_PROCESO} por revisar</div>
      <div class="row" style="margin-top:6px">${ci.parcial ? `<span class="tag">Parcial ${esc(fmtFecha(ci.parcial))}</span>` : `<button class="btn small" data-cp="${s.id}" ${puedeP ? '' : 'disabled'}>Cierre parcial</button>`}
        ${ci.final ? `<span class="tag">Final ${esc(fmtFecha(ci.final))}</span>` : `<button class="btn small" data-cf="${s.id}" ${puedeF ? '' : 'disabled'}>Cierre final</button>`}</div></div>`; }).join('')}
    <p class="muted">Cierre parcial: todas las máquinas revisadas (pueden faltar stickers de máquinas nuevas). Cierre final: todas cerradas, por conciliar o no encontradas.</p></div>`;
  $('#bLock').onclick = () => { S.coordHasta = 0; render(); };
  document.querySelectorAll('[data-go]').forEach(e => e.onclick = () => go('ficha', { id: e.dataset.go }));
  const decidir = async (key, ok) => {
    const [id, i] = key.split('|'); const st = getSt(id); const v = st.vinculos[+i];
    if (ok) { v.estado = 'APROBADO'; } else { v.estado = 'RECHAZADO'; if (v.reemplaza) { const o = st.vinculos.find(x => x.cod === v.reemplaza && x.estado === 'REEMPLAZADO'); if (o) o.estado = 'ORIGINAL'; } }
    v.aprobadoPor = 'COORDINADOR'; v.tsAprob = now();
    const ver = st.verificador; await guardar(st, ok ? 'APROBADO' : 'RECHAZADO', v.cod); st.verificador = ver; await DB.put('m', st); render();
  };
  document.querySelectorAll('[data-ap]').forEach(e => e.onclick = () => decidir(e.dataset.ap, true));
  document.querySelectorAll('[data-re]').forEach(e => e.onclick = () => decidir(e.dataset.re, false));
  const cerrar = async (sec, tipo) => {
    if (!await confirmar('Cierre ' + tipo + ' de ' + sec, '¿Confirma el cierre ' + tipo + ' de la sección ' + esc(sec) + '?', 'Cerrar')) return;
    S.set.secciones = S.set.secciones || {}; const k = S.set.planta + '-' + sec; S.set.secciones[k] = S.set.secciones[k] || {};
    S.set.secciones[k][tipo === 'parcial' ? 'parcial' : 'final'] = now(); await saveSet(); await log(sec, 'CIERRE_' + tipo.toUpperCase(), ''); render();
  };
  document.querySelectorAll('[data-cp]').forEach(e => e.onclick = () => cerrar(e.dataset.cp, 'parcial'));
  document.querySelectorAll('[data-cf]').forEach(e => e.onclick = () => cerrar(e.dataset.cf, 'final'));
}

/* ----- Exportar / restaurar ----- */
async function vExportar() {
  setHeader('Exportar');
  if (!S.pkg) { $('#app').innerHTML = '<div class="alert">No hay paquete cargado en este teléfono.</div>'; return; }
  const keys = (await DB.keys('fotos')).filter(k => String(k).startsWith(S.set.planta + '-'));
  let nuevas = 0; for (const k of keys) { const r = await DB.get('fotos', k); if (r && !r.exportado) nuevas++; }
  const c = conteo(maquinasPlanta());
  $('#app').innerHTML = `
  <div class="card"><h3>Exportar el avance de la Planta ${esc(S.set.planta.slice(1))}</h3>
    <p class="muted">Genera un ZIP con el Excel del checklist, el respaldo de datos y las fotos. Expórtelo <b>al cierre de cada visita</b> y páselo al computador con Wi-Fi o cable.</p>
    <div class="kv"><span>Revisadas</span><span>${c.CERRADA + c.CORROBORADA + c.ETIQUETADA_PEND + c.NO_ENCONTRADA} de ${maquinasPlanta().length}</span><span>Fotos en el teléfono</span><span>${keys.length} (${nuevas} sin exportar)</span><span>Última exportación</span><span>${esc(fmtFecha(S.set.ultimaExport)) || '—'}</span></div>
    <label class="row" style="font-size:14px;margin-top:10px"><input type="checkbox" id="todas"> Incluir todas las fotos (no solo las nuevas)</label>
    <button class="btn block" id="bExp" style="margin-top:10px">Generar exportación</button>
    <div id="out" style="margin-top:10px"></div></div>`;
  $('#bExp').onclick = async () => {
    $('#bExp').disabled = true; $('#out').innerHTML = '<p class="muted">Generando… no cierre la app.</p>';
    try { const { blob, nombre, n } = await exportar($('#todas').checked); mostrarDescarga(blob, nombre, n); }
    catch (e) { $('#out').innerHTML = '<div class="alert bad">Error: ' + esc(e.message) + '</div>'; }
    $('#bExp').disabled = false;
  };
}
function filasExport() {
  const vinc = vinculadas(); const maq = [], vins = [], tec = [], stk = [];
  for (const b of maquinasPlanta()) {
    const st = S.st.get(b.id); const e = estadoDe(st); const s = st || defState(b);
    maq.push({ Codigo: b.id, Planta: b.planta, Seccion: b.seccion, NombreSeccion: b.seccionNombre, Nueva: s.nuevo ? 'SI' : '', Estado: ESTADOS[e], Existe: s.existe === true ? 'SI' : s.existe === false ? 'NO' : '',
      CodigoLArkadOriginal: b.codOrig, CodigoNuevo: s.codNuevo, Descripcion: b.desc, Marca_Lev: b.marca, Modelo_Lev: b.modelo, Anio_Lev: b.anio, Serie_Lev: b.serie, Pais_Lev: b.pais, Estado_Lev: b.estado,
      Serie_Placa: s.placa.serie, Marca_Placa: s.placa.marca, Modelo_Placa: s.placa.modelo, Anio_Placa: s.placa.anio, PlacaIlegible: s.placa.ilegible ? 'SI: ' + s.placa.motivoIlegible : '',
      EstadoFisico: s.estadoFisico, Ubicacion: s.ubicacionOk === true ? 'CORRECTA' : s.ubicacionOk === false ? 'OTRA: ' + s.ubicacionNueva : '', ModuloDe: s.moduloDe, SinCuenta: s.sinCuenta ? 'SI' : '', PorConciliar: s.conciliar ? 'SI: ' + s.conciliar.motivo : '',
      CodigosActivo: activos(s).map(v => v.cod + ' (' + VEST[v.estado] + ')').join('; '),
      Sugerido_Codigo: b.sug ? b.sug.cod : '', Sugerido_Confianza: b.sug ? b.sug.conf : '', Sugerido_Motivos: b.sug ? b.sug.mot : '', Enlace_1erLevantamiento: b.codContOrig || '',
      SerieEnContabilidad: serieUtil(s.placa.serie) ? cuentasPorSerie(s.placa.serie).map(c => c.cod).join('; ') : '', RequiereTecnico: s.tecnico.req ? 'SI' : '', MotivoTecnico: s.tecnico.motivo,
      Foto_Placa: s.fotos.PLACA ? b.id + '_PLACA.jpg' : '', Foto_Modelo: s.fotos.MODELO ? b.id + '_MODELO.jpg' : (s.modeloFoto === 'ACTUAL' ? 'FOTO LEVANTAMIENTO ' + b.codOrig : ''),
      Foto_Sticker: s.fotos.STICKER ? b.id + '_STICKER.jpg' : '', Foto_Provisional: s.fotos.PROVISIONAL ? b.id + '_PROVISIONAL.jpg' : '', StickerVerificado: s.sticker.escaneado ? s.sticker.ts : '',
      Observaciones: s.obs, Verificador: s.verificador, Actualizado: s.actualizado });
    s.vinculos.forEach(v => { const c = S.cuentas.get(v.cod) || {};
      vins.push({ Codigo: b.id, CodigoActivo: v.cod, Rol: ROLES[v.rol] || v.rol, Unidad: v.unidad, EstadoVinculo: VEST[v.estado], Origen: ORIGEN[v.origen] || v.origen, Confianza: v.conf || '', Reemplaza: v.reemplaza, Motivo: v.motivo,
        NombreCuenta: c.nombre || '', Grupo: c.grupo || '', EstadoLibros: c.estadoLibros || '', Costo: c.costo || '', ValorLibros: c.libros || '', CantidadLibros: c.cantidad || '',
        Semaforo: semaforo(s, b, S.cuentas.get(v.cod)).toUpperCase(), Alertas: (v.estado === 'REEMPLAZADO' ? [] : alertasCuenta(S.cuentas.get(v.cod), s, v, vinc)).map(x => x[1].replace(/<[^>]+>/g, '')).join(' | '), Fecha: v.ts, Aprobacion: v.tsAprob || '' }); });
    if (s.tecnico.req) tec.push({ Codigo: b.id, Seccion: b.seccion, Descripcion: b.desc, Motivo: s.tecnico.motivo, Verificador: s.verificador });
    if (s.nuevo && !s.sticker.escaneado && s.existe !== false) stk.push({ Codigo: b.id, NombreSeccion: b.seccionNombre, Descripcion: b.desc });
  }
  return { maq, vins, tec, stk };
}
async function exportar(todas) {
  const zip = new JSZip(); const t = new Date(); const pad = n => String(n).padStart(2, '0');
  const stamp = t.getFullYear() + pad(t.getMonth() + 1) + pad(t.getDate()) + '_' + pad(t.getHours()) + pad(t.getMinutes());
  const ver = (S.set.verificador || 'VERIF').replace(/[^A-Za-z0-9]+/g, '_').slice(0, 20);
  const nombre = `Cortyvis_${S.set.planta}_${ver}_${stamp}`;
  const { maq, vins, tec, stk } = filasExport();
  const logs = (await DB.all('log')).filter(l => l.planta === S.set.planta);
  const secs = Object.entries(S.set.secciones || {}).filter(([k]) => k.startsWith(S.set.planta)).map(([k, v]) => ({ Seccion: k, CierreParcial: v.parcial || '', CierreFinal: v.final || '' }));
  const wb = XLSX.utils.book_new();
  const hoja = (rows, name) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ '(sin datos)': '' }]), name);
  hoja(maq, 'Maquinas'); hoja(vins, 'Vinculos'); hoja(logs.map(l => ({ Fecha: l.ts, Verificador: l.verificador, Codigo: l.id, Accion: l.accion, Detalle: l.detalle })), 'Bitacora');
  hoja(tec, 'PendientesTecnico'); hoja(stk, 'StickersPorImprimir'); hoja(secs, 'Secciones');
  hoja(maq.filter(r => r.Estado === ESTADOS.POR_CONCILIAR || r.PorConciliar).map(r => ({ Codigo: r.Codigo, Seccion: r.Seccion, Descripcion: r.Descripcion, Serie_Placa: r.Serie_Placa, Marca_Placa: r.Marca_Placa, Modelo_Placa: r.Modelo_Placa, Candidatos: r.CodigosActivo, Motivo: r.PorConciliar })), 'PorConciliar');
  zip.file(nombre + '.xlsx', XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
  const estados = [...S.st.values()].filter(s => s.planta === S.set.planta);
  zip.file('estado.json', JSON.stringify({ meta: { tipo: 'CORTYVIS-AVANCE', version: 1, app: APP_VER, planta: S.set.planta, verificador: S.set.verificador, generado: now() }, estados, log: logs, secciones: S.set.secciones || {} }));
  const keys = (await DB.keys('fotos')).filter(k => String(k).startsWith(S.set.planta + '-'));
  const incl = []; const carpeta = zip.folder('fotos');
  for (const k of keys) { const r = await DB.get('fotos', k); if (r && (todas || !r.exportado)) { carpeta.file(k + '.jpg', r.blob); incl.push(k); } }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  for (const k of incl) { const r = await DB.get('fotos', k); r.exportado = true; await DB.put('fotos', r, k); }
  S.set.ultimaExport = now(); await saveSet(); await log('', 'EXPORTAR', nombre + ' · ' + incl.length + ' fotos');
  return { blob, nombre: nombre + '.zip', n: incl.length };
}
function mostrarDescarga(blob, nombre, n) {
  const file = new File([blob], nombre, { type: 'application/zip' });
  const url = URL.createObjectURL(blob); const mb = (blob.size / 1048576).toFixed(1);
  const puedeCompartir = navigator.canShare && navigator.canShare({ files: [file] });
  $('#out').innerHTML = `<div class="alert info">Listo: ${esc(nombre)} · ${mb} MB · ${n} fotos.</div>
    ${puedeCompartir ? '<button class="btn block" id="bSh" style="margin-top:8px">Guardar o compartir (Archivos, OneDrive, Drive)</button>' : ''}
    <a class="btn ${puedeCompartir ? 'sec' : ''} block" id="bDl" href="${url}" download="${esc(nombre)}" style="margin-top:8px;text-decoration:none">Descargar</a>
    <p class="muted">Use Wi-Fi o cable. No lo envíe por WhatsApp: reduce la calidad de las fotos.</p>`;
  if (puedeCompartir) $('#bSh').onclick = () => navigator.share({ files: [file], title: nombre }).catch(() => {});
}
async function restaurar() {
  const f = await elegirArchivo('.zip,application/zip'); if (!f) return;
  try {
    toast('Leyendo respaldo…');
    const zip = await JSZip.loadAsync(f); const ej = zip.file('estado.json'); if (!ej) throw new Error('El ZIP no contiene estado.json');
    const data = JSON.parse(await ej.async('string')); if (!data.meta || data.meta.tipo !== 'CORTYVIS-AVANCE') throw new Error('No es una exportación de la app.');
    let n = 0;
    for (const st of data.estados) { const cur = S.st.get(st.id); if (!cur || (st.actualizado || '') > (cur.actualizado || '')) { S.st.set(st.id, st); await DB.put('m', st); n++; } }
    const fotos = Object.keys(zip.files).filter(k => k.startsWith('fotos/') && k.endsWith('.jpg'));
    for (const k of fotos) { const key = k.slice(6, -4); const blob = await zip.file(k).async('blob'); await DB.put('fotos', { blob: new Blob([blob], { type: 'image/jpeg' }), ts: now(), exportado: true }, key); }
    S.set.secciones = Object.assign({}, data.secciones || {}, S.set.secciones || {}); await saveSet();
    await log('', 'RESTAURAR', f.name + ' · ' + n + ' máquinas · ' + fotos.length + ' fotos');
    alerta('Respaldo restaurado', n + ' máquinas actualizadas y ' + fotos.length + ' fotos recuperadas.'); render();
  } catch (e) { alerta('No se pudo restaurar', esc(e.message)); }
}

/* ---------------- Arranque ---------------- */
async function init() {
  try {
    await DB.open();
    S.set = (await DB.get('kv', 'settings')) || {};
    if (S.set.planta) { S.pkg = await DB.get('kv', 'pkg_' + S.set.planta); indexar(); }
    (await DB.all('m')).forEach(st => S.st.set(st.id, st));
    S.dev = await idDispositivo(); await aplicarLicencia();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) { $('#app').innerHTML = '<div class="alert bad">No se pudo abrir el almacenamiento del dispositivo: ' + esc(e.message) + '</div>'; return; }
  $('#hBack').onclick = back;
  $('#fab').onclick = abrirPorQR;
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => tabRoot(b.dataset.t));
  window.addEventListener('resize', () => document.body.classList.toggle('pc', window.innerWidth >= 1000));
  S.stack = [{ name: !S.rol || S.rol === 'VENCIDA' ? 'licencia' : S.pkg && S.set.verificador ? (S.rol === 'CONSULTA' ? 'tablero' : 'secciones') : 'inicio', params: {} }];
  render();
  if ('serviceWorker' in navigator) {
    // Si llega una versión nueva de la app, recargar una vez para usarla
    const habia = !!navigator.serviceWorker.controller; let recargado = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (habia && !recargado) { recargado = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
  }
}
init();
