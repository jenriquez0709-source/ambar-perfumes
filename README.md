# Ámbar · Perfumería en línea

Tienda en línea de perfumes de marca (Chanel, Dior, Carolina Herrera, Versace…) con base de datos **no relacional (NoSQL) en la nube**: MongoDB Atlas.
El cliente arma su carrito y elige **envío a domicilio** o **recoger en tienda**, y después puede **rastrear su pedido** con su folio y teléfono.
Precios de ejemplo para un proyecto escolar; las marcas pertenecen a sus dueños.
La página se publica en Netlify, y un servidor (Netlify Function) es el único que habla con la base de datos.

```
Capa 1 · Pantalla        public/index.html             (tienda, carrito, rastreo, panel)
Capa 2 · Servidor        netlify/functions/api.mjs     (permisos, precios, cifrado, bitácora)
Capa 3 · Nube            MongoDB Atlas                 (colecciones y validación)
```

## Colecciones en MongoDB

| Colección | Qué guarda |
|---|---|
| productos | Cada perfume de marca con su concentración, género, familia olfativa, notas, presentaciones, precios y existencias. |
| pedidos | El pedido completo en un solo documento: artículos, entrega (envío con dirección cifrada o recoger en tienda), forma de pago, subtotal, envío, total, saldo e historial de estados. |
| clientes | Nombre, teléfono cifrado con AES-256, huella del teléfono para buscarlo e historial de folios. |
| usuarios | Personal de la tienda con contraseña protegida (scrypt). |
| contadores | Folios consecutivos (AMB-260001, AMB-260002…). |
| bitacora | Quién hizo cada cambio, en qué colección, qué cambió y a qué hora. |

Reglas que cumple el sistema: montos en centavos enteros, no se vende sin stock (operación atómica), envío de $99 gratis desde $1,500 calculado en el servidor, "Listo para recoger" solo en pedidos de tienda y "Enviado" solo en pedidos con envío, no se entrega sin registrar el pago, bloqueo de edición simultánea (campo `version`), y un esquema `$jsonSchema` en MongoDB que rechaza pedidos inválidos.

---

## Cómo publicarla (unos 20 minutos)

### Paso 1 · Crear la base de datos en MongoDB Atlas (gratis)

1. Entra a https://www.mongodb.com/cloud/atlas/register y crea una cuenta.
2. Crea un clúster gratuito (**M0 / Free**). Elige cualquier región y dale *Create*.
3. **Usuario de la base de datos:** en *Database Access* → *Add New Database User*. Escribe un usuario y una contraseña (sin símbolos como `@` o `/` para evitar problemas). Rol: *Read and write to any database*.
4. **Acceso de red:** en *Network Access* → *Add IP Address* → *Allow access from anywhere* (`0.0.0.0/0`). Es necesario porque Netlify usa direcciones que cambian.
5. **Cadena de conexión:** en *Database* → *Connect* → *Drivers*. Copia la cadena, que se ve así:
   `mongodb+srv://USUARIO:<password>@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority`
   Cambia `<password>` por la contraseña del paso 3. Guárdala, la usarás en el paso 3.

### Paso 2 · Subir el proyecto a GitHub

1. Crea un repositorio nuevo en https://github.com/new (puede ser privado).
2. En el repositorio, *Add file* → *Upload files*, y arrastra **el contenido** de esta carpeta (`public`, `netlify`, `package.json`, `netlify.toml`, `README.md`, `.gitignore`).
3. *Commit changes*.

### Paso 3 · Publicar en Netlify

1. Entra a https://app.netlify.com → *Add new site* → *Import an existing project* → *GitHub* → elige tu repositorio.
2. Netlify lee `netlify.toml` solo. No cambies nada de la configuración de compilación.
3. Antes de publicar (o después, en *Site configuration* → *Environment variables*), agrega estas variables:

| Variable | Valor |
|---|---|
| `MONGODB_URI` | La cadena de conexión del paso 1 |
| `CLAVE_CIFRADO` | 64 caracteres hexadecimales (0-9, a-f). Es la llave AES-256. Si cambia, los teléfonos ya guardados no se podrán leer. |
| `ADMIN_PIN` | La contraseña del panel (el personal la escribe al entrar) |
| `MONGODB_DB` | `ambar` (opcional) |

   Para generar `CLAVE_CIFRADO` con Node instalado: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

4. *Deploy*. Si agregaste las variables después, ve a *Deploys* → *Trigger deploy* → *Deploy site*.

### Paso 4 · Probar

1. Abre la dirección que te da Netlify (algo como `https://ambar-perfumes.netlify.app`).
2. La primera vez que carga la tienda, el servidor crea las colecciones y los 8 perfumes en Atlas.
3. Haz una compra, entra a **Panel y bitácora** con la contraseña y cambia el estado del pedido.
4. En Atlas, *Database* → *Browse Collections* → base `ambar`: ahí verás los documentos reales y la bitácora.

### Si algo falla

| Síntoma | Causa probable |
|---|---|
| "Sin conexión a la base de datos" | `MONGODB_URI` mal copiada, contraseña equivocada, o falta `0.0.0.0/0` en Network Access. |
| "CLAVE_CIFRADO debe tener 64 caracteres" | La llave no tiene exactamente 64 caracteres 0-9/a-f. |
| "Contraseña incorrecta" | La contraseña no coincide con `ADMIN_PIN`, o falta volver a desplegar después de agregarlo. |
| Error 404 en `/api/...` | Subiste la carpeta dentro de otra carpeta. `netlify.toml` debe quedar en la raíz del repositorio. |

Los errores del servidor se ven en Netlify → *Logs* → *Functions* → `api`.

## Rutas de la API

| Método | Ruta | Quién | Qué hace |
|---|---|---|---|
| GET | /api/salud | todos | Prueba la conexión con Atlas |
| GET | /api/tienda | todos | Catálogo, costo de envío y datos de la sucursal (crea el catálogo si no existe) |
| POST | /api/pedidos | todos | Crea un pedido en una transacción: resta stock, registra cliente, folio y bitácora |
| POST | /api/rastreo | todos | Estado de un pedido con folio + teléfono |
| GET | /api/panel | personal (contraseña) | Pedidos con teléfono y dirección descifrados, colecciones y bitácora |
| PATCH | /api/pedidos/:folio | personal (contraseña) | Cambia el estado (con bloqueo por versión) |
| POST | /api/pedidos/:folio/pago | personal (contraseña) | Registra el pago del pedido |
| POST | /api/reiniciar | personal (contraseña) | Borra todo y vuelve a cargar el catálogo de ejemplo |
