import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { LiveEvents, debounced } from '../../core/live-events';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';
import { parseServerDate, fecha, FechaPipe } from '../../core/labels';

interface Branch { id: number; name: string; }
interface Ready {
  id: number; order_id: number; order_public_id: string; ready_at: string | null; created_at: string; channel: string; session_id: number | null;
  sequence_no: number | null; station_name: string | null; table_code: string | null;
  waiter_user_id: number | null; waiter_name: string | null; guest_name: string | null;
  items: { name: string; variant: string | null; qty: number }[];
}
interface Staff { id: number; name: string; }
interface Done { id: number; order_id: number; delivered_at: string; table_code: string | null; delivered_by: string | null; delivered_by_id: number | null; delivered_via?: string | null; items: { name: string; variant: string | null; qty: number }[]; }
type View = 'all' | 'tables' | 'counter' | 'mine' | 'waiter';

// «🍽️ Para entregar» (2026-12-11, pedido del dueño): todo lo que cocina marcó
// LISTO y todavía no se entregó, de mesas y de mostrador, con el mozo a cargo.
// La lista sale siempre del servidor: cerrar un aviso ("Después") no la borra.
// La ven mozo, encargado, dueño (y cocina si tiene el permiso de salón).
@Component({
  selector: 'app-to-deliver',
  imports: [FormsModule, ScreenHelp, FechaPipe],
  template: `
    <div class="page-head"><h1>🍽️ Para entregar @if (list().length) { ({{ list().length }}) }</h1><app-screen-help id="staff-entregar" /></div>

    @if (branches().length > 1) {
      <label class="branch">Sucursal
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </label>
    }

    <div class="views" role="group" aria-label="Qué mostrar">
      <button [class.on]="view() === 'all'" (click)="setView('all')">Todo</button>
      <button [class.on]="view() === 'tables'" (click)="setView('tables')">Mesas</button>
      <button [class.on]="view() === 'counter'" (click)="setView('counter')">Mostrador</button>
      <button [class.on]="view() === 'mine'" (click)="setView('mine')">Mías</button>
      <select [ngModel]="waiterFilter()" (ngModelChange)="pickWaiter($event)" aria-label="Ver un mozo">
        <option [ngValue]="null">Un mozo…</option>
        <option [ngValue]="0">Sin mozo</option>
        @for (s of staff(); track s.id) { <option [ngValue]="s.id">{{ s.name }}</option> }
      </select>
    </div>

    @if (error()) { <p class="err" role="alert">{{ error() }} <button class="link" (click)="load()">Probar de nuevo</button></p> }

    @for (t of shown(); track t.id) {
      <div class="row" [class]="'row age-' + ageClass(t)">
        <div class="head">
          <strong class="where">{{ t.table_code ? 'Mesa ' + t.table_code : 'Mostrador #' + t.order_public_id.slice(-5) }}</strong>
          <span class="age">{{ ageLabel(t) }}</span>
        </div>
        <p class="what">{{ itemsLabel(t) }}@if (t.station_name) { <span class="muted"> · {{ t.station_name }}</span> }@if (!t.table_code && t.sequence_no) { <span class="muted"> · en cocina, Nº {{ t.sequence_no }}</span> }</p>
        @if (t.table_code) {
          <p class="who" [class.nobody]="!t.waiter_user_id">
            @if (t.waiter_user_id) { Mozo: <strong>{{ t.waiter_name }}</strong>@if (t.waiter_user_id === me()) { (vos) } }
            @else { Sin mozo }
            @if (t.guest_name) { <span class="muted"> · pidió {{ t.guest_name }}</span> }
          </p>
        } @else if (t.guest_name) {
          <p class="who muted">Para {{ t.guest_name }}</p>
        }
        @if (rowError()[t.id]; as e) { <p class="err small" role="alert">{{ e }}</p> }
        <div class="actions">
          @if (canDeliver(t)) {
            <button class="primary" [disabled]="busy().has(t.id)" (click)="deliver(t)">{{ busy().has(t.id) ? '…' : '👍 Ya lo llevo' }}</button>
          }
          @if (t.table_code && !t.waiter_user_id && canClaim()) {
            <button [disabled]="busy().has(t.id)" (click)="claim(t)">Tomo yo</button>
          }
          @if (t.table_code && canAssign()) {
            <select [ngModel]="t.waiter_user_id" (ngModelChange)="assign(t, $event)" aria-label="Cambiar mozo">
              <option [ngValue]="null" disabled>Cambiar mozo…</option>
              @for (s of staff(); track s.id) { <option [ngValue]="s.id">{{ s.name }}</option> }
            </select>
          }
        </div>
      </div>
    } @empty {
      <p class="empty">{{ loading() ? 'Cargando…' : '✅ No hay nada esperando para entregar.' }}</p>
    }

    <details class="done" (toggle)="onDoneToggle($event)">
      <summary>Entregados hoy @if (doneShown().length) { ({{ doneShown().length }}) }</summary>
      @for (d of doneShown(); track d.id) {
        <p class="done-row"><strong>{{ d.delivered_at | fecha }}</strong> · {{ d.table_code ? 'Mesa ' + d.table_code : 'Mostrador' }} · {{ itemsLabel(d) }}
          · <span class="by">{{ whoLabel(d) }}</span></p>
      } @empty { <p class="muted">Todavía no se entregó nada hoy.</p> }
    </details>
  `,
  styles: [`
    .branch { display: block; margin-bottom: 10px; }
    .views { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; }
    .views button { min-height: 44px; padding: 0 14px; border-radius: var(--radius-pill); font-size: 1rem; }
    .views button.on { background: var(--primary); color: var(--primary-contrast); border-color: var(--primary); }
    .views select { min-height: 44px; font-size: 1rem; }
    .row { border: 1px solid var(--border); border-left: 6px solid var(--success); border-radius: var(--radius-sm); padding: 12px; margin-bottom: 10px; background: var(--surface); }
    .row.age-mid { border-left-color: var(--warning); }
    .row.age-late { border-left-color: var(--danger); }
    .head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
    .where { font-size: 1.35rem; }
    .age { font-weight: 700; font-size: 1.05rem; }
    .age-late .age { color: var(--danger); }
    .what { margin: 6px 0; font-size: 1.1rem; }
    .who { margin: 0 0 8px; font-size: 1rem; }
    .who.nobody { color: var(--danger); font-weight: 700; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .actions button { min-height: 52px; font-size: 1.05rem; padding: 0 16px; }
    .actions select { min-height: 52px; font-size: 1rem; }
    .empty { font-size: 1.15rem; padding: 24px 0; }
    .done { margin-top: 16px; font-size: 1rem; }
    .done summary { font-size: 1.1rem; font-weight: 700; min-height: 44px; cursor: pointer; }
    .done-row { margin: 6px 0; }
    .done .by { font-weight: 600; }
  `],
})
export class ToDeliver implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly cu = inject(CurrentUserService);
  private readonly live = inject(LiveEvents);
  private readonly route = inject(ActivatedRoute);
  private offParams?: { unsubscribe(): void };

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly list = signal<Ready[]>([]);
  readonly staff = signal<Staff[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly rowError = signal<Record<number, string>>({});
  readonly busy = signal(new Set<number>());
  readonly view = signal<View>('all');
  readonly waiterFilter = signal<number | null>(null);
  readonly now = signal(Date.now());
  readonly me = computed(() => this.cu.profile()?.id ?? null);

  readonly shown = computed(() => {
    const v = this.view();
    const w = this.waiterFilter();
    return this.list().filter((t) => {
      if (v === 'tables') return !!t.table_code;
      if (v === 'counter') return !t.table_code;
      if (v === 'mine') return !!t.table_code && t.waiter_user_id === this.me();
      if (v === 'waiter') return !!t.table_code && (w === 0 ? !t.waiter_user_id : t.waiter_user_id === w);
      return true;
    });
  });

  // «Entregados hoy»: quién llevó qué y a qué hora (filtra por la vista y el mozo elegido).
  readonly done = signal<Done[]>([]);
  private doneOpen = false;
  readonly doneShown = computed(() => {
    const v = this.view();
    const w = this.waiterFilter();
    return this.done().filter((d) => fecha(d.delivered_at).startsWith('hoy')).filter((d) => {
      if (v === 'tables') return !!d.table_code;
      if (v === 'counter') return !d.table_code;
      if (v === 'mine') return d.delivered_by_id === this.me();
      if (v === 'waiter') return w === 0 ? !d.delivered_by_id : d.delivered_by_id === w;
      return true;
    });
  });
  whoLabel(d: Done) {
    if (!d.delivered_by) return 'sin registro de quién';
    return d.delivered_via === 'kitchen' ? `marcó Cocina (${d.delivered_by})` : `llevó ${d.delivered_by}`;
  }
  onDoneToggle(ev: Event) { this.doneOpen = (ev.target as HTMLDetailsElement).open; if (this.doneOpen) this.loadDone(); }
  loadDone() {
    const b = this.branchId();
    if (!b) return;
    this.api.get<{ data: Done[] }>(`/api/kitchen/delivered?branchId=${b}`).subscribe({ next: (r) => this.done.set(r.data ?? []), error: () => {} });
  }
  private poll: ReturnType<typeof setInterval> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private readonly reloadSoon = debounced(() => this.load());
  private readonly offLive = this.live.on((e) => {
    if (['ticket_ready', 'ticket_ready_cleared', 'counter_ready', 'counter_ready_cleared', 'ticket_updated', 'order_cancelled', 'session_updated', 'session_closed'].includes(e.event)) this.reloadSoon();
    if (e.event === 'ticket_advanced' && e.data?.status === 'DELIVERED' && this.doneOpen) this.loadDone();
  });
  private readonly onVisible = () => { if (document.visibilityState === 'visible') this.load(); };

  ngOnInit() {
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => {
        this.branches.set(r.data);
        // El aviso de mostrador trae la sucursal del pedido; si no, la de siempre.
        this.offParams = this.route.queryParamMap.subscribe((m) => {
          const asked = Number(m.get('sucursal'));
          const id = r.data.some((x) => x.id === asked) ? asked : this.branchId() ?? defaultBranchId(r.data, this.cu);
          if (!id) this.loading.set(false);
          else if (id !== this.branchId()) this.pickBranch(id);
        });
      },
      error: () => { this.loading.set(false); this.error.set('No se pudieron cargar las sucursales.'); },
    });
    this.api.get<{ data: Staff[] }>('/api/tables/staff').subscribe({ next: (r) => this.staff.set(r.data), error: () => {} });
    this.poll = setInterval(() => this.load(), 30000); // respaldo si el canal en vivo se corta
    this.tick = setInterval(() => this.now.set(Date.now()), 30000);
    document.addEventListener('visibilitychange', this.onVisible);
  }
  ngOnDestroy() {
    if (this.poll) clearInterval(this.poll);
    if (this.tick) clearInterval(this.tick);
    this.offLive();
    this.offParams?.unsubscribe();
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  pickBranch(id: number) { this.branchId.set(id); rememberBranch(this.cu, id); this.load(); }
  setView(v: View) { this.view.set(v); this.waiterFilter.set(null); }
  pickWaiter(id: number | null) { this.waiterFilter.set(id); this.view.set(id == null ? 'all' : 'waiter'); }

  load() {
    const b = this.branchId();
    if (!b) return;
    this.api.get<{ data: Ready[] }>(`/api/kitchen/to-deliver?branchId=${b}`).subscribe({
      next: (r) => {
        if (b !== this.branchId()) return; // respuesta vieja: ya se cambió de sucursal
        this.list.set(r.data); this.loading.set(false); this.error.set(''); this.now.set(Date.now());
      },
      error: () => { if (b !== this.branchId()) return; this.loading.set(false); this.error.set('No se pudo cargar la lista.'); },
    });
  }

  minutes(t: Ready) { return Math.max(0, Math.floor((this.now() - parseServerDate(t.ready_at || t.created_at).getTime()) / 60000)); }
  ageLabel(t: Ready) { const m = this.minutes(t); return m < 1 ? 'recién' : `hace ${m} min`; }
  ageClass(t: Ready) { const m = this.minutes(t); return m >= 7 ? 'late' : m >= 3 ? 'mid' : 'ok'; }
  itemsLabel(t: { items: { name: string; variant: string | null; qty: number }[] }) {
    const parts = t.items.map((i) => `${i.qty}× ${i.name}${i.variant ? ' ' + i.variant : ''}`);
    return parts.length > 3 ? `${parts.slice(0, 3).join(', ')} +${parts.length - 3} más` : parts.join(', ');
  }

  canDeliver(t: Ready) {
    // Mesa: el mozo (orders:amend); el servidor deja a otro mozo pasados 3 min.
    // Mostrador: por defecto mozos, caja y cocina (el local lo puede limitar; decide el servidor).
    if (t.table_code) return this.cu.hasPermission('orders:amend');
    return ['kitchen:advance_ticket', 'orders:amend', 'payments:charge', 'kitchen:view', 'tables:view'].some((p) => this.cu.hasPermission(p));
  }
  canClaim() { return this.cu.hasPermission('tables:open_session'); }
  canAssign() { return this.cu.hasPermission('tables:assign_waiter'); }

  private setBusy(id: number, on: boolean) { this.busy.update((s) => { const n = new Set(s); on ? n.add(id) : n.delete(id); return n; }); }
  private setRowError(id: number, msg: string) { this.rowError.update((r) => ({ ...r, [id]: msg })); }

  deliver(t: Ready) {
    this.setBusy(t.id, true);
    this.setRowError(t.id, '');
    const req = t.table_code
      ? this.api.post(`/api/kitchen/tickets/${t.id}/deliver`, {})
      : this.api.post(`/api/kitchen/tickets/${t.id}/deliver-counter`, {});
    req.subscribe({
      next: () => { this.setBusy(t.id, false); this.list.update((l) => l.filter((x) => x.id !== t.id)); },
      error: (e) => { this.setBusy(t.id, false); this.setRowError(t.id, e?.error?.error ?? 'No se pudo marcar como entregado. Probá de nuevo.'); this.load(); },
    });
  }
  claim(t: Ready) {
    if (!t.session_id) return;
    this.setBusy(t.id, true);
    this.setRowError(t.id, '');
    this.api.post(`/api/tables/sessions/${t.session_id}/claim`, {}).subscribe({
      next: () => { this.setBusy(t.id, false); this.load(); },
      error: (e) => { this.setBusy(t.id, false); this.setRowError(t.id, e?.error?.error ?? 'No se pudo. Probá de nuevo.'); },
    });
  }
  assign(t: Ready, waiterUserId: number | null) {
    if (!t.session_id || waiterUserId == null || waiterUserId === t.waiter_user_id) return;
    this.setRowError(t.id, '');
    this.api.put(`/api/tables/sessions/${t.session_id}/waiter`, { waiterUserId }).subscribe({
      next: () => this.load(),
      error: (e) => { this.setRowError(t.id, e?.error?.error ?? 'No se pudo cambiar el mozo.'); this.load(); },
    });
  }
}
