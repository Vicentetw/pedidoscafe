// Arma el manual de uso (HTML + PDF) a partir de los tutoriales de la app.
// Los textos salen de frontend/src/app/core/help/tutorials.ts, así el
// manual y la ayuda «?» de cada pantalla nunca se contradicen.
//
// Uso (desde la raíz del repo):  node docs/manual/generar-manual.mjs
// Necesita Chrome o Edge instalado (lo usa para imprimir el PDF).
import { readFileSync, writeFileSync, existsSync, mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const src = readFileSync(join(root, 'frontend/src/app/core/help/tutorials.ts'), 'utf8');

// tutorials.ts es un objeto literal: se le saca el tipado y se evalúa.
const js = src
  .replace(/export interface[^}]*}/, '')
  .replace(/export const TUTORIALS\s*:\s*Record<[^>]*>\s*=/, 'TUTORIALS =');
const ctx = { TUTORIALS: null };
vm.runInNewContext(js, ctx);
const T = ctx.TUTORIALS;

const CAPITULOS = [
  { titulo: 'Primeros pasos del dueño', intro: 'Lo que se hace una sola vez para dejar el local andando, en este orden.',
    claves: ['admin-inicio', 'admin-sucursales', 'admin-menu', 'admin-mesas', 'admin-personal', 'admin-configuracion'] },
  { titulo: 'El mozo en el salón', intro: 'El día a día del mozo: abrir mesas, cargar pedidos, atender avisos, llevar lo que está listo y liberar la mesa.',
    claves: ['staff-mesas', 'staff-entregar', 'admin-pedidos'] },
  { titulo: 'Cocina y barra', intro: 'Qué ve y qué toca la cocina.', claves: ['staff-cocina'] },
  { titulo: 'Mostrador y caja', intro: 'Pedidos para llevar, cobros, cajas físicas y comprobantes.',
    claves: ['staff-mostrador', 'admin-caja', 'admin-cajas', 'admin-comprobantes'] },
  { titulo: 'Stock, clientes y promociones', intro: 'Herramientas para el encargado.',
    claves: ['admin-stock', 'admin-clientes', 'admin-promociones', 'admin-dispositivos'] },
  { titulo: 'Los números del negocio', intro: 'Ventas y reportes.', claves: ['admin-analitica'] },
  { titulo: 'Lo que ve el cliente', intro: 'Para poder explicarle al cliente cómo pedir con el QR.',
    claves: ['cliente-mesa', 'cliente-menu', 'cliente-seguimiento'] },
  { titulo: 'Superadmin', intro: 'Solo para quien administra todas las empresas.', claves: ['platform-empresas'] },
];

// Si se agrega una pantalla nueva y nadie la ubicó arriba, igual sale.
const usadas = new Set(CAPITULOS.flatMap(c => c.claves));
const sueltas = Object.keys(T).filter(k => !usadas.has(k));
if (sueltas.length) CAPITULOS.push({ titulo: 'Otras pantallas', intro: '', claves: sueltas });

const PROBLEMAS = [
  ['La página queda en blanco o dice «No hay conexión con el servidor»',
   'El servidor gratuito se duerme cuando nadie lo usa y tarda hasta un minuto en despertar. Tocá <strong>Reintentar</strong>. Si después de unos minutos sigue igual, entrá a Render y tocá <strong>Manual Deploy → Restart service</strong>.'],
  ['La mesa dice «Pagado» pero falta algo',
   'Mirá la línea de abajo: <strong>🍳 en cocina</strong> ya está cobrado y se está preparando; <strong>✏️ sin mandar</strong> <em>no</em> se cobró: mandalo a la cocina y cobralo aparte.'],
  ['El cliente mandó el pedido y no llega a la cocina',
   'Es el primer pedido de una mesa abierta por QR: espera que el mozo confirme. En Salón tocá <strong>✅ Sí, están</strong>.'],
  ['El cliente no puede entrar a la mesa («La mesa está completa»)',
   'La mesa llegó a sus lugares. Si es del grupo, tocá <strong>+ Sumar 1 lugar</strong> en el aviso, o poné <strong>Personas para hoy</strong> en la mesa.'],
  ['Un cliente escanea y queda esperando («alguien quiere entrar»)',
   'La mesa tenía una cuenta vieja sin cerrar. Tocá <strong>👉 Ver la mesa</strong> y elegí si son los mismos o gente nueva.'],
  ['Alguien de afuera entró a una mesa',
   'Sacalo con <strong>quitar de la mesa</strong> al lado de su nombre. Si el QR se filtró, en Mesas y QR tocá <strong>Rotar</strong> e imprimí el nuevo.'],
  ['No sé qué hace un botón',
   'Tocá el <strong>?</strong> de arriba de la pantalla: explica esa pantalla paso a paso.'],
];

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const hoy = new Date().toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });

let indice = '', cuerpo = '';
CAPITULOS.forEach((c, i) => {
  const n = i + 2;
  indice += `<li><strong>${n}.</strong> ${esc(c.titulo)}</li>`;
  cuerpo += `<section class="capitulo"><h2>${n}. ${esc(c.titulo)}</h2>${c.intro ? `<p class="intro">${esc(c.intro)}</p>` : ''}`;
  for (const k of c.claves) {
    const t = T[k]; if (!t) continue;
    cuerpo += `<div class="tema"><h3>${esc(t.title)}</h3><ol>${t.steps.map(s => `<li>${s}</li>`).join('')}</ol>`;
    if (t.tip) cuerpo += `<p class="nota">💡 ${t.tip}</p>`;
    cuerpo += `</div>`;
  }
  cuerpo += `</section>`;
});
const nProb = CAPITULOS.length + 2;
indice += `<li><strong>${nProb}.</strong> Problemas frecuentes</li>`;
cuerpo += `<section class="capitulo"><h2>${nProb}. Problemas frecuentes</h2>` +
  PROBLEMAS.map(([p, r]) => `<div class="tema"><h3>${esc(p)}</h3><p>${r}</p></div>`).join('') + `</section>`;

const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Restia Pedidos — Manual de uso</title>
<style>
  @page { size: A4; margin: 16mm 15mm; }
  :root { --c: #8a4b2a; --claro: #f6ece4; --gris: #5b5550; }
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Roboto, Arial, sans-serif; color: #211c18; font-size: 13pt; line-height: 1.5; margin: 0; }
  h1 { font-size: 30pt; color: var(--c); margin: 0 0 8pt; }
  h2 { font-size: 20pt; color: var(--c); border-bottom: 3px solid var(--claro); padding-bottom: 4pt; margin: 0 0 10pt; }
  h3 { font-size: 15pt; margin: 16pt 0 6pt; }
  ol { padding-left: 22pt; margin: 0 0 8pt; } li { margin-bottom: 6pt; }
  .capitulo { page-break-before: always; }
  .tema { page-break-inside: auto; } h3 { page-break-after: avoid; }
  .intro { color: var(--gris); font-size: 13pt; }
  .nota { background: var(--claro); border-radius: 8px; padding: 8pt 12pt; }
  .portada { height: 255mm; display: flex; flex-direction: column; justify-content: center; }
  .portada .sub { font-size: 17pt; color: var(--gris); margin-bottom: 26pt; }
  .caja { border-left: 5px solid var(--c); background: var(--claro); padding: 10pt 16pt; border-radius: 6px; }
  .indice { list-style: none; padding: 0; font-size: 15pt; } .indice li { margin-bottom: 8pt; }
  .q { display: inline-block; width: 1.4em; height: 1.4em; border-radius: 50%; background: var(--c); color: #fff; text-align: center; font-weight: 700; }
</style></head><body>
<section class="portada">
  <h1>Restia Pedidos</h1>
  <div class="sub">Manual de uso — paso a paso para cada puesto del local</div>
  <div class="caja">Versión del ${hoy}. Los textos son los mismos de la ayuda <span class="q">?</span> de cada pantalla.<br>Página: <strong>restiapedidos.web.app</strong></div>
</section>
<section class="capitulo">
  <h2>1. Cómo usar este manual</h2>
  <p>Cada puesto tiene su capítulo: buscá el tuyo en el índice. No hace falta leerlo entero.</p>
  <p>En la aplicación, cada pantalla tiene arriba el botón <span class="q">?</span>: lo tocás y te explica esa pantalla, con las mismas palabras que acá.</p>
  <h3>Índice</h3>
  <ul class="indice"><li><strong>1.</strong> Cómo usar este manual</li>${indice}</ul>
</section>
${cuerpo}
</body></html>`;

const outHtml = join(here, 'manual.html');
const outPdf = join(here, 'Manual_de_uso_Restia_Pedidos.pdf');
writeFileSync(outHtml, html);

const navegadores = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
];
const nav = navegadores.find(existsSync);
if (!nav) { console.log('HTML listo; no encontré Chrome/Edge para el PDF:', outHtml); process.exit(0); }
// Se imprime en una carpeta temporal (perfil aparte: con Chrome abierto el
// modo sin ventana no arranca con el mismo perfil) y después se copia: si el
// PDF está abierto en otro programa, no se puede pisar y Chrome no avisa.
const tmp = mkdtempSync(join(tmpdir(), 'manual-'));
const tmpPdf = join(tmp, 'manual.pdf');
execFileSync(nav, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--user-data-dir=${join(tmp, 'perfil')}`,
  `--print-to-pdf=${tmpPdf}`, pathToFileURL(outHtml).href], { stdio: 'ignore' });
if (!existsSync(tmpPdf)) { console.error('No se generó el PDF (Chrome/Edge falló).'); process.exit(1); }
try {
  copyFileSync(tmpPdf, outPdf);
} catch (err) {
  console.error(`No se pudo guardar ${outPdf}: ¿está abierto en otro programa? Cerralo y volvé a correr. (${err.code})`);
  process.exit(1);
}
console.log('Manual listo:', outPdf);
