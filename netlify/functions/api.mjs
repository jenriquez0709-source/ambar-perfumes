// API de Ámbar · Perfumería en línea
// Capa 02 (servidor): revisa permisos, calcula precios, envío y saldos, cifra datos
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

// ---------- Catálogo (precios de ejemplo en pesos mexicanos, guardados en centavos) ----------
const VERSION_CATALOGO = 2;
const P = (_id, marca, nombre, concentracion, genero, familia, notas, color, forma, v, extra = {}) =>
  ({ _id, marca, nombre, concentracion, genero, familia, notas, color, forma, variantes: v.map(([ml, p, stock]) => ({ ml, precio_centavos: p, stock })), ...extra });
const PRODUCTOS = [
  P('chanel-bleu', 'Chanel', 'Bleu de Chanel', 'Eau de Parfum', 'Hombre', 'Amaderado aromático', ['Toronja', 'Incienso', 'Cedro'], '#1F3A5F', 'rect', [[50, 285000, 6], [100, 389000, 4]], { mas_vendido: true }),
  P('chanel-coco-mademoiselle', 'Chanel', 'Coco Mademoiselle', 'Eau de Parfum', 'Mujer', 'Floral oriental', ['Naranja', 'Rosa', 'Pachulí'], '#E7A7A0', 'rect', [[50, 299000, 5], [100, 409000, 3]]),
  P('dior-sauvage', 'Dior', 'Sauvage', 'Eau de Toilette', 'Hombre', 'Fresco especiado', ['Bergamota', 'Pimienta', 'Ambroxan'], '#3C4F6B', 'tall', [[60, 219000, 10], [100, 289000, 7]], { mas_vendido: true }),
  P('dior-jadore', 'Dior', "J'adore", 'Eau de Parfum', 'Mujer', 'Floral', ['Ylang-ylang', 'Rosa', 'Jazmín'], '#E3B85C', 'round', [[50, 265000, 6], [100, 359000, 4]]),
  P('ch-good-girl', 'Carolina Herrera', 'Good Girl', 'Eau de Parfum', 'Mujer', 'Oriental floral', ['Almendra', 'Jazmín', 'Haba tonka'], '#2A2342', 'facet', [[50, 215000, 8], [80, 279000, 5]]),
  P('rabanne-1-million', 'Rabanne', '1 Million', 'Eau de Toilette', 'Hombre', 'Amaderado especiado', ['Mandarina', 'Canela', 'Cuero'], '#C9A24A', 'rect', [[50, 179000, 9], [100, 239000, 6]]),
  P('lancome-la-vie-est-belle', 'Lancôme', 'La Vie Est Belle', 'Eau de Parfum', 'Mujer', 'Gourmand', ['Pera', 'Iris', 'Praliné'], '#D9A3B5', 'round', [[50, 229000, 7], [100, 309000, 3]]),
  P('versace-eros', 'Versace', 'Eros', 'Eau de Toilette', 'Hombre', 'Fresco aromático', ['Menta', 'Manzana verde', 'Vainilla'], '#3FA39A', 'tall', [[50, 159000, 9], [100, 219000, 5]]),
  P('armani-acqua-di-gio', 'Giorgio Armani', 'Acqua di Giò', 'Eau de Toilette', 'Hombre', 'Acuático', ['Notas marinas', 'Bergamota', 'Pachulí'], '#8DB7C9', 'tall', [[50, 189000, 8], [100, 259000, 6]]),
  P('ysl-libre', 'Yves Saint Laurent', 'Libre', 'Eau de Parfum', 'Mujer', 'Floral lavanda', ['Lavanda', 'Azahar', 'Vainilla'], '#B88B4A', 'rect', [[50, 249000, 6], [90, 329000, 2]]),
  P('jpg-le-male', 'Jean Paul Gaultier', 'Le Male', 'Eau de Toilette', 'Hombre', 'Oriental fougère', ['Lavanda', 'Menta', 'Vainilla'], '#6E8FB8', 'facet', [[75, 199000, 7], [125, 259000, 4]]),
  P('ck-one', 'Calvin Klein', 'CK One', 'Eau de Toilette', 'Unisex', 'Cítrico aromático', ['Bergamota', 'Té verde', 'Almizcle'], '#D8D2C4', 'tall', [[100, 99000, 15], [200, 139000, 8]], { tester_disponible: true }),
];
const ENVIO_CENTAVOS = 9900;
const ENVIO_GRATIS_DESDE = 150000;
const SUCURSAL = { nombre: 'Ámbar · Sucursal Centro', direccion: 'Av. Madero 45, Centro, CDMX', horario: 'Lunes a sábado de 10:00 a 20:00' };
const PAGOS = { tienda: ['pago_en_tienda', 'transferencia'], envio: ['contra_entrega', 'transferencia'] };
const ESTADOS = ['Recibido', 'Preparando', 'Listo para recoger', 'Enviado', 'Entregado', 'Cancelado'];
const USUARIOS = [['elena.duena', 'Elena', 'Dueña'], ['sofia.ventas', 'Sofía', 'Ventas']];

// Regla en la propia base de datos: MongoDB rechaza pedidos que no cumplan este esquema.
const ESQUEMA_PEDIDOS = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['_id', 'cliente_id', 'items', 'entrega', 'pago', 'total_centavos', 'pagado_centavos', 'saldo_centavos', 'estado'],
    properties: {
      items: { bsonType: 'array', minItems: 1 },
      entrega: { bsonType: 'object', required: ['tipo'], properties: { tipo: { enum: ['envio', 'tienda'] } } },
      total_centavos: { bsonType: 'number', minimum: 1 },
      pagado_centavos: { bsonType: 'number', minimum: 0 },
      saldo_centavos: { bsonType: 'number', minimum: 0 },
      estado: { enum: ESTADOS },
    },
  },
};

const ahora = () => new Date();
const fechaMx = d => d.toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'medium' });
const pesos = c => '$' + (c / 100).toLocaleString('es-MX', { minimumFractionDigits: 2 });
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
  await db.collection('contadores').insertMany([
    { _id: 'pedidos', anio: new Date().getFullYear(), prefijo: 'AMB', ultimo: 0 },
    { _id: 'catalogo', version: VERSION_CATALOGO },
  ]);
  await db.collection('clientes').createIndex({ huella_telefono: 1 }, { unique: true });
  await db.collection('pedidos').createIndex({ estado: 1, creado: -1 });
  await db.collection('productos').createIndex({ marca: 1, genero: 1 });
  await db.collection('bitacora').createIndex({ fecha: -1 });
  await log(db, undefined, 'sistema', 'productos', 'insert', PRODUCTOS.length + ' productos', 'Catálogo de marcas cargado');
}
async function asegurarCatalogo(db) {
  const v = await db.collection('contadores').findOne({ _id: 'catalogo' });
  if (!v || v.version !== VERSION_CATALOGO) await sembrar(db);
}

// ---------- Permisos ----------
function personal(req) {
  const pin = req.headers.get('x-admin-pin');
  if (!process.env.ADMIN_PIN || pin !== process.env.ADMIN_PIN) throw new Rechazo('Contraseña incorrecta', 401);
  const u = req.headers.get('x-usuario');
  if (!USUARIOS.some(x => x[0] === u)) throw new Rechazo('Usuario no válido', 401);
  return u;
}

// ---------- Pedidos ----------
const txt = (v, n) => String(v ?? '').trim().slice(0, n);
async function crearPedido(db, client, body) {
  const nombre = txt(body?.cliente?.nombre, 80);
  const tel = String(body?.cliente?.telefono || '').replace(/\D/g, '');
  const correo = txt(body?.cliente?.correo, 120) || null;
  const tipo = body?.entrega?.tipo === 'envio' ? 'envio' : 'tienda';
  const metodo = String(body?.pago || '');
  if (!nombre) throw new Rechazo('Falta el nombre');
  if (tel.length !== 10) throw new Rechazo('El teléfono debe tener 10 dígitos');
  if (!PAGOS[tipo].includes(metodo)) throw new Rechazo('Elige una forma de pago válida para ' + (tipo === 'envio' ? 'envío' : 'recoger en tienda'));
  let direccion = null;
  if (tipo === 'envio') {
    const d = body.entrega.direccion || {};
    direccion = { calle: txt(d.calle, 120), colonia: txt(d.colonia, 80), cp: String(d.cp || '').replace(/\D/g, '').slice(0, 5), ciudad: txt(d.ciudad, 80), referencias: txt(d.referencias, 160) };
    if (!direccion.calle || !direccion.colonia || !direccion.ciudad) throw new Rechazo('Completa la dirección de envío');
    if (direccion.cp.length !== 5) throw new Rechazo('El código postal debe tener 5 dígitos');
  }
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 20) throw new Rechazo('El carrito está vacío');

  const session = client.startSession();
  let folio;
  try {
    await session.withTransaction(async () => {
      const items = [];
      for (const i of body.items) {
        const cantidad = Math.floor(Number(i.cantidad));
        if (!(cantidad >= 1 && cantidad <= 10)) throw new Rechazo('Cantidad inválida');
        const ml = Number(i.ml);
        // Resta el stock solo si alcanza: operación atómica en MongoDB.
        const r = await db.collection('productos').findOneAndUpdate(
          { _id: String(i.producto_id), variantes: { $elemMatch: { ml, stock: { $gte: cantidad } } } },
          { $inc: { 'variantes.$.stock': -cantidad } },
          { session, returnDocument: 'after' });
        if (!r) throw new Rechazo('No hay suficientes piezas de ' + i.producto_id + ' ' + ml + ' ml');
        const v = r.variantes.find(x => x.ml === ml);
        items.push({ producto_id: r._id, marca: r.marca, nombre: r.nombre, concentracion: r.concentracion, ml, cantidad, precio_centavos: v.precio_centavos });
        await log(db, session, 'cliente-web', 'productos', 'update', r._id, 'stock ' + ml + ' ml: ' + (v.stock + cantidad) + ' → ' + v.stock);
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

      const subtotal = items.reduce((a, x) => a + x.precio_centavos * x.cantidad, 0);
      const envio = tipo === 'envio' && subtotal < ENVIO_GRATIS_DESDE ? ENVIO_CENTAVOS : 0;
      const total = subtotal + envio;
      await db.collection('pedidos').insertOne({
        _id: folio, cliente_id: cl._id, cliente_nombre: nombre, telefono_cifrado: cifrar(tel), huella_telefono: h, items,
        entrega: tipo === 'envio' ? { tipo, direccion_cifrada: cifrar(JSON.stringify(direccion)) } : { tipo, sucursal: SUCURSAL.nombre },
        pago: { metodo, estado: 'pendiente' },
        subtotal_centavos: subtotal, envio_centavos: envio, total_centavos: total, pagado_centavos: 0, saldo_centavos: total,
        estado: 'Recibido', historial_estados: [{ estado: 'Recibido', fecha: ahora() }], creado: ahora(), version: 1,
      }, { session });
      await log(db, session, 'cliente-web', 'pedidos', 'insert', folio, 'Pedido en línea · ' + (tipo === 'envio' ? 'envío a domicilio' : 'recoger en tienda') + ' · total ' + pesos(total));
    });
  } finally { await session.endSession(); }
  return db.collection('pedidos').findOne({ _id: folio }, { projection: { telefono_cifrado: 0, huella_telefono: 0 } });
}

async function cambiarEstado(db, client, usuario, id, nuevo, versionCliente) {
  if (!ESTADOS.includes(nuevo)) throw new Rechazo('Estado inválido');
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const p = await db.collection('pedidos').findOne({ _id: id }, { session });
      if (!p) throw new Rechazo('Pedido no encontrado', 404);
      if (p.estado === 'Cancelado' || p.estado === 'Entregado') throw new Rechazo('El pedido ya está cerrado');
      if (nuevo === 'Listo para recoger' && p.entrega.tipo !== 'tienda') throw new Rechazo('Este pedido es con envío a domicilio');
      if (nuevo === 'Enviado' && p.entrega.tipo !== 'envio') throw new Rechazo('Este pedido se recoge en tienda');
      if (nuevo === 'Entregado' && p.saldo_centavos > 0) throw new Rechazo('No se puede entregar sin registrar el pago');
      // Bloqueo de edición simultánea: solo actualiza si nadie cambió el pedido antes.
      const r = await db.collection('pedidos').updateOne({ _id: id, version: Number(versionCliente) },
        { $set: { estado: nuevo }, $push: { historial_estados: { estado: nuevo, fecha: ahora(), usuario } }, $inc: { version: 1 } }, { session });
      if (!r.matchedCount) throw new Rechazo('Otra persona modificó este pedido. Actualiza el panel.', 409);
      if (nuevo === 'Cancelado') {
        for (const i of p.items) {
          await db.collection('productos').updateOne({ _id: i.producto_id, 'variantes.ml': i.ml }, { $inc: { 'variantes.$.stock': i.cantidad } }, { session });
          await log(db, session, usuario, 'productos', 'update', i.producto_id, 'stock devuelto +' + i.cantidad);
        }
      }
      await log(db, session, usuario, 'pedidos', 'update', id, 'estado: ' + p.estado + ' → ' + nuevo);
    });
  } finally { await session.endSession(); }
}

async function registrarPago(db, usuario, id) {
  const p = await db.collection('pedidos').findOne({ _id: id });
  if (!p) throw new Rechazo('Pedido no encontrado', 404);
  if (!p.saldo_centavos) throw new Rechazo('El pedido ya está pagado');
  if (p.estado === 'Cancelado') throw new Rechazo('El pedido está cancelado');
  await db.collection('pedidos').updateOne({ _id: id }, { $set: { pagado_centavos: p.total_centavos, saldo_centavos: 0, 'pago.estado': 'pagado', 'pago.fecha': ahora() }, $inc: { version: 1 } });
  await log(db, undefined, usuario, 'pedidos', 'update', id, 'pago registrado ' + pesos(p.saldo_centavos) + ' (' + p.pago.metodo.replace(/_/g, ' ') + ')');
}

async function rastrear(db, folio, tel) {
  const p = await db.collection('pedidos').findOne({ _id: String(folio).trim().toUpperCase() });
  if (!p || p.huella_telefono !== huella(tel)) throw new Rechazo('No encontramos un pedido con ese folio y teléfono', 404);
  return {
    _id: p._id, cliente_nombre: p.cliente_nombre, estado: p.estado, historial_estados: p.historial_estados,
    entrega: p.entrega.tipo === 'tienda' ? { tipo: 'tienda', sucursal: SUCURSAL } : { tipo: 'envio' },
    items: p.items, total_centavos: p.total_centavos, saldo_centavos: p.saldo_centavos, pago: p.pago, creado: p.creado,
  };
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
  // El personal sí ve teléfono y dirección: el servidor los descifra solo para el panel.
  const vista = pedidos.map(p => {
    let dir = null;
    if (p.entrega?.direccion_cifrada) { try { dir = JSON.parse(descifrar(p.entrega.direccion_cifrada)); } catch { dir = null; } }
    return { ...p, telefono: descifrar(p.telefono_cifrado), direccion: dir };
  });
  return {
    pedidos: vista,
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
    if (m === 'GET' && ruta[0] === 'tienda') {
      await asegurarCatalogo(db);
      const productos = await db.collection('productos').find().sort({ marca: 1, nombre: 1 }).toArray();
      return json({ productos, envio: { costo_centavos: ENVIO_CENTAVOS, gratis_desde_centavos: ENVIO_GRATIS_DESDE }, sucursal: SUCURSAL });
    }
    if (m === 'POST' && ruta[0] === 'pedidos' && ruta.length === 1) return json(await crearPedido(db, client, await req.json()), 201);
    if (m === 'POST' && ruta[0] === 'rastreo') { const b = await req.json(); return json(await rastrear(db, b.folio, b.telefono)); }
    if (m === 'GET' && ruta[0] === 'usuarios') return json(USUARIOS.map(([id, nombre, rol]) => ({ id, nombre, rol })));
    if (m === 'GET' && ruta[0] === 'panel') { personal(req); return json(await panel(db)); }
    if (m === 'PATCH' && ruta[0] === 'pedidos' && ruta[1]) { const u = personal(req); const b = await req.json(); await cambiarEstado(db, client, u, ruta[1], b.estado, b.version); return json({ ok: true }); }
    if (m === 'POST' && ruta[0] === 'pedidos' && ruta[2] === 'pago') { const u = personal(req); await registrarPago(db, u, ruta[1]); return json({ ok: true }); }
    if (m === 'POST' && ruta[0] === 'reiniciar') { personal(req); await sembrar(db); return json({ ok: true }); }
    return json({ error: 'Ruta no encontrada' }, 404);
  } catch (e) {
    if (e instanceof Rechazo) return json({ error: e.message }, e.status);
    if (e?.code === 121) return json({ error: 'MongoDB rechazó el documento: no cumple el esquema de validación' }, 400);
    console.error(e);
    return json({ error: 'Error del servidor: ' + (e?.message || 'desconocido') }, 500);
  }
};
