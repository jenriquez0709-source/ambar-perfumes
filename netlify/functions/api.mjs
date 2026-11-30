// API de Ámbar · Casa de Perfumes
// Capa 02 (servidor): revisa permisos, calcula precios y saldos, cifra datos
// y guarda todo en MongoDB Atlas (capa 03, base de datos NoSQL en la nube).
import { MongoClient } from 'mongodb';
import crypto from 'node:crypto';

export const config = { path: '/api/*' };

let clientPromise;
function getDb() {
  if (!process.env.MONGODB_URI) throw new Error('Falta la variable MONGODB_URI');
  if (!clientPromise) clientPromise = new MongoClient(process.env.MONGODB_URI).connect();
  return clientPromise.then(c => ({ client: c, db: c.db(process.env.MONGODB_DB || 'ambar') }));
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
class Rechazo extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- Seguridad: cifrado AES-256-GCM, huella HMAC-SHA256, contraseñas scrypt ----------
function clave() {
  const k = process.env.CLAVE_CIFRADO || '';
  if (!/^[0-9a-fA-F]{64}$/.test(k)) throw new Error('CLAVE_CIFRADO debe tener 64 caracteres hexadecimales');
  return Buffer.from(k, 'hex');
}
function cifrar(texto) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', clave(), iv);
  const enc = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
  return 'aes256:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function descifrar(valor) {
  try {
    const raw = Buffer.from(String(valor).slice(7), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', clave(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}
const huella = tel => 'hmac:' + crypto.createHmac('sha256', clave()).update(String(tel).replace(/\D/g, '')).digest('hex').slice(0, 24);
const hashPass = p => { const s = crypto.randomBytes(16).toString('hex'); return 'scrypt:' + s + ':' + crypto.scryptSync(p, s, 32).toString('hex'); };

// ---------- Datos de ejemplo ----------
const P = (_id, nombre, familia, notas, color, forma, v, extra = {}) => ({ _id, nombre, casa: 'Ámbar', familia, notas, color, forma, variantes: v.map(([ml, p, stock]) => ({ ml, precio_centavos: p, stock })), ...extra });
const PRODUCTOS = [
  P('amb-noir', 'Ámbar Noir', 'Oriental', ['Ámbar', 'Vainilla', 'Pachulí'], '#A65A1F', 'round', [[50, 185000, 12], [100, 265000, 6]], { mas_vendido: true }),
  P('flor-azahar', 'Flor de Azahar', 'Floral', ['Neroli', 'Azahar', 'Almizcle blanco'], '#E9B949', 'tall', [[50, 145000, 9], [100, 210000, 4]]),
  P('cedro-sal', 'Cedro & Sal', 'Amaderado', ['Cedro', 'Sal marina', 'Vetiver'], '#8C6A4F', 'rect', [[50, 169000, 7], [100, 239000, 3]]),
  P('berg-solar', 'Bergamota Solar', 'Cítrico', ['Bergamota', 'Limón', 'Té blanco'], '#E3CF5C', 'facet', [[30, 89000, 15], [100, 179000, 8]], { tester_disponible: true }),
  P('rosa-velada', 'Rosa Velada', 'Floral', ['Rosa', 'Peonía', 'Sándalo'], '#D58A9A', 'round', [[50, 175000, 5], [100, 245000, 2]]),
  P('brisa-mar', 'Brisa de Mar', 'Fresco', ['Notas marinas', 'Menta', 'Almizcle'], '#78AFC6', 'tall', [[50, 119000, 10], [100, 169000, 6]]),
  P('tabaco-miel', 'Tabaco y Miel', 'Oriental', ['Tabaco', 'Miel', 'Haba tonka'], '#6E3527', 'rect', [[100, 289000, 3]], { edicion_limitada: { unidades: 200, numerada: true } }),
  P('jazmin-noct', 'Jazmín Nocturno', 'Floral', ['Jazmín', 'Ylang-ylang', 'Ámbar gris'], '#B58CCB', 'facet', [[50, 185000, 8], [100, 260000, 5]]),
];
const NOTAS = { salida: ['Bergamota', 'Limón', 'Mandarina', 'Pimienta rosa', 'Menta'], corazon: ['Rosa', 'Jazmín', 'Azahar', 'Lavanda', 'Peonía'], fondo: ['Ámbar', 'Vainilla', 'Sándalo', 'Cedro', 'Almizcle blanco', 'Pachulí'] };
const PRECIO_PERS = { 30: 99000, 50: 149000, 100: 229000 };
const ESTADOS = ['Recibido', 'Preparando', 'Listo', 'Enviado', 'Entregado', 'Cancelado'];
const USUARIOS = [['elena.duena', 'Elena', 'Dueña'], ['sofia.ventas', 'Sofía', 'Ventas']];

// Regla en la propia base de datos: MongoDB rechaza pedidos que no cumplan este esquema.
const ESQUEMA_PEDIDOS = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['_id', 'cliente_id', 'items', 'total_centavos', 'pagado_centavos', 'saldo_centavos', 'estado'],
    properties: {
      items: { bsonType: 'array', minItems: 1 },
      total_centavos: { bsonType: 'number', minimum: 1 },
      pagado_centavos: { bsonType: 'number', minimum: 0 },
      saldo_centavos: { bsonType: 'number', minimum: 0 },
      estado: { enum: ESTADOS },
    },
  },
};

const ahora = () => new Date();
const fechaMx = d => d.toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'medium' });
async function log(db, session, usuario, coleccion, accion, documento, cambios) {
  await db.collection('bitacora').insertOne({ fecha: ahora(), usuario, coleccion, accion, documento, cambios }, { session });
}

async function sembrar(db) {
  for (const c of ['productos', 'pedidos', 'clientes', 'usuarios', 'contadores', 'bitacora']) {
    await db.collection(c).drop().catch(() => {});
  }
  await db.createCollection('pedidos', { validator: ESQUEMA_PEDIDOS, validationAction: 'error' });
  await db.collection('productos').insertMany(PRODUCTOS);
  await db.collection('usuarios').insertMany(USUARIOS.map(([_id, nombre, rol]) => ({ _id, nombre, rol, contrasena: hashPass(process.env.ADMIN_PIN || 'cambiar') })));
  await db.collection('contadores').insertOne({ _id: 'pedidos', anio: new Date().getFullYear(), prefijo: 'AMB', ultimo: 0 });
  await db.collection('clientes').createIndex({ huella_telefono: 1 }, { unique: true });
  await db.collection('pedidos').createIndex({ estado: 1, creado: -1 });
  await db.collection('bitacora').createIndex({ fecha: -1 });
  await log(db, undefined, 'sistema', 'productos', 'insert', PRODUCTOS.length + ' productos', 'Base de datos inicializada');
}

// ---------- Permisos ----------
function personal(req) {
  const pin = req.headers.get('x-admin-pin');
  if (!process.env.ADMIN_PIN || pin !== process.env.ADMIN_PIN) throw new Rechazo('Contraseña incorrecta', 401);
  const u = req.headers.get('x-usuario');
  if (!USUARIOS.some(x => x[0] === u)) throw new Rechazo('Usuario no válido', 401);
  return u;
}

// ---------- Rutas ----------
async function crearPedido(db, client, body) {
  const nombre = String(body?.cliente?.nombre || '').trim().slice(0, 80);
  const tel = String(body?.cliente?.telefono || '').replace(/\D/g, '');
  const correo = String(body?.cliente?.correo || '').trim().slice(0, 120) || null;
  const envio = body?.entrega?.tipo === 'envio';
  const dir = String(body?.entrega?.direccion || '').trim().slice(0, 200);
  const apartado = body?.pago === 'apartado';
  if (!nombre) throw new Rechazo('Falta el nombre');
  if (tel.length < 10) throw new Rechazo('El teléfono debe tener 10 dígitos');
  if (envio && !dir) throw new Rechazo('Falta la dirección de envío');
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 20) throw new Rechazo('El carrito está vacío');

  const session = client.startSession();
  let folio;
  try {
    await session.withTransaction(async () => {
      const items = [];
      for (const i of body.items) {
        const cantidad = Math.floor(Number(i.cantidad));
        if (!(cantidad >= 1 && cantidad <= 10)) throw new Rechazo('Cantidad inválida');
        if (i.tipo === 'personalizada') {
          const ml = Number(i.ml), pir = {};
          if (!PRECIO_PERS[ml]) throw new Rechazo('Presentación inválida');
          let suma = 0;
          for (const nivel of ['salida', 'corazon', 'fondo']) {
            const n = i.piramide?.[nivel] || {};
            const notas = (Array.isArray(n.notas) ? n.notas : []).filter(x => NOTAS[nivel].includes(x)).slice(0, 3);
            const pct = Math.round(Number(n.pct));
            if (!notas.length) throw new Rechazo('Cada nivel necesita al menos una nota');
            suma += pct; pir[nivel] = { notas, pct };
          }
          if (suma !== 100) throw new Rechazo('La fórmula suma ' + suma + '%, debe sumar 100%');
          items.push({ tipo: 'personalizada', nombre: String(i.nombre || 'Mi firma').slice(0, 30), ml, piramide: pir, cantidad, precio_centavos: PRECIO_PERS[ml] });
        } else {
          const ml = Number(i.ml);
          // Resta el stock solo si alcanza: operación atómica en MongoDB.
          const r = await db.collection('productos').findOneAndUpdate(
            { _id: String(i.producto_id), variantes: { $elemMatch: { ml, stock: { $gte: cantidad } } } },
            { $inc: { 'variantes.$.stock': -cantidad } },
            { session, returnDocument: 'after' });
          if (!r) throw new Rechazo('No hay suficiente stock de ' + i.producto_id + ' ' + ml + ' ml');
          const v = r.variantes.find(x => x.ml === ml);
          items.push({ tipo: 'producto', producto_id: r._id, nombre: r.nombre, ml, cantidad, precio_centavos: v.precio_centavos });
          await log(db, session, 'cliente-web', 'productos', 'update', r._id, 'stock ' + ml + ' ml: ' + (v.stock + cantidad) + ' → ' + v.stock);
        }
      }
      const c = await db.collection('contadores').findOneAndUpdate({ _id: 'pedidos' }, { $inc: { ultimo: 1 } }, { session, returnDocument: 'after', upsert: true });
      folio = (c.prefijo || 'AMB') + '-' + String(c.anio || 2026).slice(2) + String(c.ultimo).padStart(4, '0');

      const h = huella(tel);
      let cl = await db.collection('clientes').findOne({ huella_telefono: h }, { session });
      if (!cl) {
        const n = await db.collection('clientes').countDocuments({}, { session });
        cl = { _id: 'CL-' + String(n + 1).padStart(3, '0'), nombre, correo, telefono_cifrado: cifrar(tel), huella_telefono: h, historial: [] };
        await db.collection('clientes').insertOne(cl, { session });
        await log(db, session, 'cliente-web', 'clientes', 'insert', cl._id, 'Cliente nuevo registrado');
      } else {
        await log(db, session, 'cliente-web', 'clientes', 'update', cl._id, 'historial += ' + folio);
      }
      await db.collection('clientes').updateOne({ _id: cl._id }, { $push: { historial: folio } }, { session });

      const total = items.reduce((a, x) => a + x.precio_centavos * x.cantidad, 0);
      const pagado = apartado ? Math.round(total / 2) : total;
      await db.collection('pedidos').insertOne({
        _id: folio, cliente_id: cl._id, cliente_nombre: nombre, items,
        entrega: envio ? { tipo: 'envio', direccion_cifrada: cifrar(dir) } : { tipo: 'tienda' },
        total_centavos: total, pagado_centavos: pagado, saldo_centavos: total - pagado,
        estado: 'Recibido', creado: ahora(), version: 1,
      }, { session });
      await log(db, session, 'cliente-web', 'pedidos', 'insert', folio, 'Pedido creado · total $' + (total / 100).toFixed(2) + (apartado ? ' · apartado 50%' : ''));
    });
  } finally { await session.endSession(); }
  return db.collection('pedidos').findOne({ _id: folio });
}

async function cambiarEstado(db, client, usuario, id, nuevo, versionCliente) {
  if (!ESTADOS.includes(nuevo)) throw new Rechazo('Estado inválido');
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const p = await db.collection('pedidos').findOne({ _id: id }, { session });
      if (!p) throw new Rechazo('Pedido no encontrado', 404);
      if (p.estado === 'Cancelado' || p.estado === 'Entregado') throw new Rechazo('El pedido ya está cerrado');
      if (nuevo === 'Entregado' && p.saldo_centavos > 0) throw new Rechazo('No se puede entregar con saldo pendiente');
      // Bloqueo de edición simultánea: solo actualiza si nadie cambió el pedido antes.
      const r = await db.collection('pedidos').updateOne({ _id: id, version: Number(versionCliente) }, { $set: { estado: nuevo }, $inc: { version: 1 } }, { session });
      if (!r.matchedCount) throw new Rechazo('Otra persona modificó este pedido. Recarga el panel.', 409);
      if (nuevo === 'Cancelado') {
        for (const i of p.items.filter(x => x.tipo === 'producto')) {
          await db.collection('productos').updateOne({ _id: i.producto_id, 'variantes.ml': i.ml }, { $inc: { 'variantes.$.stock': i.cantidad } }, { session });
          await log(db, session, usuario, 'productos', 'update', i.producto_id, 'stock devuelto +' + i.cantidad);
        }
      }
      await log(db, session, usuario, 'pedidos', 'update', id, 'estado: ' + p.estado + ' → ' + nuevo);
    });
  } finally { await session.endSession(); }
}

async function liquidar(db, usuario, id) {
  const p = await db.collection('pedidos').findOne({ _id: id });
  if (!p) throw new Rechazo('Pedido no encontrado', 404);
  if (!p.saldo_centavos) throw new Rechazo('El pedido no tiene saldo');
  await db.collection('pedidos').updateOne({ _id: id }, { $set: { pagado_centavos: p.total_centavos, saldo_centavos: 0 }, $inc: { version: 1 } });
  await log(db, undefined, usuario, 'pedidos', 'update', id, 'saldo $' + (p.saldo_centavos / 100).toFixed(2) + ' → $0 (liquidado)');
}

async function panel(db) {
  const [productos, pedidos, clientes, usuarios, contadores, bitacora] = await Promise.all([
    db.collection('productos').find().toArray(),
    db.collection('pedidos').find().sort({ creado: -1 }).limit(100).toArray(),
    db.collection('clientes').find().limit(100).toArray(),
    db.collection('usuarios').find().toArray(),
    db.collection('contadores').find().toArray(),
    db.collection('bitacora').find().sort({ fecha: -1 }).limit(100).toArray(),
  ]);
  return {
    colecciones: {
      productos, pedidos, clientes,
      usuarios: usuarios.map(u => ({ ...u, contrasena: String(u.contrasena).slice(0, 22) + '…' })),
      contadores,
      bitacora: bitacora.map(b => ({ ...b, fecha_texto: fechaMx(new Date(b.fecha)) })),
    },
    usuarios: USUARIOS.map(([id, nombre, rol]) => ({ id, nombre, rol })),
  };
}

export default async (req) => {
  const url = new URL(req.url);
  const ruta = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const m = req.method;
  try {
    const { db, client } = await getDb();
    if (m === 'GET' && ruta[0] === 'salud') { await db.command({ ping: 1 }); return json({ ok: true, base: db.databaseName }); }
    if (m === 'GET' && ruta[0] === 'productos') {
      let lista = await db.collection('productos').find().toArray();
      if (!lista.length) { await sembrar(db); lista = await db.collection('productos').find().toArray(); }
      return json(lista);
    }
    if (m === 'POST' && ruta[0] === 'pedidos' && ruta.length === 1) return json(await crearPedido(db, client, await req.json()), 201);
    if (m === 'GET' && ruta[0] === 'usuarios') return json(USUARIOS.map(([id, nombre, rol]) => ({ id, nombre, rol })));
    if (m === 'GET' && ruta[0] === 'panel') { personal(req); return json(await panel(db)); }
    if (m === 'PATCH' && ruta[0] === 'pedidos' && ruta[1]) { const u = personal(req); const b = await req.json(); await cambiarEstado(db, client, u, ruta[1], b.estado, b.version); return json({ ok: true }); }
    if (m === 'POST' && ruta[0] === 'pedidos' && ruta[2] === 'liquidar') { const u = personal(req); await liquidar(db, u, ruta[1]); return json({ ok: true }); }
    if (m === 'POST' && ruta[0] === 'reiniciar') { personal(req); await sembrar(db); return json({ ok: true }); }
    return json({ error: 'Ruta no encontrada' }, 404);
  } catch (e) {
    if (e instanceof Rechazo) return json({ error: e.message }, e.status);
    if (e?.code === 121) return json({ error: 'MongoDB rechazó el documento: no cumple el esquema de validación' }, 400);
    console.error(e);
    return json({ error: 'Error del servidor: ' + (e?.message || 'desconocido') }, 500);
  }
};
