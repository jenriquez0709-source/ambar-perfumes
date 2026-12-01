// API de Ámbar · Perfumería en línea
// Capa 02 (servidor): inicia sesiones, revisa el rol en cada acción, calcula precios,
// envío y saldos, cifra datos y guarda todo en MongoDB Atlas (capa 03, NoSQL en la nube).
import { MongoClient } from 'mongodb';
import crypto from 'node:crypto';

export const config = { path: '/api/*' };

let clientPromise;
function getDb() {
  if (!process.env.MONGODB_URI) throw new Error('Falta la variable MONGODB_URI');
  if (!clientPromise) clientPromise = new MongoClient(process.env.MONGODB_URI).connect();
  return clientPromise.then(c => ({ client: c, db: c.db(process.env.MONGODB_DB || 'ambar') }));
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
class Rechazo extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- Seguridad: AES-256-GCM, huella HMAC, contraseñas scrypt y sesiones firmadas ----------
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
const hashPass = p => { const s = crypto.randomBytes(16).toString('hex'); return 'scrypt:' + s + ':' + crypto.scryptSync(String(p), s, 32).toString('hex'); };
function verificarPass(p, guardado) {
  const [tipo, sal, hash] = String(guardado || '').split(':');
  if (tipo !== 'scrypt' || !sal || !hash) return false;
  const a = crypto.scryptSync(String(p), sal, 32), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const iguales = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const firmaKey = () => crypto.createHmac('sha256', clave()).update('sesiones-ambar').digest();
function crearToken(datos, horas) {
  const cuerpo = Buffer.from(JSON.stringify({ ...datos, exp: Date.now() + horas * 3600e3 })).toString('base64url');
  return cuerpo + '.' + crypto.createHmac('sha256', firmaKey()).update(cuerpo).digest('base64url');
}
function leerToken(req) {
  const t = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const [cuerpo, firma] = t.split('.');
  if (!cuerpo || !firma) return null;
  const esperada = crypto.createHmac('sha256', firmaKey()).update(cuerpo).digest('base64url');
  if (!iguales(firma, esperada)) return null;
  try { const d = JSON.parse(Buffer.from(cuerpo, 'base64url').toString()); return d.exp > Date.now() ? d : null; } catch { return null; }
}
// Permisos: el servidor decide qué puede hacer cada rol.
function exigir(req, ...roles) {
  const s = leerToken(req);
  if (!s) throw new Rechazo('Inicia sesión para continuar', 401);
  if (!roles.includes(s.rol)) throw new Rechazo('Tu cuenta no tiene permiso para esta acción', 403);
  return s;
}

// ---------- Catálogo (precios en pesos mexicanos, guardados en centavos) ----------
const VERSION_CATALOGO = 3;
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
const SUCURSAL = { nombre: 'Ámbar · Sucursal Centro', direccion: 'Arteaga 6, Zona Centro, 36900 Pénjamo, Gto.', horario: 'Lunes a sábado de 10:00 a 20:00' };
const PAGOS = { tienda: ['contra_entrega'], envio: ['contra_entrega'] }; // solo pago contra entrega
const ESTADOS = ['Recibido', 'Preparando', 'Listo para recoger', 'Enviado', 'Entregado', 'Cancelado'];
// Personal: cada rol tiene su propia contraseña (variables de entorno en Netlify).
const USUARIOS = [['administrador', 'Administrador', 'admin', 'administrador@ambar.mx'], ['empleado', 'Empleado', 'empleado', 'empleado@ambar.mx']];
const PASS_DE = { admin: () => process.env.ADMIN_PIN, empleado: () => process.env.EMPLEADO_PASS };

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
const fechaMx = d => new Date(d).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' });
const pesos = c => '$' + (c / 100).toLocaleString('es-MX', { minimumFractionDigits: 2 });
const txt = (v, n) => String(v ?? '').trim().slice(0, n);
async function log(db, session, usuario, coleccion, accion, documento, cambios) {
  await db.collection('bitacora').insertOne({ fecha: ahora(), usuario, coleccion, accion, documento, cambios }, { session });
}

async function sembrar(db) {
  for (const c of ['productos', 'pedidos', 'clientes', 'usuarios', 'contadores', 'bitacora']) {
    await db.collection(c).drop().catch(() => {});
  }
  await db.createCollection('pedidos', { validator: ESQUEMA_PEDIDOS, validationAction: 'error' });
  await db.collection('productos').insertMany(PRODUCTOS);
  await db.collection('usuarios').insertMany(USUARIOS.map(([_id, nombre, rol, correo]) => ({ _id, nombre, rol, correo, contrasena: hashPass(PASS_DE[rol]() || 'sin-configurar') })));
  await db.collection('contadores').insertMany([
    { _id: 'pedidos', anio: new Date().getFullYear(), prefijo: 'AMB', ultimo: 0 },
    { _id: 'clientes', ultimo: 0 },
    { _id: 'catalogo', version: VERSION_CATALOGO },
  ]);
  await db.collection('clientes').createIndex({ huella_telefono: 1 }, { unique: true });
  await db.collection('clientes').createIndex({ correo: 1 }, { unique: true, partialFilterExpression: { correo: { $type: 'string' } } });
  await db.collection('pedidos').createIndex({ cliente_id: 1, creado: -1 });
  await db.collection('pedidos').createIndex({ estado: 1, creado: -1 });
  await db.collection('productos').createIndex({ marca: 1, genero: 1 });
  await db.collection('bitacora').createIndex({ usuario: 1, fecha: -1 });
  await log(db, undefined, 'sistema', 'productos', 'insert', PRODUCTOS.length + ' productos', 'Catálogo de marcas cargado');
}
async function asegurarCatalogo(db) {
  const v = await db.collection('contadores').findOne({ _id: 'catalogo' });
  if (!v || v.version !== VERSION_CATALOGO) await sembrar(db);
}

// ---------- Cuentas y sesiones ----------
const perfilCliente = c => ({ rol: 'cliente', id: c._id, nombre: c.nombre, correo: c.correo });
async function registrar(db, body) {
  const nombre = txt(body.nombre, 80), correo = txt(body.correo, 120).toLowerCase(), tel = String(body.telefono || '').replace(/\D/g, ''), pass = String(body.contrasena || '');
  if (!nombre) throw new Rechazo('Escribe tu nombre');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) throw new Rechazo('Escribe un correo válido');
  if (tel.length !== 10) throw new Rechazo('El teléfono debe tener 10 dígitos');
  if (pass.length < 6) throw new Rechazo('La contraseña debe tener al menos 6 caracteres');
  if (USUARIOS.some(u => u[3] === correo) || correo.endsWith('@ambar.mx')) throw new Rechazo('Ese correo es del personal de la tienda');
  if (await db.collection('clientes').findOne({ correo })) throw new Rechazo('Ya existe una cuenta con ese correo. Inicia sesión.', 409);
  if (await db.collection('clientes').findOne({ huella_telefono: huella(tel) })) throw new Rechazo('Ya existe una cuenta con ese teléfono', 409);
  const n = await db.collection('contadores').findOneAndUpdate({ _id: 'clientes' }, { $inc: { ultimo: 1 } }, { returnDocument: 'after', upsert: true });
  const c = { _id: 'CL-' + String(n.ultimo).padStart(3, '0'), nombre, correo, telefono_cifrado: cifrar(tel), huella_telefono: huella(tel), contrasena: hashPass(pass), historial: [], creado: ahora() };
  await db.collection('clientes').insertOne(c);
  await log(db, undefined, c._id, 'clientes', 'insert', c._id, 'Cuenta de cliente creada');
  return { token: crearToken(perfilCliente(c), 24 * 30), perfil: perfilCliente(c) };
}
async function login(db, body) {
  // Un solo formulario: el servidor reconoce si el correo es del personal o de un cliente.
  const correo = txt(body.correo || body.usuario, 120).toLowerCase();
  const u = USUARIOS.find(x => x[0] === correo || x[3] === correo);
  if (u) {
    const esperada = PASS_DE[u[2]]();
    if (!esperada || !iguales(body.contrasena || '', esperada)) throw new Rechazo('Correo o contraseña incorrectos', 401);
    const perfil = { rol: u[2], id: u[0], nombre: u[1] };
    await log(db, undefined, u[0], 'usuarios', 'login', u[0], 'Inicio de sesión (' + (u[2] === 'admin' ? 'administrador' : 'empleado') + ')');
    return { token: crearToken(perfil, 10), perfil };
  }
  const c = await db.collection('clientes').findOne({ correo });
  if (!c || !verificarPass(body.contrasena, c.contrasena)) throw new Rechazo('Correo o contraseña incorrectos', 401);
  return { token: crearToken(perfilCliente(c), 24 * 30), perfil: perfilCliente(c) };
}

// ---------- Pedidos ----------
async function crearPedido(db, client, ses, body) {
  const cl = await db.collection('clientes').findOne({ _id: ses.id });
  if (!cl) throw new Rechazo('Tu cuenta ya no existe. Inicia sesión de nuevo.', 401);
  const tipo = body?.entrega?.tipo === 'envio' ? 'envio' : 'tienda';
  const metodo = String(body?.pago || '');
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
        await log(db, session, cl._id, 'productos', 'update', r._id, 'stock ' + ml + ' ml: ' + (v.stock + cantidad) + ' → ' + v.stock);
      }
      const c = await db.collection('contadores').findOneAndUpdate({ _id: 'pedidos' }, { $inc: { ultimo: 1 } }, { session, returnDocument: 'after', upsert: true });
      folio = (c.prefijo || 'AMB') + '-' + String(c.anio || 2026).slice(2) + String(c.ultimo).padStart(4, '0');
      await db.collection('clientes').updateOne({ _id: cl._id }, { $push: { historial: folio } }, { session });
      const subtotal = items.reduce((a, x) => a + x.precio_centavos * x.cantidad, 0);
      const envio = tipo === 'envio' && subtotal < ENVIO_GRATIS_DESDE ? ENVIO_CENTAVOS : 0;
      const total = subtotal + envio;
      await db.collection('pedidos').insertOne({
        _id: folio, cliente_id: cl._id, cliente_nombre: cl.nombre, telefono_cifrado: cl.telefono_cifrado, items,
        entrega: tipo === 'envio' ? { tipo, direccion_cifrada: cifrar(JSON.stringify(direccion)) } : { tipo, sucursal: SUCURSAL.nombre },
        pago: { metodo, estado: 'pendiente' },
        subtotal_centavos: subtotal, envio_centavos: envio, total_centavos: total, pagado_centavos: 0, saldo_centavos: total,
        estado: 'Recibido', historial_estados: [{ estado: 'Recibido', fecha: ahora() }], creado: ahora(), version: 1,
      }, { session });
      await log(db, session, cl._id, 'pedidos', 'insert', folio, 'Pedido en línea · ' + (tipo === 'envio' ? 'envío a domicilio' : 'recoger en tienda') + ' · total ' + pesos(total));
    });
  } finally { await session.endSession(); }
  return db.collection('pedidos').findOne({ _id: folio }, { projection: { telefono_cifrado: 0 } });
}

const vistaCliente = p => ({ _id: p._id, estado: p.estado, historial_estados: p.historial_estados, entrega: p.entrega.tipo === 'tienda' ? { tipo: 'tienda', sucursal: SUCURSAL } : { tipo: 'envio' },
  items: p.items, subtotal_centavos: p.subtotal_centavos, envio_centavos: p.envio_centavos, total_centavos: p.total_centavos, saldo_centavos: p.saldo_centavos, pago: p.pago, creado: p.creado });
function vistaPersonal(p) {
  let dir = null;
  if (p.entrega?.direccion_cifrada) { try { dir = JSON.parse(descifrar(p.entrega.direccion_cifrada)); } catch { dir = null; } }
  const { telefono_cifrado, ...resto } = p;
  return { ...resto, telefono: descifrar(telefono_cifrado), direccion: dir };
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
      if (!r.matchedCount) throw new Rechazo('Otra persona modificó este pedido. Actualiza la lista.', 409);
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

// El cliente puede cancelar su propio pedido mientras no esté listo ni enviado.
const CANCELABLE = ['Recibido', 'Preparando'];
async function cancelarPorCliente(db, client, ses, id) {
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const p = await db.collection('pedidos').findOne({ _id: id, cliente_id: ses.id }, { session });
      if (!p) throw new Rechazo('Pedido no encontrado', 404);
      if (!CANCELABLE.includes(p.estado)) throw new Rechazo('Este pedido ya no se puede cancelar porque está ' + p.estado.toLowerCase());
      const r = await db.collection('pedidos').updateOne({ _id: id, estado: p.estado },
        { $set: { estado: 'Cancelado', cancelado_por: 'cliente' }, $push: { historial_estados: { estado: 'Cancelado', fecha: ahora(), usuario: ses.id } }, $inc: { version: 1 } }, { session });
      if (!r.matchedCount) throw new Rechazo('El pedido cambió. Actualiza la página.', 409);
      for (const i of p.items) {
        await db.collection('productos').updateOne({ _id: i.producto_id, 'variantes.ml': i.ml }, { $inc: { 'variantes.$.stock': i.cantidad } }, { session });
        await log(db, session, ses.id, 'productos', 'update', i.producto_id, 'stock devuelto +' + i.cantidad);
      }
      await log(db, session, ses.id, 'pedidos', 'update', id, 'estado: ' + p.estado + ' → Cancelado (por el cliente)');
    });
  } finally { await session.endSession(); }
}

// Eliminación: el cliente borra su propia cuenta (deleteOne en clientes).
// Sus pedidos anteriores se conservan para la contabilidad, pero sin nombre ni teléfono.
async function eliminarCuenta(db, client, ses, body) {
  const c = await db.collection('clientes').findOne({ _id: ses.id });
  if (!c) throw new Rechazo('La cuenta ya no existe', 404);
  if (!verificarPass(body?.contrasena || '', c.contrasena)) throw new Rechazo('La contraseña no es correcta', 403);
  const suyos = await db.collection('pedidos').find({ cliente_id: c._id }).toArray();
  const enCurso = suyos.filter(p => !['Entregado', 'Cancelado'].includes(p.estado)).length;
  if (enCurso) throw new Rechazo('Tienes ' + enCurso + ' pedido(s) en curso. Cancélalos o espera a que se entreguen antes de eliminar tu cuenta.');
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      if (suyos.length) await db.collection('pedidos').updateMany({ cliente_id: c._id }, { $set: { cliente_nombre: 'Cliente eliminado', cliente_eliminado: true }, $unset: { telefono_cifrado: '' } }, { session });
      const r = await db.collection('clientes').deleteOne({ _id: c._id }, { session });
      if (!r.deletedCount) throw new Rechazo('No se pudo eliminar la cuenta', 409);
      await log(db, session, c._id, 'clientes', 'delete', c._id, 'Cuenta eliminada por el cliente' + (suyos.length ? ' · ' + suyos.length + ' pedido(s) anonimizados' : ''));
    });
  } finally { await session.endSession(); }
}

// Solo el administrador cambia precios y existencias.
async function editarProducto(db, usuario, id, body) {
  const ml = Number(body.ml);
  const p = await db.collection('productos').findOne({ _id: id });
  const v = p && p.variantes.find(x => x.ml === ml);
  if (!v) throw new Rechazo('Presentación no encontrada', 404);
  const cambios = {}, texto = [];
  if (body.stock !== undefined) {
    const s = Number(body.stock);
    if (!Number.isInteger(s) || s < 0 || s > 999) throw new Rechazo('Las existencias deben ser un número entero de 0 a 999');
    cambios['variantes.$.stock'] = s; texto.push('stock ' + ml + ' ml: ' + v.stock + ' → ' + s);
  }
  if (body.precio_centavos !== undefined) {
    const c = Number(body.precio_centavos);
    if (!Number.isInteger(c) || c < 100) throw new Rechazo('El precio no es válido');
    cambios['variantes.$.precio_centavos'] = c; texto.push('precio ' + ml + ' ml: ' + pesos(v.precio_centavos) + ' → ' + pesos(c));
  }
  if (!texto.length) throw new Rechazo('No hay cambios');
  await db.collection('productos').updateOne({ _id: id, 'variantes.ml': ml }, { $set: cambios });
  await log(db, undefined, usuario, 'productos', 'update', id, texto.join(' · '));
}

// Resumen del administrador con el pipeline de agregación de MongoDB.
async function resumen(db) {
  const [porEstado, porMarca, dinero] = await Promise.all([
    db.collection('pedidos').aggregate([{ $group: { _id: '$estado', pedidos: { $sum: 1 } } }]).toArray(),
    db.collection('pedidos').aggregate([
      { $match: { estado: { $ne: 'Cancelado' } } }, { $unwind: '$items' },
      { $group: { _id: '$items.marca', piezas: { $sum: '$items.cantidad' }, ventas_centavos: { $sum: { $multiply: ['$items.precio_centavos', '$items.cantidad'] } } } },
      { $sort: { ventas_centavos: -1 } }]).toArray(),
    db.collection('pedidos').aggregate([
      { $match: { estado: { $ne: 'Cancelado' } } },
      { $group: { _id: null, cobrado: { $sum: '$pagado_centavos' }, por_cobrar: { $sum: '$saldo_centavos' }, pedidos: { $sum: 1 } } }]).toArray(),
  ]);
  const prods = await db.collection('productos').find().toArray();
  const bajo = prods.flatMap(p => p.variantes.filter(v => v.stock <= 3).map(v => ({ producto: p.marca + ' ' + p.nombre, ml: v.ml, stock: v.stock })));
  const clientes = await db.collection('clientes').countDocuments({});
  return { dinero: dinero[0] || { cobrado: 0, por_cobrar: 0, pedidos: 0 }, porEstado, porMarca, bajo, clientes };
}

async function colecciones(db) {
  const [productos, pedidos, clientes, usuarios, contadores, bitacora] = await Promise.all([
    db.collection('productos').find().toArray(),
    db.collection('pedidos').find().sort({ creado: -1 }).limit(50).toArray(),
    db.collection('clientes').find().limit(50).toArray(),
    db.collection('usuarios').find().toArray(),
    db.collection('contadores').find().toArray(),
    db.collection('bitacora').find().sort({ fecha: -1 }).limit(30).toArray(),
  ]);
  const corta = h => String(h || '').slice(0, 22) + '…';
  return {
    productos, pedidos, contadores, bitacora,
    clientes: clientes.map(c => ({ ...c, contrasena: corta(c.contrasena) })),
    usuarios: usuarios.map(u => ({ ...u, contrasena: corta(u.contrasena) })),
  };
}

export default async (req) => {
  const url = new URL(req.url);
  const ruta = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const m = req.method, r0 = ruta[0];
  try {
    const { db, client } = await getDb();
    // Público
    if (m === 'GET' && r0 === 'salud') { await db.command({ ping: 1 }); return json({ ok: true, base: db.databaseName }); }
    if (m === 'GET' && r0 === 'tienda') {
      await asegurarCatalogo(db);
      const productos = await db.collection('productos').find().sort({ marca: 1, nombre: 1 }).toArray();
      return json({ productos, envio: { costo_centavos: ENVIO_CENTAVOS, gratis_desde_centavos: ENVIO_GRATIS_DESDE }, sucursal: SUCURSAL });
    }
    if (m === 'POST' && r0 === 'registro') { await asegurarCatalogo(db); return json(await registrar(db, await req.json()), 201); }
    if (m === 'POST' && r0 === 'login') { await asegurarCatalogo(db); return json(await login(db, await req.json())); }
    if (m === 'GET' && r0 === 'sesion') { const s = leerToken(req); if (!s) throw new Rechazo('Sesión vencida', 401); return json({ perfil: { rol: s.rol, id: s.id, nombre: s.nombre, correo: s.correo } }); }

    // Cliente
    if (m === 'POST' && r0 === 'pedidos' && ruta.length === 1) { const s = exigir(req, 'cliente'); return json(await crearPedido(db, client, s, await req.json()), 201); }
    if (m === 'DELETE' && r0 === 'mi-cuenta') { const s = exigir(req, 'cliente'); await eliminarCuenta(db, client, s, await req.json().catch(() => ({}))); return json({ ok: true }); }
    if (m === 'POST' && r0 === 'mis-pedidos' && ruta[2] === 'cancelar') { const s = exigir(req, 'cliente'); await cancelarPorCliente(db, client, s, ruta[1]); return json({ ok: true }); }
    if (m === 'GET' && r0 === 'mis-pedidos') { const s = exigir(req, 'cliente'); const l = await db.collection('pedidos').find({ cliente_id: s.id }).sort({ creado: -1 }).toArray(); return json(l.map(vistaCliente)); }

    // Empleado y administrador
    if (m === 'GET' && r0 === 'pedidos') { exigir(req, 'empleado', 'admin'); const l = await db.collection('pedidos').find().sort({ creado: -1 }).limit(100).toArray(); return json(l.map(vistaPersonal)); }
    if (m === 'PATCH' && r0 === 'pedidos' && ruta[1]) { const s = exigir(req, 'empleado', 'admin'); const b = await req.json(); await cambiarEstado(db, client, s.id, ruta[1], b.estado, b.version); return json({ ok: true }); }
    if (m === 'POST' && r0 === 'pedidos' && ruta[2] === 'pago') { const s = exigir(req, 'empleado', 'admin'); await registrarPago(db, s.id, ruta[1]); return json({ ok: true }); }
    if (m === 'GET' && r0 === 'bitacora') {
      const s = exigir(req, 'empleado', 'admin');
      const filtro = s.rol === 'admin' ? {} : { usuario: s.id }; // el empleado solo ve sus propios movimientos
      const l = await db.collection('bitacora').find(filtro).sort({ fecha: -1 }).limit(150).toArray();
      return json(l.map(b => ({ ...b, fecha_texto: fechaMx(b.fecha) })));
    }

    // Solo administrador
    if (m === 'PATCH' && r0 === 'productos' && ruta[1]) { const s = exigir(req, 'admin'); await editarProducto(db, s.id, ruta[1], await req.json()); return json({ ok: true }); }
    if (m === 'GET' && r0 === 'resumen') { exigir(req, 'admin'); return json(await resumen(db)); }
    if (m === 'GET' && r0 === 'colecciones') { exigir(req, 'admin'); return json(await colecciones(db)); }
    if (m === 'POST' && r0 === 'reiniciar') { const s = exigir(req, 'admin'); await sembrar(db); await log(db, undefined, s.id, 'sistema', 'reset', 'ambar', 'Base de datos reiniciada'); return json({ ok: true }); }

    return json({ error: 'Ruta no encontrada' }, 404);
  } catch (e) {
    if (e instanceof Rechazo) return json({ error: e.message }, e.status);
    if (e?.code === 121) return json({ error: 'MongoDB rechazó el documento: no cumple el esquema de validación' }, 400);
    if (e?.code === 11000) return json({ error: 'Ese dato ya está registrado' }, 409);
    console.error(e);
    return json({ error: 'Error del servidor: ' + (e?.message || 'desconocido') }, 500);
  }
};
