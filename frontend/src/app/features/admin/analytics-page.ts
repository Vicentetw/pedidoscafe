import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { ScreenHelp } from '../../core/help/screen-help';
import { CurrentUserService } from '../../core/current-user';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';
import { pesos } from '../../core/labels';

interface Branch { id: number; name: string; }
interface Summary {
  ordersCount: number; gross: string; discounts: string; net: string; tips: string; refunds: string;
  avgTicket: string; customers: number; repeatCustomers: number; repeatRate: number; avgPrepMinutes: number | null;
}
interface TopProduct { productId: number; name: string; qty: string; gross: string; }
interface DailyRow { date: string; ordersCount: number; net: string; avgTicket: string; }
type By = 'product' | 'category' | 'waiter' | 'table' | 'hour' | 'weekday' | 'day';
interface ReportRow { key: string; label: string; ordersCount: number; qty?: number; gross: string; discounts?: string; net?: string; share: number; }
interface Report {
  branch: { id: number; name: string }; from: string; to: string; by: By;
  totals: { ordersCount: number; gross: string; discounts: string; net: string };
  rows: ReportRow[];
}
type Quick = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'custom';

const QUICK: { id: Quick; label: string }[] = [
  { id: 'today', label: 'Hoy' }, { id: 'yesterday', label: 'Ayer' }, { id: 'week', label: 'Esta semana' },
  { id: 'month', label: 'Este mes' }, { id: 'lastMonth', label: 'Mes pasado' }, { id: 'custom', label: 'Elegir fechas' },
];
const GROUPS: { id: By; label: string; title: string }[] = [
  { id: 'product', label: '🍽️ Productos', title: 'Ventas por producto' },
  { id: 'category', label: '📂 Categorías', title: 'Ventas por categoría' },
  { id: 'waiter', label: '🧑‍🍳 Mozos', title: 'Ventas por mozo' },
  { id: 'table', label: '🪑 Mesas', title: 'Ventas por mesa' },
  { id: 'hour', label: '🕐 Horarios', title: 'Ventas por horario' },
  { id: 'weekday', label: '📅 Días de la semana', title: 'Ventas por día de la semana' },
  { id: 'day', label: '🗓️ Cada día', title: 'Ventas de cada día' },
];
const FILE_BY: Record<By, string> = {
  product: 'producto', category: 'categoria', waiter: 'mozo', table: 'mesa', hour: 'horario', weekday: 'dia-semana', day: 'dia',
};

/** Fecha 'YYYY-MM-DD' en la hora del dispositivo (no UTC: a la noche toISOString daba "mañana"). */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** Rango de un atajo ("Hoy", "Esta semana" — desde el lunes —, "Mes pasado"...). */
export function quickRange(q: Exclude<Quick, 'custom'>, now = new Date()): { from: string; to: string } {
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  switch (q) {
    case 'today': return { from: localDay(now), to: localDay(now) };
    case 'yesterday': { const a = new Date(y, m, d - 1); return { from: localDay(a), to: localDay(a) }; }
    case 'week': { const monday = new Date(y, m, d - ((now.getDay() + 6) % 7)); return { from: localDay(monday), to: localDay(now) }; }
    case 'month': return { from: localDay(new Date(y, m, 1)), to: localDay(now) };
    case 'lastMonth': return { from: localDay(new Date(y, m - 1, 1)), to: localDay(new Date(y, m, 0)) };
  }
}
/** '2026-12-09' -> '09/12/2026'. */
export function dmy(iso: string): string {
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

// Celda de CSV para Excel en castellano: comillas siempre, comillas internas
// duplicadas, y si empieza con = + - @ (también los de ancho completo) o un
// espacio/salto (nombres que tipea el personal) se le antepone un apóstrofo
// para que la planilla no la tome como fórmula.
function csvCell(v: string): string {
  const s = /^[\s=+\-@\u{FF1D}\u{FF0B}\u{FF0D}\u{FF20}]/u.test(v) ? `'${v}` : v;
  return `"${s.replace(/"/g, '""')}"`;
}
const csvMoney = (v: string | undefined) => (v == null ? '' : Number(v).toFixed(2).replace('.', ','));

/** Arma el CSV (separador ;, decimales con coma, BOM para que Excel lea los acentos). */
export function reportCsv(r: Report, title: string): string {
  const lineLevel = r.by === 'product' || r.by === 'category';
  const head = lineLevel ? ['Nombre', 'Cantidad', 'Pedidos', 'Importe', '%'] : ['Nombre', 'Pedidos', 'Bruto', 'Descuentos', 'Neto', '%'];
  const lines: string[][] = [
    [title], [`Sucursal: ${r.branch.name}`], [`Del ${dmy(r.from)} al ${dmy(r.to)}`], [], head,
  ];
  for (const x of r.rows) {
    const name = r.by === 'day' ? dmy(x.label) : x.label;
    lines.push(lineLevel
      ? [name, String(x.qty ?? 0), String(x.ordersCount), csvMoney(x.gross), String(x.share).replace('.', ',')]
      : [name, String(x.ordersCount), csvMoney(x.gross), csvMoney(x.discounts), csvMoney(x.net), String(x.share).replace('.', ',')]);
  }
  lines.push(lineLevel
    ? ['Total (con descuentos)', '', String(r.totals.ordersCount), csvMoney(r.totals.net), '']
    : ['Total', String(r.totals.ordersCount), csvMoney(r.totals.gross), csvMoney(r.totals.discounts), csvMoney(r.totals.net), '100']);
  return '﻿' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

// Analítica (Fase 12) + Reportes (2026-12-09). Resumen arriba; reporte
// agrupado (producto/categoría/mozo/mesa/horario/día) con "Bajar para
// Excel" e "Imprimir / PDF". Venta = pedido cobrado y no cancelado; los
// días se cortan a la hora de la sucursal. /admin/analitica.
@Component({
  selector: 'app-analytics-page',
  imports: [ScreenHelp, FormsModule],
  template: `
    <div class="page-head no-print"><h1>Analítica</h1><app-screen-help id="admin-analitica" /></div>
    @if (error()) { <p class="err">{{ error() }}</p> }

    <div class="card no-print">
      @if (branches().length > 1) {
        <label class="lbl">Sucursal
          <select [(ngModel)]="branchId" (ngModelChange)="onBranch($event)">
            @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
          </select>
        </label>
      }
      <p class="lbl">¿Qué período?</p>
      <div class="chips" role="group" aria-label="Período">
        @for (q of quicks; track q.id) {
          <button type="button" class="chip" [class.on]="quick() === q.id" [attr.aria-pressed]="quick() === q.id" (click)="pick(q.id)">{{ q.label }}</button>
        }
      </div>
      @if (quick() === 'custom') {
        <div class="row dates">
          <label>Desde <input type="date" [(ngModel)]="from" (ngModelChange)="load()" /></label>
          <label>Hasta <input type="date" [(ngModel)]="to" (ngModelChange)="load()" /></label>
        </div>
      }
      <p class="period">Del <strong>{{ dmy(from) }}</strong> al <strong>{{ dmy(to) }}</strong></p>
    </div>

    @if (summary(); as s) {
      <div class="kpis no-print">
        <div class="kpi"><span class="n">{{ pesos(s.net) }}</span><span class="l">Vendido (neto)</span></div>
        <div class="kpi"><span class="n">{{ s.ordersCount }}</span><span class="l">Pedidos</span></div>
        <div class="kpi"><span class="n">{{ pesos(s.avgTicket) }}</span><span class="l">Ticket promedio</span></div>
        <div class="kpi"><span class="n">{{ pesos(s.gross) }}</span><span class="l">Bruto (antes de descuentos)</span></div>
        <div class="kpi"><span class="n">{{ pesos(s.discounts) }}</span><span class="l">Descuentos</span></div>
        <div class="kpi"><span class="n">{{ pesos(s.refunds) }}</span><span class="l">Devoluciones</span></div>
        <div class="kpi"><span class="n">{{ s.customers }}</span><span class="l">Clientes</span></div>
        <div class="kpi"><span class="n">{{ (s.repeatRate * 100).toFixed(0) }}%</span><span class="l">Clientes que volvieron</span></div>
        <div class="kpi"><span class="n">{{ s.avgPrepMinutes ?? '—' }}</span><span class="l">Min. de preparación</span></div>
      </div>
    }

    <div class="card report">
      <h2 class="no-print">Reporte de ventas</h2>
      <p class="lbl no-print">Ver las ventas por:</p>
      <div class="chips no-print" role="group" aria-label="Ver las ventas por">
        @for (g of groups; track g.id) {
          <button type="button" class="chip" [class.on]="by() === g.id" [attr.aria-pressed]="by() === g.id" (click)="pickBy(g.id)">{{ g.label }}</button>
        }
      </div>

      @if (report(); as r) {
        <div class="print-head">
          <h2>{{ title() }}</h2>
          <p>{{ r.branch.name }} · del {{ dmy(r.from) }} al {{ dmy(r.to) }}</p>
        </div>

        @if (!r.rows.length) {
          <p class="empty">No hubo ventas en este período.</p>
        } @else {
          <div class="scroll"><table class="rep">
            <thead>
              <tr>
                <th>{{ nameHead() }}</th>
                @if (lineLevel()) { <th class="num"><span class="long">Cantidad</span><span class="short">Cant.</span></th> }
                <th class="num" [class.hide-sm]="lineLevel()">Pedidos</th>
                <th class="num">{{ lineLevel() ? 'Importe' : 'Vendido' }}</th>
                <th class="num hide-sm">%</th>
              </tr>
            </thead>
            <tbody>
              @for (x of r.rows; track x.key) {
                <tr>
                  <td>{{ by() === 'day' ? dmy(x.label) : x.label }}</td>
                  @if (lineLevel()) { <td class="num">{{ x.qty }}</td> }
                  <td class="num" [class.hide-sm]="lineLevel()">{{ x.ordersCount }}</td>
                  <td class="num strong">{{ pesos(lineLevel() ? x.gross : x.net) }}</td>
                  <td class="num hide-sm"><span class="bar" [style.width.%]="x.share"></span>{{ pct(x.share) }}</td>
                </tr>
              }
            </tbody>
            <tfoot>
              <tr>
                <td>{{ lineLevel() ? 'Total (con descuentos)' : 'Total' }}</td>
                @if (lineLevel()) { <td></td> }
                <td class="num" [class.hide-sm]="lineLevel()">{{ r.totals.ordersCount }}</td>
                <td class="num strong">{{ pesos(r.totals.net) }}</td>
                <td class="num hide-sm">{{ lineLevel() ? '' : '100 %' }}</td>
              </tr>
            </tfoot>
          </table></div>
        }
        @if (lineLevel() && r.rows.length && r.totals.discounts !== '0.00') {
          <p class="note">Los importes por {{ by() === 'product' ? 'producto' : 'categoría' }} son sin descontar promociones ({{ pesos(r.totals.discounts) }} en descuentos); el total ya los resta.</p>
        }
        <p class="note">Venta = pedido cobrado y no cancelado. No siempre coincide con el cierre de caja (la caja cuenta el efectivo que entró; lo cobrado y después cancelado se revisa en Conciliación).</p>

        @if (r.rows.length) {
          @if (native) {
            <p class="note no-print">Para bajar a Excel o imprimir, abrí el sistema desde la computadora.</p>
          } @else {
            <div class="actions no-print">
              <button type="button" class="big" (click)="downloadCsv()">📥 Bajar para Excel</button>
              <button type="button" class="big" (click)="print()">🖨️ Imprimir / Guardar PDF</button>
            </div>
          }
        }
        @if (printedAt()) { <p class="print-foot">Impreso el {{ printedAt() }}</p> }
      } @else if (loadingReport()) {
        <p class="muted">Cargando…</p>
      }
    </div>

    <div class="cols no-print">
      <div class="card">
        <h3>Top productos</h3>
        <table>
          <thead><tr><th>Producto</th><th>Cant.</th><th>Ingresos</th></tr></thead>
          <tbody>
            @for (p of topProducts(); track p.productId) { <tr><td>{{ p.name }}</td><td>{{ p.qty }}</td><td>{{ pesos(p.gross) }}</td></tr> }
            @empty { <tr><td colspan="3" class="muted">Sin ventas en el período.</td></tr> }
          </tbody>
        </table>
      </div>
      <div class="card">
        <h3>Por día</h3>
        <table>
          <thead><tr><th>Fecha</th><th>Pedidos</th><th>Neto</th><th>Ticket prom.</th></tr></thead>
          <tbody>
            @for (d of daily(); track d.date) { <tr><td>{{ dmy(d.date) }}</td><td>{{ d.ordersCount }}</td><td>{{ pesos(d.net) }}</td><td>{{ pesos(d.avgTicket) }}</td></tr> }
            @empty { <tr><td colspan="4" class="muted">Sin ventas en el período.</td></tr> }
          </tbody>
        </table>
      </div>
    </div>
  `,
  styles: [`
    .err { color: var(--danger); font-size: 1.1rem; }
    .lbl { display:flex; flex-direction:column; gap:4px; font-weight:600; margin: 6px 0; }
    .lbl select { font-size: 1.05rem; min-height: 48px; }
    .row { display:flex; gap:12px; flex-wrap:wrap; align-items:flex-end; }
    .dates label { display:flex; flex-direction:column; gap:4px; }
    .dates input { min-height: 48px; font-size: 1.05rem; }
    .chips { display:flex; flex-wrap:wrap; gap:8px; margin-bottom: 8px; }
    .chip { min-height: 52px; border-radius: 26px; padding: 0 18px; font-size: 1.05rem; }
    .chip.on { background: var(--primary); color: var(--primary-contrast); border-color: var(--primary); font-weight: 600; }
    .period { font-size: 1.15rem; margin: 8px 0 0; }
    .kpis { display:grid; grid-template-columns: repeat(auto-fill, minmax(160px,1fr)); gap:10px; margin: 14px 0; }
    .kpi { background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); padding:12px; display:flex; flex-direction:column; }
    .kpi .n { font-size:1.45rem; font-weight:700; }
    .kpi .l { font-size:0.95rem; color:var(--muted); }
    .report { margin: 14px 0; }
    .scroll { overflow-x: auto; }
    .rep { width:100%; border-collapse: collapse; font-size: 1.1rem; margin-top: 8px; }
    .rep th, .rep td { padding: 10px 8px; border-bottom: 1px solid var(--border); text-align: left; white-space: normal; }
    .rep th { font-size: 0.95rem; color: var(--muted); }
    .rep .num { text-align: right; white-space: nowrap; }
    .rep .strong { font-weight: 700; }
    .rep td.num { position: relative; }
    .rep .bar { position:absolute; right:0; bottom:2px; height:4px; background: var(--primary); opacity: .45; border-radius: 2px; }
    .rep tfoot td { font-weight: 700; border-top: 2px solid var(--border-strong); border-bottom: none; font-size: 1.15rem; }
    .empty { font-size: 1.15rem; color: var(--muted); padding: 16px 0; }
    .note { color: var(--muted); font-size: 0.95rem; margin: 10px 0 0; }
    .actions { display:flex; flex-wrap:wrap; gap:10px; margin-top: 14px; }
    .actions .big { min-height: 56px; font-size: 1.1rem; padding: 0 20px; font-weight: 600; }
    .print-head { display: none; }
    .print-head h2 { margin: 0; }
    .print-foot { display: none; }
    .cols { display:grid; grid-template-columns: 1fr 1fr; gap:16px; }
    @media (max-width: 720px) { .cols { grid-template-columns: 1fr; } .rep { font-size: 1rem; } .rep th, .rep td { padding: 8px 4px; } }
    .rep .short { display: none; }
    @media (max-width: 480px) { .rep .hide-sm { display: none; } .rep .long { display: none; } .rep .short { display: inline; } }
    table { width:100%; border-collapse: collapse; }
    th, td { text-align:left; padding:4px 6px; border-bottom:1px solid var(--border); font-size:0.95em; }
    @media print {
      .no-print { display: none !important; }
      .print-head { display: block; margin-bottom: 8px; }
      .print-foot { display: block; color: #555; font-size: 0.85rem; margin-top: 12px; }
      .report { border: none; box-shadow: none; padding: 0; margin: 0; }
      .rep tr { break-inside: avoid; page-break-inside: avoid; }
      .rep .bar { display: none; }
      .note { color: #333; }
    }
  `],
})
export class AnalyticsPage implements OnInit {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly pesos = pesos;
  readonly dmy = dmy;
  readonly quicks = QUICK;
  readonly groups = GROUPS;
  /** En la app de Android (Capacitor) imprimir y bajar archivos no anda: se avisa. */
  readonly native = !!(globalThis as any).Capacitor?.isNativePlatform?.();

  readonly branches = signal<Branch[]>([]);
  readonly summary = signal<Summary | null>(null);
  readonly topProducts = signal<TopProduct[]>([]);
  readonly daily = signal<DailyRow[]>([]);
  readonly report = signal<Report | null>(null);
  readonly loadingReport = signal(false);
  readonly error = signal('');
  readonly quick = signal<Quick>('week');
  readonly by = signal<By>('product');
  readonly printedAt = signal('');

  readonly lineLevel = computed(() => this.by() === 'product' || this.by() === 'category');
  readonly title = computed(() => GROUPS.find((g) => g.id === this.by())?.title ?? 'Ventas');
  readonly nameHead = computed(() => ({
    product: 'Producto', category: 'Categoría', waiter: 'Mozo', table: 'Mesa', hour: 'Horario', weekday: 'Día', day: 'Fecha',
  } as Record<By, string>)[this.by()]);

  branchId: number | null = null;
  from = quickRange('week').from;
  to = quickRange('week').to;
  private reportSeq = 0;

  constructor() {
    // Ctrl+P (o el menú del navegador) también pone la fecha de impresión.
    globalThis.addEventListener?.('beforeprint', this.stampPrint);
    inject(DestroyRef).onDestroy(() => globalThis.removeEventListener?.('beforeprint', this.stampPrint));
  }
  private stampPrint = () => this.printedAt.set(new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }));

  ngOnInit() {
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.currentUser); if (id) { this.branchId = id; this.load(); } },
      error: (e) => this.fail(e, 'No se pudieron cargar las sucursales.'),
    });
  }
  private fail = (e: any, m: string) => this.error.set(e?.error?.error ?? m);

  onBranch(id: number) { rememberBranch(this.currentUser, id); this.load(); }

  pick(q: Quick) {
    this.quick.set(q);
    if (q !== 'custom') { const r = quickRange(q); this.from = r.from; this.to = r.to; this.load(); }
  }
  pickBy(b: By) { this.by.set(b); this.loadReport(); }

  pct(n: number) { return `${String(n).replace('.', ',')} %`; }

  load() {
    if (!this.branchId || !this.from || !this.to) return;
    if (this.from > this.to) {
      // No dejar en pantalla números de otro período.
      this.summary.set(null); this.topProducts.set([]); this.daily.set([]); this.report.set(null);
      this.error.set('La fecha "desde" tiene que ser anterior a "hasta".');
      return;
    }
    this.error.set('');
    const q = `?branchId=${this.branchId}&from=${this.from}&to=${this.to}`;
    this.api.get<Summary>(`/api/analytics/sales-summary${q}`).subscribe({ next: (s) => this.summary.set(s), error: (e) => this.fail(e, 'No se pudo cargar el resumen.') });
    this.api.get<{ data: TopProduct[] }>(`/api/analytics/top-products${q}&limit=10`).subscribe({ next: (r) => this.topProducts.set(r.data), error: () => {} });
    this.api.get<{ data: DailyRow[] }>(`/api/analytics/daily${q}`).subscribe({ next: (r) => this.daily.set(r.data), error: () => {} });
    this.loadReport();
  }

  loadReport() {
    if (!this.branchId || !this.from || !this.to || this.from > this.to) return;
    const seq = ++this.reportSeq; // si tocan otro botón antes de que llegue, gana el último
    this.loadingReport.set(true);
    this.report.set(null);
    this.api.get<Report>(`/api/analytics/report?branchId=${this.branchId}&from=${this.from}&to=${this.to}&by=${this.by()}`).subscribe({
      next: (r) => { if (seq === this.reportSeq) { this.report.set(r); this.loadingReport.set(false); } },
      error: (e) => { if (seq === this.reportSeq) { this.loadingReport.set(false); this.fail(e, 'No se pudo cargar el reporte.'); } },
    });
  }

  downloadCsv() {
    const r = this.report();
    if (!r) return;
    const blob = new Blob([reportCsv(r, this.title())], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const branch = r.branch.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    a.href = url;
    a.download = `ventas-por-${FILE_BY[r.by]}_${r.from}_a_${r.to}${branch ? '_' + branch : ''}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  print() {
    this.stampPrint();
    setTimeout(() => window.print(), 50); // que se pinte la fecha antes de abrir el diálogo
  }
}
