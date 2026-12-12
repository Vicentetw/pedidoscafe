import { parseServerDate } from '../../core/labels';
import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { LiveEvents, debounced } from '../../core/live-events';
import { environment } from '../../../environments/environment';
import { ScreenHelp } from '../../core/help/screen-help';
import { CurrentUserService } from '../../core/current-user';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';

interface Branch { id: number; name: string; }
interface Station { id: number; name: string; type: string; }
interface Ticket {
  id: number; order_id: number; order_public_id: string; station_id: number | null; station_name: string | null;
  status: string; sequence_no: number; priority: string; channel: string;
  table_code?: string | null; created_at?: string; order_note?: string | null;
  items: { name: string; variant: string | null; qty: number; note: string | null; status: string }[];
}

@Component({
  selector: 'app-staff-kds',
  imports: [ScreenHelp, FormsModule],
  template: `
    <div class="page-head"><h1>Cocina</h1><app-screen-help id="staff-cocina" /></div>
    @if (error()) { <p style="color:var(--danger)">{{ error() }}</p> }

    <div class="bar">
      @if (branches().length > 1) {
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      }
      <select [ngModel]="stationId()" (ngModelChange)="pickStation($event)">
        <option [ngValue]="null">Todas las estaciones</option>
        @for (s of stations(); track s.id) { <option [ngValue]="s.id">{{ s.name }}</option> }
      </select>
      <button (click)="load()">Actualizar</button>
    </div>

    @if (waiting().length) {
      <!-- «Listo, esperando mozo» (2026-12-11): lo que cocina ya terminó y nadie llevó. -->
      <div class="waiting" role="status">
        <strong>Listo, esperando mozo ({{ waiting().length }}):</strong>
        @for (w of waiting(); track w.id) {
          <span class="wchip" [class.late]="waitMin(w) >= 7">{{ w.table_code ? 'Mesa ' + w.table_code : 'Mostrador' }} · {{ waitMin(w) }} min · {{ w.table_code ? (w.waiter_name || 'SIN MOZO') : 'mostrador' }}</span>
        }
      </div>
    }
    <div class="board">
      @for (t of tickets(); track t.id) {
        <div class="ticket p-{{ t.priority }} s-{{ t.status }}">
          <div class="th">
            <span class="where">{{ where(t) }}</span>
            <span class="age" [class]="ageClass(t)">{{ ageLabel(t) }}</span>
          </div>
          <div class="meta">
            <span>#{{ t.sequence_no }} · {{ t.station_name || 'General' }}</span>
            @if (t.priority !== 'NORMAL') { <span class="badge badge-danger">{{ priorityLabel(t.priority) }}</span> }
          </div>
          @if (t.order_note) { <p class="onote">📝 {{ t.order_note }}</p> }
          <ul>
            @for (it of t.items; track $index) {
              <li>
                <span class="q">{{ it.qty }}×</span>
                <span>{{ it.name }}{{ it.variant ? ' (' + it.variant + ')' : '' }}
                  @if (it.note) { <span class="inote">“{{ it.note }}”</span> }
                </span>
              </li>
            }
          </ul>
          <div class="tf">
            <span class="badge" [class]="statusBadge(t.status)">{{ statusLabel(t.status) }}</span>
            @if (t.status !== 'DELIVERED' && canAdvance()) {
              <button class="primary next" [disabled]="busy().has(t.id)" (click)="advance(t)">{{ busy().has(t.id) ? '…' : nextLabel(t.status) }}</button>
            }
          </div>
        </div>
      } @empty { <p class="muted">No hay tickets pendientes.</p> }
    </div>
  `,
  styles: [`
    .waiting { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 12px; margin-bottom: 12px; border: 2px solid var(--warning); border-radius: var(--radius-sm); font-size: 1.05rem; }
    .wchip { padding: 4px 10px; border-radius: var(--radius-pill); background: var(--surface-2); font-weight: 600; }
    .wchip.late { background: var(--danger); color: #fff; }
    .bar { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
    .bar select { width: auto; }
    .board { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px; }
    /* Pensado para leer de lejos: mesa grande, minutos de espera con color, productos a 1.1rem. */
    .ticket { border: 2px solid var(--border); border-radius: 12px; padding: 12px; background: var(--surface); display: flex; flex-direction: column; gap: 6px; }
    .ticket.p-URGENT, .ticket.p-LATE, .ticket.p-VIP { border-color: var(--danger); }
    .ticket.s-READY { border-color: var(--success); }
    .th { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
    .where { font-size: 1.35rem; font-weight: 800; }
    .age { font-weight: 700; font-size: 1rem; white-space: nowrap; }
    .age.warn { color: var(--warning); }
    .age.late { color: var(--danger); }
    .meta { display: flex; justify-content: space-between; align-items: center; gap: 6px; color: var(--muted); font-size: .9rem; }
    .onote { margin: 0; padding: 6px 8px; background: var(--warning-soft); border-radius: 8px; font-size: .95rem; }
    ul { margin: 4px 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; font-size: 1.1rem; }
    li { display: flex; gap: 8px; }
    .q { font-weight: 800; min-width: 2.2em; }
    .inote { display: block; font-style: italic; color: var(--warning); font-size: .98rem; }
    .tf { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: auto; }
    .tf .badge { font-size: .85rem; padding: 4px 10px; }
    .next { min-height: 52px; font-size: 1.05rem; padding: 0 18px; flex: 1; max-width: 60%; }
  `],
})
export class StaffKds implements OnInit, OnDestroy {
  private readonly api = inject(Api);

  readonly branches = signal<Branch[]>([]);
  readonly stations = signal<Station[]>([]);
  private readonly currentUser = inject(CurrentUserService);
  readonly branchId = signal<number | null>(null);
  readonly stationId = signal<number | null>(null);
  readonly tickets = signal<Ticket[]>([]);
  readonly error = signal('');
  // En vivo: cualquier cambio de tickets (nuevo, avanzado, cancelado,
  // modificado) recarga el tablero; core/live-events.ts.
  private readonly reloadSoon = debounced(() => this.load());
  private readonly offLive = inject(LiveEvents).on((e) => {
    if (e.event.startsWith('ticket_') || e.event === 'order_cancelled') this.reloadSoon();
  });
  private poll?: ReturnType<typeof setInterval>;

  ngOnInit() {
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.currentUser); if (id) this.pickBranch(id); },
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudieron cargar las sucursales.'),
    });
  }
  ngOnDestroy() { this.offLive(); clearInterval(this.clock); clearInterval(this.poll); }

  pickBranch(id: number) {
    rememberBranch(this.currentUser, id);
    this.branchId.set(id);
    this.stationId.set(null);
    // K2: cada tablet recuerda su estación (por persona y sucursal), si sigue existiendo.
    this.api.get<{ data: Station[] }>(`/api/kitchen/stations?branchId=${id}`).subscribe({
      next: (r) => {
        this.stations.set(r.data);
        const saved = this.savedStation(id);
        if (saved != null && r.data.some((s) => s.id === saved)) this.stationId.set(saved);
        this.load();
      },
      error: () => { this.stations.set([]); this.load(); },
    });
    clearInterval(this.poll);
    this.poll = setInterval(() => this.load(), 30000); // respaldo si el canal en vivo se corta
  }
  pickStation(id: number | null) {
    this.stationId.set(id);
    try { localStorage.setItem(this.stationKey(this.branchId()), id == null ? '' : String(id)); } catch { /* sin storage */ }
    this.load();
  }
  private stationKey(branchId: number | null) { return `pc.station:${this.currentUser.profile()?.id ?? 'x'}:${branchId ?? 'x'}`; }
  private savedStation(branchId: number): number | null {
    try { const raw = localStorage.getItem(this.stationKey(branchId)); return raw ? Number(raw) : null; } catch { return null; }
  }

  load() {
    if (!this.branchId()) return;
    let url = `/api/kitchen/tickets?branchId=${this.branchId()}`;
    if (this.stationId()) url += `&stationId=${this.stationId()}`;
    this.api.get<{ data: Ticket[] }>(url).subscribe({
      next: (r) => { this.tickets.set(r.data); this.error.set(''); },
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudo cargar el tablero.'),
    });
    this.api.get<{ data: any[] }>(`/api/kitchen/to-deliver?branchId=${this.branchId()}`).subscribe({
      next: (r) => this.waiting.set(r.data ?? []),
      error: () => {},
    });
  }
  readonly waiting = signal<any[]>([]);
  waitMin(w: any) { return Math.max(0, Math.floor((this.now() - parseServerDate(w.ready_at || w.created_at).getTime()) / 60000)); }

  // Para "hace N min": se recalcula cada 30 s sin pedir nada al servidor.
  readonly now = signal(Date.now());
  private clock = setInterval(() => this.now.set(Date.now()), 30000);

  where(t: Ticket) {
    if (t.table_code) return `Mesa ${t.table_code}`;
    return ({ COUNTER: 'Mostrador', TAKEAWAY: 'Para llevar', DELIVERY: 'Delivery' } as Record<string, string>)[t.channel] ?? 'Mostrador';
  }
  private minutes(t: Ticket) { return t.created_at ? Math.max(0, Math.floor((this.now() - parseServerDate(t.created_at).getTime()) / 60000)) : null; }
  ageLabel(t: Ticket) { const m = this.minutes(t); return m == null ? '' : m < 1 ? 'recién' : `hace ${m} min`; }
  ageClass(t: Ticket) { const m = this.minutes(t) ?? 0; return t.status === 'READY' ? '' : m >= 20 ? 'late' : m >= 10 ? 'warn' : ''; }
  statusLabel(s: string) { return ({ QUEUED: 'En cola', PREPARING: 'Preparando', READY: 'Listo para servir', DELIVERED: 'Entregado' } as Record<string, string>)[s] ?? s; }
  statusBadge(s: string) { return 'badge ' + (({ QUEUED: 'badge-info', PREPARING: 'badge-warning', READY: 'badge-success' } as Record<string, string>)[s] ?? ''); }
  priorityLabel(p: string) { return ({ URGENT: 'Urgente', VIP: 'VIP', LATE: 'Atrasado' } as Record<string, string>)[p] ?? p; }

  // Sólo quien puede avanzar tickets ve los botones (el mozo ve Cocina pero no avanza: entrega desde «Para entregar»).
  canAdvance() { return this.currentUser.hasPermission('kitchen:advance_ticket'); }
  nextLabel(s: string) { return { QUEUED: 'Empezar', PREPARING: 'Marcar listo', READY: 'Entregar' }[s] ?? 'Avanzar'; }

  // Un toque = un paso: el botón queda bloqueado hasta que responde el
  // servidor, y se manda el estado que se vio (si otra tablet ya lo avanzó,
  // el servidor no da otro paso: 409 STALE_TICKET y se recarga el tablero).
  readonly busy = signal<Set<number>>(new Set());
  private setBusy(id: number, on: boolean) {
    this.busy.update((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  }
  advance(t: Ticket) {
    if (this.busy().has(t.id)) return;
    this.setBusy(t.id, true);
    this.api.post(`/api/kitchen/tickets/${t.id}/advance`, { from: t.status }).subscribe({
      next: () => { this.setBusy(t.id, false); this.load(); },
      error: (e) => {
        this.setBusy(t.id, false);
        if (e?.error?.code === 'STALE_TICKET') { this.load(); return; }
        this.error.set(e?.error?.error ?? 'No se pudo avanzar.');
      },
    });
  }
}
