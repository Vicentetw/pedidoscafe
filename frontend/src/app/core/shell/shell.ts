import { parseServerDate } from '../labels';
import { Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet, ActivatedRoute, Router, NavigationStart, NavigationEnd } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter, map } from 'rxjs';
import { AuthService } from '../auth';
import { CurrentUserService } from '../current-user';
import { homeUrlFor } from '../home-route';
import { Api } from '../api';
import { LiveEvents } from '../live-events';
import { OrderAlerts } from '../order-alerts';
import { PaymentAlerts, PaymentNotice } from '../payment-alerts';
import { CounterReady } from '../counter-ready';
import { MenuCounts, shortCount } from '../menu-counts';
import { NoticesPanel } from './notices-panel';
import { UnknownGuests } from '../unknown-guests';
import { branchPicked, savedBranchId } from '../branch-default';

interface NavItem {
  label: string;
  link: string;
  permission?: string;
  superadminOnly?: boolean;
  /** Título de grupo en el menú (se muestra al cambiar de grupo). */
  section?: string;
  /** Visible si tiene CUALQUIERA de estos permisos. */
  anyPermission?: string[];
}

interface ReadyTicket { ticketId: number; sessionId: number; tableCode: string; station: string | null; branchId: number | null; }
/** Tira de aviso arriba: no tapa la pantalla ni obliga a tocar nada. */
interface Strip {
  key: string; icon: string; title: string; detail?: string; warn?: boolean;
  actions: { label: string; run: () => void }[];
  close: () => void; closeLabel: string;
}

// Shell de staff/admin: sidebar fija en desktop, barra superior + panel
// deslizable en mobile (el staff en el mostrador o cocina también usa el
// celular/tablet, no sólo el comensal). Mismo patrón en las dos superficies.
@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, NoticesPanel],
  template: `
    <div class="layout" [class.collapsed]="collapsed()">
      <header class="topbar">
        <button class="icon-btn menu-btn" (click)="drawerOpen.set(true)" [attr.aria-label]="'Abrir menú' + pendingLabel()">☰@if (counts.total(); as t) { <span class="count" [class.late]="counts.late()">{{ short(t) }}</span> }</button>
        <span class="brand">Restia Pedidos</span>
        @if (hasBell()) { <button class="icon-btn bell" (click)="bellOpen.set(true)" [attr.aria-label]="'Ver avisos' + pendingLabel()">🔔@if (counts.late()) { <span class="dot"></span> }</button> }
      </header>

      @if (drawerOpen()) {
        <div class="scrim" (click)="drawerOpen.set(false)"></div>
      }

      <aside class="side" [class.open]="drawerOpen()">
        <div class="side-head">
          <span class="brand">Restia Pedidos</span>
          <button class="icon-btn close-btn" (click)="drawerOpen.set(false)" aria-label="Cerrar menú">✕</button>
          <button class="icon-btn collapse-btn" (click)="collapsed.set(!collapsed())" [attr.aria-label]="collapsed() ? 'Abrir menú' + pendingLabel() : 'Contraer menú'">☰@if (collapsed() && counts.total()) { <span class="count" [class.late]="counts.late()">{{ short(counts.total()) }}</span> }</button>
        </div>
        @if (profile()?.isSuperadmin) {
          <a class="tenant-chip" routerLink="/admin/empresas" (click)="drawerOpen.set(false)">
            @if (selectedTenant(); as t) {
              <span class="muted small">Operando como</span>
              <strong>{{ t.name }}</strong>
            } @else {
              <span class="warn">⚠ Elegí una empresa</span>
            }
          </a>
        } @else if (profile()?.tenantName; as tn) {
          <div class="tenant-chip static">
            <span class="muted small">Empresa</span>
            <strong>{{ tn }}</strong>
          </div>
        }
        @if (hasBell()) {
          <button class="bell-row" (click)="drawerOpen.set(false); bellOpen.set(true)" [attr.aria-label]="'Ver avisos' + pendingLabel()">🔔<span class="nav-label">Avisos</span>@if (counts.total(); as t) { <span class="count" [class.late]="counts.late()">{{ short(t) }}</span> }</button>
        }
        <nav>
          @for (item of visibleNav(); track item.link; let i = $index) {
            @if (item.section && item.section !== visibleNav()[i - 1]?.section) {
              <div class="nav-section">{{ item.section }}</div>
            }
            <a [routerLink]="item.link" routerLinkActive="active" (click)="drawerOpen.set(false)"><span class="nav-label">{{ item.label }}</span>@if (counts.of(item.link); as c) { <span class="count" [class.late]="c.late" [title]="c.text" role="img" [attr.aria-label]="c.text">{{ short(c.count) }}</span> }</a>
          }
        </nav>
        @if (watching() && alerts.permission() === 'default') {
          <button class="alerts-btn" (click)="alerts.enable()">🔔 Activar avisos de pedidos</button>
        }
        <div class="user">
          <span class="muted email">{{ profile()?.email }}</span>
          <button (click)="signOut()">Salir</button>
        </div>
      </aside>

      <main>
        @if (!profile() && (currentUser.connectionFailed() || retrying())) {
          <!-- Servidor sin responder (2026-12-18: Render no despertaba): antes la
               pantalla quedaba vacía («Hola, .» y sin menú). -->
          <div class="card no-conn" role="alert">
            <h2>📡 No hay conexión con el servidor</h2>
            <p>Puede estar despertando (a veces tarda hasta un minuto) o tener una falla. Tus datos no se perdieron.</p>
            <button class="btn-primary" [disabled]="retrying()" (click)="retryConnection()">{{ retrying() ? 'Conectando…' : '🔄 Reintentar' }}</button>
          </div>
        } @else if (needsTenant()) {
          <!-- Superadmin sin empresa elegida: en vez del error crudo del
               backend ("indicá la empresa con ?tenantId="), explicamos qué hacer. -->
          <div class="card pick-tenant">
            <h2>Elegí una empresa</h2>
            <p>Como administrador de la plataforma manejás varias empresas. Para ver o cambiar sus datos (clientes, menú, mesas, caja…), primero elegí con cuál querés trabajar.</p>
            <a class="btn-primary" routerLink="/admin/empresas">Elegir empresa</a>
          </div>
        } @else {
          <router-outlet />
        }
      </main>
    </div>

    @if (bellOpen()) { <app-notices-panel (closed)="bellOpen.set(false)" /> }

    @if (strips().length && !bellOpen()) {
      <!-- Avisos en tiras (5.39 y 5.61): lo pendiente también está en la 🔔. -->
      <div class="pay-toasts" role="status" aria-live="polite">
        @for (t of strips().slice(0, stripLimit()); track t.key) {
          <div class="pay-toast" [class.warn-toast]="t.warn">
            <div class="pay-text"><strong>{{ t.icon }} {{ t.title }}</strong>@if (t.detail) { <span>{{ t.detail }}</span> }
              <div class="strip-actions">@for (a of t.actions; track a.label) { <button (click)="a.run()">{{ a.label }}</button> }</div>
            </div>
            <button class="icon-btn" (click)="t.close()" [attr.aria-label]="t.closeLabel + ': ' + t.title">✕</button>
          </div>
        }
        @if (hiddenStrips(); as n) {
          <button class="pay-clear" (click)="bellOpen.set(true)">Hay {{ n }} {{ n === 1 ? 'aviso' : 'avisos' }} más · Ver lo pendiente 🔔</button>
        }
        @if (payAlerts.shown().length > 1) { <button class="pay-clear" (click)="payAlerts.clear()">Cerrar los avisos de pago</button> }
      </div>
    }

    @if (question(); as c) {
      <!-- Sólo lo que hay que CONTESTAR tapa la pantalla: alguien espera para entrar o para que salga su pedido. -->
      <div class="modal-scrim" (click)="dismissCall(c.sessionId)">
        <div class="modal-card" role="alertdialog" (click)="$event.stopPropagation()">
          @if (c.firstOrder) {
            <!-- Primer pedido por QR (5.31 #3): no va a cocina hasta que el mozo confirma. -->
            <p class="modal-icon">🙋</p>
            @if (c.held?.kind === 'person') {
              <h3>Mesa {{ c.tableCode }}: se sumó alguien nuevo y pidió</h3>
              <p>¿Es <strong>de la mesa</strong>? Hasta que confirmes, no va a la cocina. Si no es, tocá <strong>Ver la mesa</strong> y, en Salón, <strong>No es de la mesa</strong> al lado de su nombre.</p>
            } @else {
              <h3>Mesa {{ c.tableCode }}: primer pedido por QR</h3>
              <p>¿Hay clientes <strong>sentados en la mesa</strong>? Hasta que confirmes, el pedido no va a la cocina. Si no hay nadie, alguien pidió desde afuera.</p>
            }
            @if (c.held?.people?.length) {
              <ul class="held-list">
                @for (h of c.held!.people; track $index) {
                  <li><strong>{{ h.name }}:</strong> @for (it of h.items; track $index) { {{ it.qty }}× {{ it.name }}@if (!$last) {, } }</li>
                }
              </ul>
            }
            <div class="modal-actions">
              @if (currentUser.hasPermission('tables:open_session')) {
                <button class="primary" (click)="decideOpening(c.sessionId, c.tableCode, 'accept')">{{ c.held?.kind === 'person' ? '✅ Son de la mesa' : '✅ Sí, están' }}</button>
                @if (c.held?.kind !== 'person') {
                  <button (click)="decideOpening(c.sessionId, c.tableCode, 'reject')">❌ No hay nadie</button>
                }
              }
              <button (click)="goToNewGuestTable(c.sessionId, c.branchId)">👉 Ver la mesa</button>
            </div>
          } @else if (c.full) {
            <!-- Mesa llena (5.31 #1): con un toque entra el que espera. -->
            <p class="modal-icon">🙋</p>
            <h3>Mesa {{ c.tableCode }} completa: alguien quiere sumarse</h3>
            <p>Escaneó el QR pero la mesa ya tiene {{ c.max ?? 'todos los' }} lugares ocupados. Si es del grupo, sumale un lugar y entra solo.</p>
            <div class="modal-actions">
              @if (currentUser.hasPermission('tables:open_session')) { <button class="primary" (click)="addSeatFromCall(c.sessionId)">+ Sumar 1 lugar</button> }
              <button (click)="attendCall(c.sessionId)">Ya voy</button>
            </div>
          } @else if (c.newGuest) {
            <!-- Mesa colgada y alguien nuevo escaneó el QR (2026-12-17): el mozo
                 tiene que ver quién está sentado y elegir; «Ya voy» no alcanza. -->
            <p class="modal-icon">🙋</p>
            <h3>Mesa {{ c.tableCode }}: alguien quiere entrar</h3>
            <p>La cuenta anterior de esta mesa sigue abierta. Andá a la mesa y fijate si son <strong>los mismos clientes</strong> o <strong>gente nueva</strong>.</p>
            <div class="modal-actions">
              <button class="primary" (click)="goToNewGuestTable(c.sessionId, c.branchId)">👉 Ver la mesa</button>
              <button (click)="dismissCall(c.sessionId)">Después</button>
            </div>
          }
        </div>
      </div>
    }
  `,
  styles: [
    `
      .layout { display: grid; grid-template-columns: 240px 1fr; grid-template-rows: 1fr; min-height: 100dvh; }
      .layout.collapsed { grid-template-columns: 68px 1fr; }

      .topbar { display: none; }
      .scrim { display: none; }

      .side {
        background: var(--surface);
        border-right: 1px solid var(--border);
        padding: var(--space-3);
        display: flex;
        flex-direction: column;
        gap: 4px;
        overflow-y: auto;
      }
      .side-head { display: flex; align-items: center; gap: 8px; padding: 4px 6px 12px; }
      .brand { font-family: var(--font-display); font-weight: 700; font-size: 1.05rem; color: var(--primary); white-space: nowrap; overflow: hidden; }
      .close-btn { display: none; }
      .collapse-btn { margin-left: auto; }
      .icon-btn { border: none; background: transparent; font-size: 18px; padding: 8px; line-height: 1; border-radius: var(--radius-sm); }
      .icon-btn:hover { background: var(--surface-2); }

      .tenant-chip {
        display: flex; flex-direction: column; gap: 1px;
        padding: 8px 12px; margin-bottom: 8px;
        background: var(--surface-2); border-radius: var(--radius-sm);
        text-decoration: none; color: var(--text); font-size: 0.85rem;
      }
      .tenant-chip:hover { background: var(--primary-soft); }
      .tenant-chip.static:hover { background: var(--surface-2); }
      .tenant-chip strong { color: var(--primary-hover); }
      .tenant-chip .warn { color: var(--warning); font-weight: 600; }
      .pick-tenant { max-width: 520px; margin: 24px auto; }
      .no-conn { max-width: 520px; margin: 24px auto; font-size: 1.1rem; }
      .no-conn h2 { margin-top: 0; }
      .no-conn .btn-primary { margin-top: 8px; padding: .7rem 1.3rem; font-size: 1.1rem; border-radius: var(--radius-sm); background: var(--primary); color: var(--primary-contrast); border: 0; font-weight: 600; cursor: pointer; }
      .pick-tenant h2 { margin-top: 0; }
      .pick-tenant .btn-primary { display: inline-block; margin-top: 8px; padding: .55rem 1.1rem; border-radius: var(--radius-sm); background: var(--primary); color: var(--primary-contrast); text-decoration: none; font-weight: 600; }

      nav { display: flex; flex-direction: column; gap: 2px; flex: 1; }
      nav a {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 12px;
        border-radius: var(--radius-sm);
        color: var(--text);
        text-decoration: none;
        font-size: 0.92rem;
        transition: background-color 0.15s ease;
      }
      .nav-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      /* Lo pendiente (5.61): neutro; rojo sólo si algo está demorado. */
      .count { flex: none; min-width: 26px; padding: 3px 7px; border-radius: 999px; background: var(--text); color: var(--surface); font-size: 0.95rem; font-weight: 700; line-height: 1.2; text-align: center; box-sizing: border-box; }
      .count.late { background: var(--danger); }
      .icon-btn .count { display: inline-block; margin-left: 6px; vertical-align: middle; }
      nav a:hover { background: var(--surface-2); }
      nav a.active { background: var(--primary-soft); color: var(--primary-hover); font-weight: 600; }

      .user { display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--border); padding-top: 10px; margin-top: 6px; }
      .email { font-size: 0.78rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

      main { padding: var(--space-5); min-width: 0; max-width: 1200px; width: 100%; margin: 0 auto; }

      .layout.collapsed .side-head .brand,
      .layout.collapsed nav a,
      .layout.collapsed .bell-row .nav-label, .layout.collapsed .bell-row .count,
      .layout.collapsed .user,
      .layout.collapsed .tenant-chip,
      .layout.collapsed .nav-section,
      .layout.collapsed .alerts-btn { display: none; }
      .layout.collapsed .side-head { justify-content: center; }
      .layout.collapsed .collapse-btn { margin-left: 0; }

      @media (max-width: 880px) {
        .layout, .layout.collapsed { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }

        .topbar {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 10px var(--space-4);
          background: var(--surface);
          border-bottom: 1px solid var(--border);
          position: sticky;
          top: 0;
          z-index: 20;
          padding-top: calc(10px + env(safe-area-inset-top));
        }

        .scrim {
          display: block;
          position: fixed;
          inset: 0;
          background: rgba(20, 16, 12, 0.4);
          z-index: 29;
        }

        .side {
          position: fixed;
          inset: 0 25% 0 0;
          max-width: 320px;
          z-index: 30;
          transform: translateX(-100%);
          transition: transform 0.2s ease;
          box-shadow: var(--shadow-2);
          padding-top: calc(var(--space-3) + env(safe-area-inset-top));
          padding-bottom: calc(var(--space-3) + env(safe-area-inset-bottom));
        }
        .side.open { transform: translateX(0); }
        .side .close-btn { display: inline-flex; margin-left: auto; }
        .side .collapse-btn { display: none; }
        /* El colapso a sólo-íconos es un modo de escritorio; en mobile el
           panel siempre muestra las etiquetas completas. */
        .layout.collapsed .side-head .brand { display: block; }
        .layout.collapsed nav a { display: flex; }
        .layout.collapsed .bell-row .nav-label, .layout.collapsed .bell-row .count { display: block; }
        .layout.collapsed .user { display: flex; }
        .layout.collapsed .tenant-chip { display: flex; }
        .layout.collapsed .nav-section, .layout.collapsed .alerts-btn { display: block; }

        main { padding: var(--space-4); padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom)); }
      }

      .modal-scrim {
        position: fixed; inset: 0; background: rgba(20, 16, 12, 0.5);
        display: grid; place-items: center; z-index: 50; padding: var(--space-4);
      }
      .pay-toasts { position: fixed; top: calc(12px + env(safe-area-inset-top)); right: 12px; z-index: 40; display: flex; flex-direction: column; gap: 8px; width: min(380px, calc(100vw - 24px)); }
      .pay-toast { display: flex; align-items: center; gap: 8px; background: var(--surface); border: 1px solid var(--border); border-left: 6px solid var(--success); border-radius: var(--radius); box-shadow: var(--shadow-2); padding: 12px; }
      .pay-toast.warn-toast { border-left-color: var(--danger); }
      .pay-text { flex: 1; display: flex; flex-direction: column; font-size: 1.05rem; }
      .pay-clear { align-self: flex-end; min-height: 44px; }
      .strip-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
      .strip-actions button { min-height: 44px; }
      .bell { position: relative; margin-left: auto; font-size: 22px; }
      .dot { position: absolute; top: 4px; right: 4px; width: 12px; height: 12px; border-radius: 50%; background: var(--danger); }
      .bell-row { display: flex; align-items: center; gap: 8px; padding: 10px 12px; margin-bottom: 6px; min-height: 44px; text-align: left; font-weight: 600; }
      /* En celular, debajo de la barra con ☰. Va después de la regla general: si no, no pisa. */
      @media (max-width: 880px) { .pay-toasts { top: calc(72px + env(safe-area-inset-top)); } }
      .held-list { text-align: left; margin: 6px 0 10px; padding-left: 20px; font-size: 1.05rem; }
      .modal-card {
        background: var(--surface); border-radius: var(--radius); padding: var(--space-5);
        max-width: 340px; width: 100%; text-align: center; box-shadow: var(--shadow-2);
      }
      .modal-icon { font-size: 2.2rem; margin: 0 0 4px; }
      .modal-card h3 { margin: 0 0 6px; }
      .modal-actions { display: flex; gap: 8px; margin-top: var(--space-4); }
      .modal-actions button { flex: 1; }
    `,
  ],
})
export class Shell implements OnDestroy {
  private readonly auth = inject(AuthService);
  readonly currentUser = inject(CurrentUserService);
  readonly retrying = signal(false);
  async retryConnection() {
    this.retrying.set(true);
    try {
      await this.currentUser.reload();
      // Volvió: a su pantalla de trabajo (el mozo a Salón, cocina a Cocina…).
      if (this.currentUser.profile() && this.router.url.startsWith('/admin/inicio')) this.router.navigateByUrl(homeUrlFor(this.currentUser));
    } finally { this.retrying.set(false); }
  }
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly api = inject(Api);

  readonly collapsed = signal(false);
  readonly drawerOpen = signal(false);
  readonly profile = this.currentUser.profile;
  readonly selectedTenant = this.currentUser.selectedTenant;

  // Pantallas que el superadmin puede usar sin elegir empresa.
  private static readonly NO_TENANT_ROUTES = ['/admin/inicio', '/admin/empresas'];
  private readonly url = toSignal(
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map((e) => (e as NavigationEnd).urlAfterRedirects)),
    { initialValue: this.router.url }
  );
  readonly needsTenant = computed(() => {
    if (!this.profile()?.isSuperadmin || this.selectedTenant()) return false;
    const path = (this.url() || '').split('?')[0];
    return !Shell.NO_TENANT_ROUTES.some((r) => path === r || path.startsWith(r + '/'));
  });

  // Avisos de pedidos nuevos: ver core/order-alerts.ts.
  readonly alerts = inject(OrderAlerts);
  private readonly live = inject(LiveEvents);
  readonly payAlerts = inject(PaymentAlerts);
  readonly counterReady = inject(CounterReady);
  // Números de lo pendiente en cada renglón y en el ☰ (5.61, paso 2).
  readonly counts = inject(MenuCounts);
  readonly short = shortCount;
  readonly pendingLabel = computed(() => { const t = this.counts.total(); return t ? `, ${t} ${t === 1 ? 'pendiente' : 'pendientes'}${this.counts.late() ? ', hay demoras' : ''}` : ''; });
  // En «Para entregar» ya están a la vista: ahí la tira sobra
  // (salvo que haya varias sucursales: puede ser de otra).
  readonly showCounterReady = computed(() => this.counterReady.count() > 0
    && (this.counterReady.manyBranches() || !this.at('/staff/entregar')));
  openCounterReady() {
    const sucursal = this.counterReady.branchId();
    if (this.counterReady.count() === 1) this.counterReady.dismiss(); // con varios baja solo, al entregarlos
    this.router.navigate(['/staff/entregar'], { queryParams: { sucursal, aviso: Date.now() } }); // `aviso`: que «Ver» ande aunque ya esté ahí
  }
  private at(path: string) { return (this.url() || '').split('?')[0] === path; }

  // ---- 🔔 y tiras (5.61, paso 3)
  readonly bellOpen = signal(false);
  readonly hasBell = computed(() => !this.needsTenant() && !!this.profile() && ['tables:view', 'kitchen:view', 'orders:view', 'payments:view'].some((p) => this.currentUser.hasPermission(p)));
  /** En Cocina, una sola tira: las tarjetas mandan. En el celular, dos: tres tapan media pantalla. */
  readonly stripLimit = computed(() => (this.at('/staff/cocina') ? 1 : window.innerWidth < 800 ? 2 : 3));
  private canConfirm() { return this.currentUser.hasPermission('tables:open_session'); }
  private isQuestion(c: { firstOrder?: boolean; newGuest?: boolean; full?: boolean }) { return !!(c.firstOrder || c.newGuest || c.full); }
  /** En Cocina lo que hay que contestar llega como tira; «Responder» lo abre. */
  private readonly answering = signal<number | null>(null);
  readonly question = computed(() => {
    const q = this.calls().filter((c) => this.isQuestion(c));
    return this.at('/staff/cocina') ? q.find((c) => c.sessionId === this.answering()) : q[0];
  });
  /** Las tiras, lo más urgente primero. */
  readonly strips = computed<Strip[]>(() => {
    const out: Strip[] = [];
    if (this.at('/staff/cocina')) {
      for (const c of this.calls()) {
        if (!this.isQuestion(c) || c.sessionId === this.answering()) continue;
        out.push({
          key: `q${c.sessionId}`, icon: '🙋', title: `Mesa ${c.tableCode}: ${c.firstOrder ? 'pidieron por QR, falta confirmar' : c.full ? 'está completa y alguien quiere sumarse' : 'alguien quiere entrar'}`,
          actions: [{ label: 'Responder', run: () => this.answering.set(c.sessionId) }], close: () => this.dismissCall(c.sessionId), closeLabel: 'Cerrar',
        });
      }
    }
    for (const u of this.unknown.all()) {
      out.push({
        key: `u${u.sessionId}${u.name}`, icon: '🚨', warn: true, title: `Mesa ${u.tableCode}: no conocen a ${u.name}`,
        detail: `${u.by ? `Avisó ${u.by}. ` : ''}Si no es del grupo, sacalo con «quitar de la mesa».`,
        actions: [{ label: 'Ver mesa', run: () => { this.unknown.dismiss(u); this.goToNewGuestTable(u.sessionId, u.branchId); } }], close: () => this.unknown.dismiss(u), closeLabel: 'Cerrar',
      });
    }
    for (const c of this.calls()) {
      if (this.isQuestion(c)) continue;
      out.push({
        key: `c${c.sessionId}`, icon: '🙋', title: `Mesa ${c.tableCode} te llama`, detail: c.by ? `Llamó ${c.by}.` : '',
        actions: [{ label: 'Ya voy', run: () => this.attendCall(c.sessionId) }], close: () => this.dismissCall(c.sessionId), closeLabel: 'Cerrar',
      });
    }
    // En «Para entregar» ya se ven los de esa sucursal; los de otra, no.
    branchPicked();
    const here = this.at('/staff/entregar') ? savedBranchId(this.currentUser) ?? this.profile()?.defaultBranchId ?? null : null;
    const all = this.readies();
    const err = this.readyError();
    const failed = err && all.find((r) => r.ticketId === err.ticketId);
    const ready = all.filter((r) => r !== failed && !(here && (r.branchId ?? here) === here));
    if (failed) out.push(this.readyStrip(failed, err!.message));
    if (ready.length === 1) out.push(this.readyStrip(ready[0]));
    else if (ready.length > 1) {
      const codes = [...new Set(ready.map((r) => r.tableCode))];
      out.push({
        key: 'readies', icon: '🍽️', title: `${ready.length} listos para llevar`, detail: `${codes.length === 1 ? 'Mesa' : 'Mesas'} ${codes.slice(0, 6).join(', ')}${codes.length > 6 ? ` y ${codes.length - 6} más` : ''}.`,
        actions: [{ label: 'Ver lista', run: () => this.goToDeliver(ready[0].branchId) }], close: () => { for (const r of ready) this.postponeReady(r); }, closeLabel: 'Después',
      });
    }
    for (const b of this.bills()) {
      const actions = this.canCharge() ? [{ label: 'Voy a cobrar', run: () => this.attendBill(b, true) }] : this.canAttendBill() ? [{ label: 'Ya voy', run: () => this.attendBill(b, false) }] : [];
      out.push({ key: `b${b.sessionId}`, icon: '🧾', title: `Mesa ${b.tableCode} pide la cuenta`, detail: b.by ? `La pidió ${b.by}.` : '', actions, close: () => this.postponeBill(b), closeLabel: 'Después' });
    }
    if (this.showCounterReady()) {
      out.push({ key: 'counter', icon: '🍽️', title: this.counterReady.title(), detail: this.counterReady.detail(), actions: [{ label: 'Ver', run: () => this.openCounterReady() }], close: () => this.counterReady.dismiss(), closeLabel: 'Cerrar' });
    }
    for (const p of this.payAlerts.shown()) {
      out.push({ key: `p${p.paymentId}`, icon: p.warn ? '⚠' : '💳', title: p.title, detail: p.detail, warn: p.warn, actions: [{ label: 'Ver', run: () => this.openPayment(p) }], close: () => this.payAlerts.dismiss(p.paymentId), closeLabel: 'Cerrar' });
    }
    // Los pedidos nuevos ya se ven en Cocina y en Pedidos.
    const n = this.alerts.pending();
    if (n && !this.at('/staff/cocina') && !this.at('/admin/pedidos')) {
      out.push({ key: 'new', icon: '🔔', title: n === 1 ? 'Hay un pedido nuevo' : `${n} pedidos nuevos`, actions: [{ label: 'Ver pedidos', run: () => this.goToOrders() }], close: () => this.dismissNewOrders(), closeLabel: 'Cerrar' });
    }
    return out;
  });
  private readyStrip(r: ReadyTicket, error = ''): Strip {
    const actions = [{ label: 'Ver lista', run: () => this.openDeliverList(r) }];
    if (this.currentUser.hasPermission('orders:amend')) actions.unshift({ label: '👍 Ya lo llevo', run: () => this.carryReady(r.ticketId) });
    return { key: `r${r.ticketId}`, icon: '🍽️', title: `Mesa ${r.tableCode}: listo para llevar`, warn: !!error,
      detail: error || (r.station ? `Lo preparó ${r.station}.` : ''), actions, close: () => this.postponeReady(r), closeLabel: 'Después' };
  }
  readonly hiddenStrips = computed(() => Math.max(0, this.strips().length - this.stripLimit()) + this.payAlerts.more());
  readonly watching = signal(false);
  // "🙋 Llamar al mozo": llamados que llegaron en vivo, para quien atiende el
  // salón (tables:view). "Ya voy" lo apaga para todos (también en el celular
  // del comensal); "Después" sólo cierra este cartel: la mesa sigue marcada
  // en Mesas hasta que alguien toque "Ya voy".
  readonly calls = signal<{ sessionId: number; tableCode: string; by: string | null; newGuest?: boolean; firstOrder?: boolean; held?: { kind: string; people: { participant: string | null; name: string; items: { qty: number; name: string }[] }[] } | null; full?: boolean; max?: number | null; branchId?: number | null }[]>([]);
  // «No lo conozco» (2026-12-11).
  private readonly unknown = inject(UnknownGuests);
  // «🧾 Pedir la cuenta» (2026-12-10). "Después" la vuelve a mostrar en 90 s.
  readonly bills = signal<{ sessionId: number; tableCode: string; by: string | null }[]>([]);
  private readonly later = new Map<string, ReturnType<typeof setTimeout>>();
  // "Listo para llevar" (R16): tickets de mesa que la cocina marcó listos.
  // Le llega a quien atiende el salón; si la mesa tiene mozo asignado, sólo
  // a ese mozo. Se saca solo cuando el ticket se entrega o la mesa se cierra.
  readonly readies = signal<ReadyTicket[]>([]);

  private readonly surface = (this.route.snapshot.data['surface'] as 'staff' | 'admin') ?? 'admin';

  private readonly staffNav: NavItem[] = [
    { label: 'Mesas', link: '/staff/mesas', permission: 'tables:view' },
    { label: '🍽️ Para entregar', link: '/staff/entregar', anyPermission: ['tables:view', 'kitchen:view', 'orders:view'] },
    { label: 'Mostrador', link: '/staff/mostrador', permission: 'orders:create' },
    { label: 'Cocina', link: '/staff/cocina', permission: 'kitchen:view' },
    // Sólo aparece si la empresa habilitó "el mozo puede cobrar"
    // (Configuración) — sin eso, el mozo no tiene payments:view.
    { label: 'Caja', link: '/staff/caja', permission: 'payments:view' },
    { label: 'Administración', link: '/admin/inicio', section: 'Más', anyPermission: ['catalog:view', 'settings:view', 'staff:view', 'reports:view_sales'] },
  ];
  private readonly adminNav: NavItem[] = [
    { label: 'Inicio', link: '/admin/inicio' },
    // Pantallas de trabajo del día (las mismas que usan mozo y cocina).
    { label: '📋 Pedidos', link: '/admin/pedidos', permission: 'orders:view', section: 'Trabajo' },
    { label: 'Salón (mozo)', link: '/staff/mesas', permission: 'tables:view', section: 'Trabajo' },
    { label: '🍽️ Para entregar', link: '/staff/entregar', anyPermission: ['tables:view', 'kitchen:view', 'orders:view'], section: 'Trabajo' },
    { label: 'Cocina', link: '/staff/cocina', permission: 'kitchen:view', section: 'Trabajo' },
    { label: 'Mostrador', link: '/staff/mostrador', permission: 'orders:create', section: 'Trabajo' },
    { label: 'Menú', link: '/admin/menu', permission: 'catalog:view', section: 'Administración' },
    { label: 'Stock', link: '/admin/stock', permission: 'inventory:view' },
    { label: 'Mesas', link: '/admin/mesas', permission: 'tables:view' },
    { label: 'Caja', link: '/admin/caja', permission: 'payments:view' },
    { label: 'Cajas físicas', link: '/admin/cajas', permission: 'cash:view' },
    { label: 'Comprobantes', link: '/admin/fiscal', permission: 'settings:view' },
    { label: 'Clientes', link: '/admin/clientes', permission: 'crm:view' },
    { label: 'Promociones', link: '/admin/promociones', permission: 'promotions:view' },
    { label: 'Analítica', link: '/admin/analitica', permission: 'reports:view_sales' },
    { label: 'Dispositivos', link: '/admin/dispositivos', permission: 'devices:view' },
    { label: 'Sucursales', link: '/admin/sucursales', permission: 'branches:view' },
    { label: 'Usuarios y roles', link: '/admin/usuarios', permission: 'staff:view' },
    { label: 'Configuración', link: '/admin/configuracion', permission: 'settings:view' },
    { label: 'Empresas', link: '/admin/empresas', superadminOnly: true },
  ];

  readonly visibleNav = computed(() => {
    const items = this.surface === 'staff' ? this.staffNav : this.adminNav;
    const p = this.profile();
    return items.filter((i) => {
      if (i.superadminOnly) return p?.isSuperadmin === true;
      if (i.anyPermission) return p?.isSuperadmin === true || i.anyPermission.some((x) => this.currentUser.hasPermission(x));
      if (i.permission) return this.currentUser.hasPermission(i.permission);
      return true;
    });
  });

  constructor() {
    // Cerrar el panel mobile si el usuario navega por otro medio (atrás del navegador, etc.)
    this.router.events.subscribe((e) => { if (e instanceof NavigationStart) {
      this.drawerOpen.set(false); this.bellOpen.set(false);
      // Los vio ahí: que no salgan como nuevos al irse.
      if (this.at('/staff/cocina') || this.at('/admin/pedidos')) this.dismissNewOrders();
    } });
    // Lo resolvió otro: la próxima vez que esa mesa pregunte vuelve a ser una tira.
    effect(() => { const id = this.answering(); if (id != null && !this.calls().some((c) => c.sessionId === id && this.isQuestion(c))) this.answering.set(null); });
    // Título de la pestaña: nombre de la empresa cuando hay una (la propia
    // del usuario, o la que eligió el superadmin), Restia Pedidos si no.
    effect(() => {
      const name = this.profile()?.tenantName || this.selectedTenant()?.name;
      const n = this.alerts.pending();
      document.title = (n ? `(${n}) 🔔 ` : '') + (name ? `${name} · Restia Pedidos` : 'Restia Pedidos');
    });
    // Vigila pedidos nuevos de la sucursal del usuario o, si no tiene una
    // (superadmin con empresa elegida, dueño de todas las sucursales), de
    // toda la empresa. Se reinicia al cambiar de empresa.
    effect(() => {
      const p = this.profile();
      const tenant = p?.isSuperadmin ? this.selectedTenant()?.id : p?.tenantId;
      const ok = !!p && !!tenant && this.currentUser.hasPermission('orders:view');
      this.watching.set(ok);
      if (!ok) { this.alerts.stop(); this.live.stop(); return; }
      const branchId = p!.defaultBranchId ?? null;
      this.live.start(tenant!, !!p!.isSuperadmin, branchId);
      this.alerts.start(`${tenant}:${branchId ?? 'all'}`, branchId);
    });
    this.live.on((e) => {
      if (e.event === 'waiter_called' && this.currentUser.hasPermission('tables:view')) {
        const d = e.data ?? {};
        if ((d.newGuest || d.full) && !this.canConfirm()) return; // no puede resolverlo: lo ve en la 🔔
        const code = d.tableCode ?? '?';
        this.calls.update((l) => [...l.filter((x) => x.sessionId !== d.sessionId), { sessionId: d.sessionId, tableCode: code, by: d.by ?? null, newGuest: !!d.newGuest, full: !!d.full, max: d.max ?? null, branchId: d.branchId ?? null }]);
        this.alerts.ring(d.full ? `Mesa ${code} completa: alguien quiere sumarse` : d.newGuest ? `Mesa ${code}: alguien quiere entrar` : `Mesa ${code} te llama`);
      } else if (e.event === 'qr_first_order' && this.currentUser.hasPermission('tables:view') && this.canConfirm()) {
        // 5.31 #3: primer pedido de una mesa abierta por QR, espera al mozo.
        const d = e.data ?? {};
        const code = d.tableCode ?? '?';
        this.calls.update((l) => [...l.filter((x) => x.sessionId !== d.sessionId), { sessionId: d.sessionId, tableCode: code, by: null, firstOrder: true, held: null, branchId: d.branchId ?? null }]);
        this.alerts.ring(`Mesa ${code}: pidieron por QR, ¿están en la mesa?`);
        // Qué pidió cada uno, para decidir de un vistazo.
        this.api.get<{ kind: string; people: any[] }>(`/api/tables/sessions/${d.sessionId}/held`).subscribe({
          next: (h) => this.calls.update((l) => l.map((x) => (x.sessionId === d.sessionId && x.firstOrder ? { ...x, held: h } : x))),
          error: () => { /* el aviso sirve igual */ },
        });
      } else if (e.event === 'session_updated' && e.data?.confirmed) {
        // Otro mozo ya confirmó el primer pedido por QR: se cierra el aviso.
        this.calls.update((l) => l.filter((x) => !(x.sessionId === e.data.sessionId && x.firstOrder)));
      } else if (e.event === 'bill_requested' && this.currentUser.hasPermission('tables:view') && this.canAttendBill()) {
        const d = e.data ?? {};
        const code = d.tableCode ?? '?';
        this.forget(`b:${d.sessionId}`);
        this.bills.update((l) => [...l.filter((x) => x.sessionId !== d.sessionId), { sessionId: d.sessionId, tableCode: code, by: d.by ?? null }]);
        this.alerts.ring(`Mesa ${code} pide la cuenta`);
      } else if (e.event === 'bill_request_acked' || e.event === 'bill_request_cancelled') {
        this.forget(`b:${e.data?.sessionId}`);
        this.bills.update((l) => l.filter((x) => x.sessionId !== e.data?.sessionId));
      } else if (e.event === 'waiter_call_cleared' || e.event === 'session_closed') {
        this.calls.update((l) => l.filter((x) => x.sessionId !== e.data?.sessionId));
        if (e.event === 'session_closed') {
          const sid = e.data?.sessionId;
          for (const r of this.readies()) if (r.sessionId === sid) this.forget(`r:${r.ticketId}`);
          this.readies.update((l) => l.filter((x) => x.sessionId !== sid));
          this.forget(`b:${sid}`);
          this.bills.update((l) => l.filter((x) => x.sessionId !== sid));
        }
      } else if (e.event === 'ticket_ready' && this.currentUser.hasPermission('tables:view')) {
        const d = e.data ?? {};
        const me = this.profile()?.id;
        if (d.waiterUserId && d.waiterUserId !== me) return; // la mesa tiene otro mozo
        const code = d.tableCode ?? '?';
        this.readies.update((l) => [...l.filter((x) => x.ticketId !== d.ticketId), { ticketId: d.ticketId, sessionId: d.sessionId, tableCode: code, station: d.station ?? null, branchId: d.branchId ?? null }]);
        this.alerts.ring(`Mesa ${code}: listo para llevar`);
      } else if (e.event === 'ticket_ready_cleared') {
        this.dismissReady(e.data?.ticketId);
      }
    });
    this.lateTimer = setInterval(() => this.checkLateReady(), 60_000);
    // El sonido sólo puede sonar después de un primer toque en la página.
    document.addEventListener('pointerdown', () => this.alerts.armSound(), { once: true });
  }

  // No se corta la vigilancia al salir del shell: el servicio es global y
  // pasar de /admin a /staff (otro shell) no debe perder pedidos.
  ngOnDestroy() { if (this.lateTimer) clearInterval(this.lateTimer); for (const t of this.later.values()) clearTimeout(t); }
  private lateTimer: ReturnType<typeof setInterval> | null = null;

  dismissNewOrders() { this.alerts.dismiss(); }
  readonly readyError = signal<{ ticketId: number; message: string } | null>(null);
  dismissReady(ticketId: number) {
    if (this.readyError()?.ticketId === ticketId) this.readyError.set(null);
    this.forget(`r:${ticketId}`); this.readies.update((l) => l.filter((x) => x.ticketId !== ticketId));
  }
  // "Después": el aviso se esconde y vuelve en 90 s si nadie lo resolvió
  // (un plato listo no se puede olvidar: se enfría).
  private forget(k: string) { const t = this.later.get(k); if (t) { clearTimeout(t); this.later.delete(k); } }
  private snooze(k: string, back: () => void) {
    this.forget(k);
    this.later.set(k, setTimeout(() => { this.later.delete(k); back(); }, 90_000));
  }
  postponeReady(r: ReadyTicket) {
    if (this.readyError()?.ticketId === r.ticketId) this.readyError.set(null);
    this.readies.update((l) => l.filter((x) => x.ticketId !== r.ticketId));
    this.snooze(`r:${r.ticketId}`, () => this.readies.update((l) => (l.some((x) => x.ticketId === r.ticketId) ? l : [...l, r])));
  }
  postponeBill(b: { sessionId: number; tableCode: string; by: string | null }) {
    this.bills.update((l) => l.filter((x) => x.sessionId !== b.sessionId));
    this.snooze(`b:${b.sessionId}`, () => this.bills.update((l) => (l.some((x) => x.sessionId === b.sessionId) ? l : [...l, b])));
  }
  canCharge() { return this.currentUser.hasPermission('payments:charge') && this.currentUser.hasPermission('payments:view'); }
  // Mismo criterio que el servidor (tables:open_session o payments:charge): a quien no puede atenderla no le suena.
  canAttendBill() { return this.currentUser.hasPermission('tables:open_session') || this.currentUser.hasPermission('payments:charge'); }
  // «Ver» un pago: quien cobra va a Caja con esa mesa; el mozo, a Salón.
  // `aviso` sólo hace distinta la URL: así «Ver» anda aunque ya esté en Caja.
  openPayment(p: PaymentNotice) {
    this.payAlerts.dismiss(p.paymentId);
    if (this.canCharge()) {
      this.router.navigate([this.router.url.startsWith('/admin') ? '/admin/caja' : '/staff/caja'], { queryParams: { branchId: p.branchId, sessionId: p.sessionId, aviso: p.paymentId, demas: p.warn ? 1 : null } });
    } else {
      this.router.navigate(['/staff/mesas'], { queryParams: { sesion: p.sessionId, sucursal: p.branchId } });
    }
  }
  // "Voy a cobrar" / "Ya voy": queda atendida (el comensal ve "Ya vienen con
  // la cuenta"). "Voy a cobrar" además abre Caja; el cobro se confirma ahí.
  attendBill(b: { sessionId: number }, toCash: boolean) {
    this.forget(`b:${b.sessionId}`);
    this.bills.update((l) => l.filter((x) => x.sessionId !== b.sessionId));
    this.api.post(`/api/tables/sessions/${b.sessionId}/bill-request/ack`, {}).subscribe({ error: () => { /* queda marcada en Mesas */ } });
    if (toCash) this.router.navigateByUrl(this.router.url.startsWith('/admin') ? '/admin/caja' : '/staff/caja');
  }
  // "Ya lo llevo" marca el ticket como entregado (cocina no tiene que tocar
  // "Entregar"). Si falla, el aviso igual se cierra y el ticket queda en
  // "Listo" en Cocina, como antes.
  carryReady(ticketId: number) {
    const r = this.readies().find((x) => x.ticketId === ticketId);
    this.dismissReady(ticketId);
    if (!this.currentUser.hasPermission('orders:amend')) return;
    this.api.post(`/api/kitchen/tickets/${ticketId}/deliver`, {}).subscribe({
      // Si el servidor no lo acepta, el aviso vuelve con el motivo (no se pierde en silencio).
      error: (e) => {
        if (r) this.readies.update((l) => (l.some((x) => x.ticketId === ticketId) ? l : [r, ...l]));
        this.readyError.set({ ticketId, message: e?.error?.error ?? 'No se pudo marcar como entregado. Sigue en «Para entregar».' });
      },
    });
  }
  // Aviso del QR en mesa colgada: lleva a Salón con esa mesa abierta, donde
  // el mozo elige «los mismos» o «gente nueva». El aviso sigue hasta que elige.
  goToNewGuestTable(sessionId: number, branchId?: number | null) {
    this.dismissCall(sessionId);
    this.router.navigate(['/staff/mesas'], { queryParams: { sesion: sessionId, sucursal: branchId ?? null } });
  }
  dismissCall(sessionId: number) { if (this.answering() === sessionId) this.answering.set(null); this.calls.update((l) => l.filter((x) => x.sessionId !== sessionId)); }
  decideOpening(sessionId: number, code: string, decision: 'accept' | 'reject') {
    if (decision === 'reject' && !confirm(`¿Seguro que no hay nadie en la mesa ${code}? Se cancela el pedido y se cierra la mesa.`)) return;
    const c = this.calls().find((x) => x.sessionId === sessionId);
    this.dismissCall(sessionId);
    // «Son de la mesa»: sólo las personas que se ven en el aviso.
    const seen = (c?.held?.people ?? []).map((p) => p.participant).filter((p): p is string => !!p);
    const body = decision === 'accept' && c?.held?.kind === 'person' ? { decision, participants: seen } : { decision };
    this.api.post(`/api/tables/sessions/${sessionId}/qr-opening`, body).subscribe({ error: (e) => alert(e?.error?.error ?? 'No se pudo guardar. Probá desde Salón.') });
  }
  addSeatFromCall(sessionId: number) {
    this.dismissCall(sessionId);
    this.api.put(`/api/tables/sessions/${sessionId}/people`, { add: 1 }).subscribe({ error: () => alert('No se pudo sumar el lugar. Probá desde Salón.') });
  }
  attendCall(sessionId: number) {
    this.dismissCall(sessionId);
    this.api.post(`/api/tables/sessions/${sessionId}/waiter-call/clear`, {}).subscribe({ error: () => { /* queda marcada en Mesas */ } });
  }
  // «Ver lista»: cierra el aviso (sigue en la lista «Para entregar») y la abre.
  openDeliverList(r: ReadyTicket) {
    this.dismissReady(r.ticketId);
    this.goToDeliver(r.branchId);
  }
  private goToDeliver(branchId: number | null) { this.router.navigate(['/staff/entregar'], { queryParams: { sucursal: branchId, aviso: Date.now() } }); } // aviso: anda aunque ya esté ahí con otra sucursal elegida
  // A los 3 min de listo, si nadie lo llevó, el aviso le suena a todos los del
  // salón (no sólo al mozo de la mesa). Se revisa cada minuto contra el servidor.
  private readonly escalated = new Set<number>();
  private checkLateReady() {
    const p = this.profile();
    if (!p || !this.currentUser.hasPermission('tables:view')) return;
    const branchId = p.defaultBranchId;
    if (!branchId) return;
    this.api.get<{ data: any[] }>(`/api/kitchen/to-deliver?branchId=${branchId}`).subscribe({
      next: (r) => {
        const now = Date.now();
        for (const t of r.data ?? []) {
          if (!t.table_code || this.escalated.has(t.id)) continue;
          const mins = (now - parseServerDate(t.ready_at || t.created_at).getTime()) / 60000;
          if (mins < 3) continue;
          this.escalated.add(t.id);
          if (this.readies().some((x) => x.ticketId === t.id)) continue;
          this.readies.update((l) => [...l, { ticketId: t.id, sessionId: t.session_id, tableCode: t.table_code, station: t.station_name ?? null, branchId }]);
          this.alerts.ring(`Mesa ${t.table_code}: listo hace ${Math.floor(mins)} min`);
        }
      },
      error: () => { /* sin red: se reintenta en el próximo minuto */ },
    });
  }
  goToOrders() {
    this.alerts.dismiss();
    // Dueño/encargado (los que ven Administración): a «📋 Pedidos». El resto, como antes.
    const admin = this.currentUser.hasPermission('orders:view') && ['catalog:view', 'settings:view', 'staff:view', 'reports:view_sales'].some((p) => this.currentUser.hasPermission(p));
    const to = admin ? '/admin/pedidos'
      : this.currentUser.hasPermission('kitchen:view') ? '/staff/cocina'
      : this.currentUser.hasPermission('tables:view') ? '/staff/mesas' : '/admin/mesas';
    this.router.navigateByUrl(to);
  }



  signOut() {
    this.auth.signOut();
  }
}
