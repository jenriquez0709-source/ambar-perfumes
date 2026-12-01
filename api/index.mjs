// Servidor de Ámbar en Vercel: reutiliza la misma API que usa Netlify.
// vercel.json manda todas las rutas /api/* aquí con ?ruta=<lo que sigue de /api/>.
import manejar from '../netlify/functions/api.mjs';

async function conRuta(req) {
  const url = new URL(req.url);
  const ruta = url.searchParams.get('ruta');
  if (ruta !== null) { url.pathname = '/api/' + ruta; url.searchParams.delete('ruta'); }
  const conCuerpo = !['GET', 'HEAD'].includes(req.method);
  return new Request(url, { method: req.method, headers: req.headers, body: conCuerpo ? await req.text() : undefined });
}

export async function GET(req) { return manejar(await conRuta(req)); }
export async function POST(req) { return manejar(await conRuta(req)); }
export async function PATCH(req) { return manejar(await conRuta(req)); }
export async function DELETE(req) { return manejar(await conRuta(req)); }
