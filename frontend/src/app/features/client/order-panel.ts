import { GuestFeedback } from '../../core/guest-feedback';
import { Component, HostListener, Input, OnInit, inject, signal, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TableSessionService } from '../../core/table-session';
import { thumbUrl } from '../../core/image-utils';
import { ProductSheet, SheetProduct } from './product-sheet';
import { SendSheet } from './send-sheet';
import { PaySheet } from './pay-sheet';
import { PesosPipe, pesos } from '../../core/labels';

type MenuProduct = SheetProduct;
interface MenuCat { code: string; name: string; icon: string | null; products: MenuProduct[]; }

// Buscar sin importar mayúsculas ni tildes ("cafe" encuentra "Café").
const norm = (s: string | null | undefined) => (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const STATUS_BADGE: Record<string, string> = {
  DRAFT: 'badge', HELD: 'badge-warning', CONFIRMED: 'badge-info', QUEUED: 'badge-info', PREPARING: 'badge-warning',
  READY: 'badge-success', DELIVERED: 'badge-success', COMPLETED: 'badge', CANCELLED: 'badge-danger',
};

// Panel de pedido del comensal: menú -> tocar para sumar a un borrador ->
// confirmar -> seguimiento. El precio siempre viene del backend.
@Component({
  selector: 'app-order-panel',
  imports: [FormsModule, ProductSheet, SendSheet, PaySheet, PesosPipe],
  template: `
    <div class="card menu-card">
      <div class="menu-head">
        <h3>Menú</h3>
        <div class="view-toggle">
          <button [class.active]="viewMode() === 'grid'" (click)="viewMode.set('grid')" aria-label="Ver en cuadrícula" title="Cuadrícula">▦</button>
          <button [class.active]="viewMode() === 'list'" (click)="viewMode.set('list')" aria-label="Ver en lista" title="Lista">☰</button>
        </div>
      </div>
      @if (menuLoading()) { <p class="muted">Cargando…</p> }
      @if (cats().length) {
        <input class="search" placeholder="🔎 Buscar en el menú…" [(ngModel)]="search" />
        <div class="cat-scroller">
          <button class="cat-chip" [class.active]="activeCat() === null" (click)="activeCat.set(null)">Todos</button>
          @for (cat of cats(); track cat.code) {
            <button class="cat-chip" [class.active]="activeCat() === cat.code" (click)="activeCat.set(cat.code)">
              @if (cat.icon) { <span class="chip-icon">{{ cat.icon }}</span> }{{ cat.name }}
            </button>
          }
        </div>
      }
      @for (cat of visibleCats(); track cat.code) {
        @if (!activeCat()) { <h4>{{ cat.icon || '' }} {{ cat.name }}</h4> }
        <div [class]="viewMode() === 'grid' ? 'pgrid' : 'plist'">
          @for (p of cat.products; track p.code) {
            @if (viewMode() === 'grid') {
              <div class="pcard" [class.off]="!p.available" (click)="openDetail(p, cat)" role="button" tabindex="0" (keydown.enter)="openDetail(p, cat)" [attr.aria-label]="'Ver ' + p.name" [attr.aria-describedby]="p.description ? 'pd-' + p.code : null">
                @if (p.imageUrl) {
                  <img class="pcard-img" [src]="thumb(p.imageUrl, 200)" [alt]="p.description || p.name" loading="lazy" decoding="async" width="200" height="150" />
                } @else {
                  <div class="pcard-icon">{{ cat.icon || '🍽️' }}</div>
                }
                <div class="pcard-name">{{ p.name }}</div>
                @if (p.description) { <div class="pcard-desc" [id]="'pd-' + p.code">{{ p.description }}</div> }
                <div class="pcard-price">{{ p.price | pesos }}</div>
                @if (p.available) {
                  @if (p.variants.length) {
                    @if (expanded.has(p.code)) {
                      <div class="chips card-chips">
                        @for (vr of p.variants; track vr.code) {
                          <button class="chip" (click)="$event.stopPropagation(); add(p.code, vr.code)">{{ vr.name }} · {{ vr.price | pesos }}</button>
                        }
                      </div>
                    } @else {
                      <button class="pick-btn card-pick" (click)="$event.stopPropagation(); openDetail(p, cat)">Elegir</button>
                    }
                  } @else {
                    <button class="add-btn card-add" [class.just]="justAdded() === p.code" (click)="$event.stopPropagation(); add(p.code, null)" [attr.aria-label]="'Agregar ' + p.name">{{ justAdded() === p.code ? '✓' : '+' }}</button>
                  }
                } @else { <span class="badge off-badge">Sin stock</span> }
              </div>
            } @else {
              <div class="mi" [class.off]="!p.available" (click)="openDetail(p, cat)" role="button" tabindex="0" (keydown.enter)="openDetail(p, cat)" [attr.aria-label]="'Ver ' + p.name" [attr.aria-describedby]="p.description ? 'pd-' + p.code : null">
                @if (p.imageUrl) {
                  <img class="mi-img" [src]="thumb(p.imageUrl, 64)" [alt]="p.description || p.name" loading="lazy" decoding="async" width="64" height="48" />
                }
                <div class="mi-info">
                  <span class="name">{{ p.name }}</span>
                  @if (p.description) { <span class="mi-desc" [id]="'pd-' + p.code">{{ p.description }}</span> }
                  <span class="price muted">{{ p.price | pesos }}</span>
                </div>
                @if (p.available) {
                  @if (p.variants.length) {
                    @if (expanded.has(p.code)) {
                      <div class="chips">
                        @for (vr of p.variants; track vr.code) {
                          <button class="chip" (click)="$event.stopPropagation(); add(p.code, vr.code)">{{ vr.name }} · {{ vr.price | pesos }}</button>
                        }
                      </div>
                    } @else {
                      <button class="pick-btn" (click)="$event.stopPropagation(); openDetail(p, cat)">Elegir</button>
                    }
                  } @else {
                    <button class="add-btn" [class.just]="justAdded() === p.code" (click)="$event.stopPropagation(); add(p.code, null)" [attr.aria-label]="'Agregar ' + p.name">{{ justAdded() === p.code ? '✓' : '+' }}</button>
                  }
                } @else { <span class="badge">Sin stock</span> }
              </div>
            }
          }
        </div>
      }
    </div>
    @if (error()) { <p class="err">{{ error() }}</p> }

    @if (visibleMine().length || orders()?.someoneElseOrdering?.length) {
      <div class="card" id="mis-pedidos">
        <h3>Mis pedidos</h3>
        @for (o of visibleMine(); track o.public_id) {
          <div class="ord">
            <div class="ord-head">
              <span class="badge" [class]="badgeClass(o.status)">{{ label(o.status) }}</span>
              <span class="ord-total">{{ o.total | pesos }}</span>
            </div>
            <ul>
              @for (it of o.items; track it.id) {
                @if (o.status === 'DRAFT') {
                  <!-- Borrador: cantidad editable con botones grandes (44 px) -->
                  <li class="dline">
                    <div class="dline-info">
                      <span class="dname">{{ it.name_snapshot }}{{ it.variant_snapshot ? ' (' + it.variant_snapshot + ')' : '' }}</span>
                      @if (it.note) { <span class="muted dnote">“{{ it.note }}”</span> }
                      <span class="muted">{{ it.line_total | pesos }}</span>
                    </div>
                    <div class="qty" role="group" [attr.aria-label]="'Cantidad de ' + it.name_snapshot">
                      @if (it.qty > 1) {
                        <button type="button" [disabled]="busy()" (click)="setQty(o, it, it.qty - 1)" [attr.aria-label]="'Uno menos de ' + it.name_snapshot">−</button>
                      } @else {
                        <button type="button" class="trash" [disabled]="busy()" (click)="remove(o, it.id)" [attr.aria-label]="'Quitar ' + it.name_snapshot" title="Quitar">🗑</button>
                      }
                      <span class="qty-n" aria-live="polite">{{ it.qty }}</span>
                      <button type="button" [disabled]="busy() || it.qty >= 99" (click)="setQty(o, it, it.qty + 1)" [attr.aria-label]="'Uno más de ' + it.name_snapshot">+</button>
                    </div>
                  </li>
                } @else {
                  <li>
                    <span>{{ it.qty }}× {{ it.name_snapshot }}{{ it.variant_snapshot ? ' (' + it.variant_snapshot + ')' : '' }}</span>
                    <span class="line-right">{{ it.line_total | pesos }}</span>
                  </li>
                }
              }
            </ul>
            @if (o.status === 'DRAFT') {
              @if (confirmingId() === o.id) {
                <p class="muted small confirm-msg">Estás a punto de pedir esto. Una vez confirmado, cocina ya lo recibe y no se puede sacar solo/a — ¿confirmás?</p>
                <div class="row">
                  <button class="primary" [disabled]="busy()" (click)="submit(o)">Sí, confirmar pedido</button>
                  <button [disabled]="busy()" (click)="confirmingId.set(null)">Modificar</button>
                </div>
              } @else {
                <button class="primary block" [disabled]="!o.items.length || busy()" (click)="confirmingId.set(o.id)">Revisar y confirmar</button>
              }
            }
          </div>
        }
        @if (orders()?.tableStatus?.length > 1) {
          <!-- Quién ya pidió, quién está eligiendo y quién todavía nada (envío individual). -->
          <ul class="table-status" aria-label="Cómo va la mesa">
            @for (p of orders().tableStatus; track $index) {
              <li [class]="'ts-' + p.state">{{ stateIcon(p.state) }} <strong>{{ p.isYou ? 'Vos' : p.name }}</strong> · {{ stateLabel(p.state, p.isYou) }}</li>
            }
          </ul>
        }
        @if (othersOrders(); as oo) {
          <p class="muted small">Los demás de la mesa pidieron {{ oo.n }} pedido(s) · {{ oo.total | pesos }}</p>
        }
        <p class="muted small total-line">Total de la mesa: <strong>{{ orders()?.tableTotal | pesos }}</strong></p>
        @if (closeAllMsg()) { <p class="ok small">{{ closeAllMsg() }}</p> }
        @if (groupAsk() && missingNames().length) {
          <div class="group-ask" role="alertdialog" aria-live="polite">
            <p>Todavía están eligiendo: <strong>{{ missingNames().join(', ') }}</strong>. ¿Qué hacemos?</p>
            <button class="primary block" [disabled]="closingAll()" (click)="doCloseAll()">Mandar todo, también lo de {{ missingNames().join(', ') }}</button>
            <button class="block" (click)="groupAsk.set(false)">Esperar</button>
            <button class="block" (click)="askWaiterToClose()">Que lo cierre el mozo</button>
          </div>
        } @else if (hasSomethingToSend()) {
          <button class="block close-all-btn" [disabled]="closingAll()" (click)="closeAll()">
            {{ orders()?.sendScope === 'table' ? '✅ Ya pedimos todo — avisar a cocina' : '✅ Confirmar y enviar mi pedido' }}
          </button>
        }
      </div>
    }

    @if (hasBalance() && remaining() > 0) {
      <div class="card">
        <!-- Un solo botón: abre el panel «¿Qué querés pagar?» (pay-sheet.ts), igual que «Pagar» de la barra de abajo. -->
        <p class="pay-line">🧾 Falta pagar en la mesa: <strong>{{ balance()?.remaining | pesos }}</strong></p>
        @if (payNotice()) { <p class="muted small" aria-live="polite">{{ payNotice() }}</p> }
        <button type="button" class="primary block" (click)="openPay()">💳 Pagar</button>
      </div>
    } @else if (hasBalance() && hasTotal()) {
      <div class="card paid-card"><p class="muted small">La mesa ya está saldada 🎉</p></div>
    }


    <p class="sr-only" aria-live="polite">{{ liveMsg() }}</p>
    @if (toast(); as tm) { <div class="add-toast" [class.bad]="toastBad()" aria-hidden="true">{{ tm }}</div> }
    <!-- Barra fija: el pedido siempre a la vista mientras se recorre el menú -->
    @if (stickyBar(); as b) {
      <div class="bar-space"></div>
      @if (b.hint) {
        <div class="sticky-bar hint" role="status">{{ b.text }}</div>
      } @else {
        <button type="button" class="sticky-bar" [class.bump]="bump()" (click)="stickyClick(b)">
          <span>{{ b.text }}</span><strong>{{ b.action }} ›</strong>
        </button>
      }
    }

    @if (payOpen()) {
      <app-pay-sheet [online]="onlinePayment()" [remaining]="balance()?.remaining" [myShare]="myShare()" [busy]="payBusy()" [error]="payError()"
        [billing]="billing()" [billMsg]="billMsg()" (pay)="pay($event)" (bill)="askBill()" (close)="payOpen.set(false)" />
    }

    @if (sendOpen()) {
      <app-send-sheet [order]="currentDraft()" [busy]="busy()" [error]="error()" [sent]="sent()" [preparing]="sentPreparing()" [held]="sentHeld()"
        (qty)="setQty(currentDraft(), $event.item, $event.qty)" (remove)="remove(currentDraft(), $event.id)"
        (send)="sendFromSheet()" (close)="closeSend()" />
    }

    @if (detail(); as d) {
      <app-product-sheet [product]="d.p" [icon]="d.cat.icon" [busy]="busy()" [error]="error()" (add)="addFromDetail($event)" (close)="closeDetail()" />
    }
  `,
  styles: [`
    .sticky-bar.hint { justify-content: center; background: var(--surface-2); color: var(--muted); font-weight: 600; box-shadow: none; border: 1px solid var(--border); }
    .add-toast.bad { background: var(--danger); }
    .add-btn.just, .card-add.just { background: var(--success); color: #fff; animation: pc-pop .35s ease-out; }
    .sticky-bar.bump { animation: pc-bump .5s ease-out; }
    .add-toast { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(78px + env(safe-area-inset-bottom)); z-index: 30;
      background: var(--success); color: #fff; font-weight: 700; font-size: 1.1rem; padding: 12px 18px; border-radius: var(--radius-pill);
      box-shadow: 0 6px 18px rgba(0,0,0,.35); max-width: calc(100% - 32px); text-align: center; animation: pc-toast .3s ease-out; }
    @keyframes pc-toast { 0% { opacity: 0; transform: translate(-50%, 16px); } 100% { opacity: 1; transform: translate(-50%, 0); } }
    @keyframes pc-pop { 0% { transform: scale(1); } 45% { transform: scale(1.25); } 100% { transform: scale(1); } }
    @keyframes pc-bump { 0% { transform: translateX(-50%) scale(1); } 40% { transform: translateX(-50%) scale(1.1); } 100% { transform: translateX(-50%) scale(1); } }
    @media (prefers-reduced-motion: reduce) { .add-btn.just, .card-add.just, .sticky-bar.bump, .add-toast { animation: none; } }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .card { margin-bottom: var(--space-4); display: flex; flex-direction: column; gap: var(--space-2); }
    .ord { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 10px; margin-bottom: 8px; background: var(--surface-2); }
    .ord-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
    .ord-total { font-weight: 600; margin-left: auto; }
    ul { margin: 8px 0; padding: 0; list-style: none; font-size: 1rem; display: flex; flex-direction: column; gap: 4px; }
    ul li { display: flex; justify-content: space-between; gap: 8px; }
    .line-right { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
    .block { width: 100%; margin-top: 6px; }
    .total-line { margin: 4px 0 0; text-align: right; }
    .paid-card { background: var(--success-soft); border-color: transparent; }
    .err { color: var(--danger); font-size: 1rem; }
    .ok { color: var(--success); font-size: 1rem; }
    .close-all-btn { margin-top: 4px; }
    .table-status { list-style: none; margin: 6px 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 1rem; }
    .table-status li { display: block; text-align: left; padding: 0; border: 0; }
    .table-status .ts-nothing { color: var(--muted); }
    .group-ask { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 12px; margin-top: 8px; display: flex; flex-direction: column; gap: 8px; font-size: 1.05rem; }
    .confirm-msg { margin: 6px 0; }
    .small { font-size: .95rem; margin: 0; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }

    .menu-head { display: flex; justify-content: space-between; align-items: center; }
    .menu-head h3 { margin: 0; }
    .view-toggle { display: flex; gap: 4px; }
    .view-toggle button {
      width: 34px; height: 34px; padding: 0; border-radius: var(--radius-sm);
      background: var(--surface-2); border-color: transparent; font-size: 1rem; color: var(--muted);
    }
    .view-toggle button.active { background: var(--primary-soft); color: var(--primary-hover); }
    .search { margin-bottom: var(--space-2); font-size: 1.05rem; min-height: 48px; }

    .cat-scroller {
      display: flex; gap: 8px; overflow-x: auto; padding: 2px 0 6px; margin-bottom: var(--space-2);
      scrollbar-width: none;
    }
    .cat-scroller::-webkit-scrollbar { display: none; }
    .cat-chip {
      flex-shrink: 0; white-space: nowrap; padding: 0.45rem 0.9rem; border-radius: var(--radius-pill);
      background: var(--surface-2); border-color: transparent; font-size: 1rem; min-height: 44px;
    }
    .cat-chip.active { background: var(--primary); color: var(--primary-contrast); }
    .chip-icon { margin-right: 4px; }

    .menu-card h4:first-of-type { margin-top: 0; }
    .mi { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--border); }
    .mi:last-child { border-bottom: none; }
    .mi.off { opacity: .5; }
    .mi-info { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
    .mi .name { font-weight: 600; }
    .price { font-size: 1rem; }

    /* vista en cuadrícula — misma acción (agregar/elegir variante), sólo
       cambia la presentación; responsive solo (auto-fill, sin media queries) */
    .pgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; margin-bottom: var(--space-3); }
    .pcard {
      position: relative; display: flex; flex-direction: column; gap: 4px; min-height: 128px;
      padding: 10px; padding-bottom: 62px; border-radius: var(--radius-sm);
      background: var(--surface-2); border: 1px solid var(--border);
    }
    .pcard.off { opacity: .5; }
    .pcard-icon {
      width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center;
      font-size: 1.3rem; background: var(--primary-soft); margin-bottom: 2px;
    }
    /* foto: se descarga recién cuando está por entrar en pantalla (loading=lazy) */
    .pcard-img { max-width: none; width: calc(100% + 20px); margin: -10px -10px 4px; aspect-ratio: 4 / 3; height: auto; object-fit: cover; border-radius: var(--radius-sm) var(--radius-sm) 0 0; background: var(--surface); }
    .mi-img { width: 64px; height: 48px; flex-shrink: 0; border-radius: 8px; object-fit: cover; background: var(--surface-2); }
    .pcard-name { font-weight: 600; font-size: 1.02rem; line-height: 1.3; }
    .pcard-price { font-size: 1rem; color: var(--muted); }
    /* Descripción: 2 renglones y "…"; completa al tocar el producto. */
    .pcard-desc, .mi-desc { font-size: 1rem; color: var(--text); line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
    .off-badge { align-self: flex-start; }

    .pcard, .mi { cursor: pointer; }

    .add-btn, .card-add {
      flex-shrink: 0; width: 44px; height: 44px; min-height: 44px; padding: 0;
      border-radius: 50%; font-size: 1.3rem; line-height: 1; font-weight: 400;
      background: var(--primary-soft); color: var(--primary-hover); border: none;
    }
    .add-btn:hover, .card-add:hover { background: var(--primary); color: var(--primary-contrast); }
    .card-add, .card-pick { position: absolute; right: 10px; bottom: 10px; }
    .pick-btn, .card-pick { flex-shrink: 0; font-size: 1rem; padding: 0.45rem 0.9rem; min-height: 44px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; max-width: 60%; justify-content: flex-end; }
    .card-chips { position: absolute; left: 10px; right: 10px; bottom: 10px; max-width: none; }
    .chip {
      font-size: 1rem; padding: 0.5rem 0.8rem; min-height: 44px; border-radius: var(--radius-pill);
      background: var(--primary-soft); border-color: transparent; color: var(--primary-hover);
    }
    .chip:hover { background: var(--primary); color: var(--primary-contrast); }

    .bar-space { height: 76px; }
    .sticky-bar {
      position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(10px + env(safe-area-inset-bottom));
      width: min(456px, calc(100% - 24px)); min-height: 56px; z-index: 20;
      display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 0 18px;
      border: none; border-radius: var(--radius-pill); background: var(--primary); color: var(--primary-contrast);
      font-size: 1.05rem; box-shadow: var(--shadow-2);
    }
    .sticky-bar strong { white-space: nowrap; }
    .sticky-bar span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    /* Con letra extra grande el total no se corta: pasa a dos renglones. */
    :host-context(html.big-text) .sticky-bar span { white-space: normal; }
  `],
})
export class OrderPanel implements OnInit {
  @Input({ required: true }) tenantSlug!: string;
  @Input({ required: true }) branchCode!: string;
  private readonly svc = inject(TableSessionService);

  // En vivo: cuando cocina avanza, el mozo carga/modifica/cancela o alguien
  // paga, el pedido y el saldo se actualizan solos (antes había que recargar).
  private liveTimer?: ReturnType<typeof setTimeout>;
  private readonly liveEffect = effect(() => {
    if (!this.svc.liveTick()) return;
    clearTimeout(this.liveTimer);
    this.liveTimer = setTimeout(() => { void this.refreshOrders(); void this.refreshBalance(); }, 300);
  });

  readonly cats = signal<MenuCat[]>([]);
  readonly orders = signal<any>(null);
  readonly menuLoading = signal(true);
  readonly busy = signal(false);
  readonly confirmingId = signal<number | null>(null);
  readonly closingAll = signal(false);
  readonly closeAllMsg = signal('');
  readonly error = signal('');
  readonly balance = signal<any>(null);
  readonly hasBalance = () => this.balance() != null;
  readonly remaining = () => Number(this.balance()?.remaining ?? 0);
  readonly onlinePayment = () => this.svc.state()?.onlinePayment !== false;
  // "Saldada" sólo tiene sentido si HABÍA algo que pagar — si todavía no
  // se confirmó ningún pedido, total=0 y remaining=0 por igual, pero eso
  // no es "ya pagaste", es "todavía no pediste nada" (bug real reportado:
  // el mensaje aparecía apenas se entraba a la mesa, antes de pedir nada).
  readonly hasTotal = () => Number(this.balance()?.total ?? 0) > 0;
  // Cuánto falta pagar de MI parte puntual (no el total de la mesa) — se
  // busca cruzando "quién soy" (participants[].isYou) contra
  // balance().byParticipant, que viene indexado por el mismo public_id.
  myShare(): string | null {
    const me = this.svc.state()?.participants?.find((p) => p.isYou);
    const row = me ? this.balance()?.byParticipant?.find((b: any) => b.participantId === me.id) : null;
    return row && Number(row.remaining) > 0 ? row.remaining : null;
  }
  readonly payBusy = signal(false);
  readonly payError = signal('');
  readonly expanded = new Set<string>();
  private draftId: number | null = null;

  // Cuadrícula (tarjetas) o lista, y filtro por categoría (chips con
  // scroll horizontal) — pedido explícito de diseño: null = "Todos".
  readonly thumb = thumbUrl;
  readonly viewMode = signal<'grid' | 'list'>('grid');
  readonly activeCat = signal<string | null>(null);
  search = '';
  visibleCats() {
    const c = this.activeCat();
    const byCat = c ? this.cats().filter((x) => x.code === c) : this.cats();
    const q = norm(this.search.trim());
    if (!q) return byCat;
    // Buscar filtra los PRODUCTOS dentro de cada categoría visible (no
    // sólo el nombre de la categoría) y se salta la categoría entera si
    // queda vacía — así "medialuna" encuentra el producto sin que haga
    // falta elegir la categoría correcta primero.
    return byCat
      .map((cat) => ({ ...cat, products: cat.products.filter((p) => norm(p.name).includes(q) || norm(p.description).includes(q)) }))
      .filter((cat) => cat.products.length);
  }

  // Un borrador vacío (agregó y quitó) no se muestra: no hay nada que ver
  // ni que confirmar. Se sigue reusando como borrador (draftId).
  // Barra fija de abajo (auditoría C2): qué tiene el comensal en curso.
  stickyBar(): { text: string; action: string; send?: boolean; pay?: boolean; hint?: boolean } | null {
    const mine = this.visibleMine();
    const draft = mine.find((o: any) => o.status === 'DRAFT' && o.items?.length);
    if (draft) {
      const n = draft.items.reduce((a: number, it: any) => a + Number(it.qty || 0), 0);
      return { text: `🛒 ${n} · ${pesos(draft.total)}`, action: 'Mandar pedido', send: true };
    }
    // Hilo guía (2026-12-17): la barra dice en qué punto está y qué sigue.
    // No pide pagar mientras la comida se prepara o está por llegar.
    const st = mine.map((o: any) => o.status);
    if (st.includes('HELD')) return { text: '⏳ Le avisamos al mozo: cuando confirme, va a la cocina', action: 'Ver' };
    if (st.includes('READY')) return { text: '🍽️ ¡Listo! Ya te lo traen', action: 'Ver' };
    if (st.some((s: string) => ['CONFIRMED', 'QUEUED', 'PREPARING'].includes(s))) return { text: '👨‍🍳 Preparando tu pedido', action: 'Ver' };
    if (this.hasBalance() && this.remaining() > 0 && mine.length) {
      return { text: `🧾 Falta pagar ${pesos(this.balance()?.remaining)}`, action: 'Pagar', pay: true };
    }
    if (mine.length) return { text: `🧾 Mis pedidos (${mine.length})`, action: 'Ver' };
    if (this.cats().length) return { text: 'Tocá + en lo que quieras', action: '', hint: true };
    return null;
  }
  // Con algo sin mandar, la barra abre "Tu pedido" para mandarlo en un paso
  // (send-sheet.ts); si no, baja a Mis pedidos como antes.
  readonly sendOpen = signal(false);
  readonly sent = signal(false);
  stickyClick(b: { send?: boolean; pay?: boolean }) {
    if (b.send) { this.error.set(''); this.sent.set(false); this.sendOpen.set(true); }
    else if (b.pay) this.openPay();
    else this.goToMine();
  }
  // «Pagar» (2026-12-21): todo botón «Pagar» abre el mismo panel.
  readonly payOpen = signal(false);
  readonly payNotice = signal('');
  readonly billing = signal(false);
  readonly billMsg = signal('');
  openPay() {
    this.payError.set(''); this.billMsg.set('');
    this.payOpen.set(true);
    void this.refreshBalance();
  }
  async askBill() {
    this.billing.set(true);
    try {
      const r = await this.svc.requestBill();
      this.billMsg.set(r.cooldown ? 'Ya le avisamos al mozo. Enseguida viene.' : 'Listo: le avisamos al mozo que querés la cuenta.');
    } catch (e: any) {
      this.payError.set(e?.error?.error ?? 'No se pudo avisar al mozo. Probá de nuevo o llamalo.');
    } finally {
      this.billing.set(false);
    }
  }
  // Al volver de Mercado Pago con «atrás», el navegador puede mostrar la
  // pantalla tal como quedó al irse (con «Abriendo Mercado Pago…»). Se
  // actualiza y se avisa que, si no terminó, puede intentar de nuevo.
  @HostListener('window:pageshow', ['$event'])
  onPageShow(ev: PageTransitionEvent) {
    if (!ev.persisted) return;
    this.payBusy.set(false);
    this.payOpen.set(false);
    this.payNotice.set('Si no terminaste de pagar en Mercado Pago, tocá «Pagar» y probá de nuevo.');
    void this.refreshOrders();
    void this.refreshBalance();
  }
  currentDraft(): any {
    return this.visibleMine().find((o: any) => o.status === 'DRAFT') ?? null;
  }
  async sendFromSheet() {
    const o = this.currentDraft();
    if (!o) return;
    await this.submit(o);
    if (!this.error()) {
      this.sentId = o.id;
      this.sent.set(true);
      this.markSentStatus(this.visibleMine());
      this.armSentClose(4000);
    }
  }
  // El cartel «ya está en la cocina» se cierra solo (2026-12-17). Si la
  // cocina lo pone en preparación mientras está abierto, cambia el texto y
  // le da unos segundos más para leerlo.
  private sentId: any = null;
  readonly sentPreparing = signal(false);
  // 5.31 #3: lo mandado espera que el mozo confirme la mesa.
  sentHeld() { return (this.orders()?.mine ?? []).some((o: any) => o.id === this.sentId && o.status === 'HELD'); }
  private sentTimer: ReturnType<typeof setTimeout> | null = null;
  private armSentClose(ms: number) {
    if (this.sentTimer) clearTimeout(this.sentTimer);
    this.sentTimer = setTimeout(() => this.closeSend(), ms);
  }
  private markSentStatus(mine: any[]) {
    if (!this.sent() || this.sentId == null || this.sentPreparing()) return;
    const o = mine.find((x: any) => x.id === this.sentId);
    if (o && (o.status === 'PREPARING' || o.status === 'READY')) {
      this.sentPreparing.set(true);
      this.armSentClose(3000);
    }
  }
  // Respuesta al tocar (2026-12-17): ✓ en el botón, la barra salta, vibración
  // corta y (si prendió 🔔) un sonido suave. Nunca si no se pudo agregar.
  private readonly feedback = inject(GuestFeedback);
  readonly justAdded = signal<string | null>(null);
  readonly bump = signal(false);
  readonly liveMsg = signal('');
  private addTimer: ReturnType<typeof setTimeout> | null = null;
  private liveN = 0;
  readonly toast = signal<string | null>(null);
  readonly toastBad = signal(false);
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private showToast(msg: string, ms: number, bad = false) {
    this.toast.set(msg);
    this.toastBad.set(bad);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.set(null), ms);
  }
  // «Tu pedido está listo» (2026-12-17): cuando un pedido mío pasa a Listo.
  private lastStatus = new Map<string, string>();
  private watchReady(mine: any[]) {
    let ready = false;
    for (const o of mine) {
      const prev = this.lastStatus.get(o.public_id);
      if (prev && prev !== 'READY' && o.status === 'READY') ready = true;
      this.lastStatus.set(o.public_id, o.status);
    }
    if (ready) {
      this.showToast('🍽️ Tu pedido está listo, ya te lo traen', 4000);
      this.feedback.sent();
      this.announce('Tu pedido está listo, ya te lo traen');
    }
  }
  // Texto distinto cada vez, así el lector de pantalla lo vuelve a decir.
  private announce(msg: string) { this.liveN += 1; this.liveMsg.set(msg + (this.liveN % 2 ? '' : '\u200B')); }
  private celebrateAdd(code: string) {
    const name = this.cats().flatMap((c) => c.products).find((p) => p.code === code)?.name ?? 'el producto';
    this.announce(`Agregaste ${name}`);
    this.feedback.added();
    // Aviso visible siempre (también si se agregó desde la ficha o con «reducir movimiento»).
    this.showToast(`✓ Agregaste ${name}`, 1600);
    // Reinicia la animación aunque se toque rápido dos veces seguidas.
    this.justAdded.set(null);
    this.bump.set(false);
    requestAnimationFrame(() => requestAnimationFrame(() => { this.justAdded.set(code); this.bump.set(true); }));
    if (this.addTimer) clearTimeout(this.addTimer);
    this.addTimer = setTimeout(() => { this.justAdded.set(null); this.bump.set(false); }, 700);
  }
  closeSend() {
    if (this.sentTimer) { clearTimeout(this.sentTimer); this.sentTimer = null; }
    this.sendOpen.set(false); this.sent.set(false);
    this.sentPreparing.set(false); this.sentId = null;
  }
  goToMine() {
    document.getElementById('mis-pedidos')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  visibleMine(): any[] {
    return (this.orders()?.mine ?? []).filter((o: any) => o.status !== 'DRAFT' || o.items?.length);
  }
  /** Pedidos ya confirmados de las otras personas de la mesa (para que el total no confunda). */
  othersOrders(): { n: number; total: string } | null {
    const list = this.orders()?.othersSummary ?? [];
    const n = list.reduce((a: number, o: any) => a + Number(o.orderCount || 0), 0);
    if (!n) return null;
    const cents = list.reduce((a: number, o: any) => a + Math.round(Number(o.total || 0) * 100), 0);
    return { n, total: (cents / 100).toFixed(2) };
  }
  /** "Ya pedimos todo" sólo si hay algo sin confirmar con productos (mío o de otra persona). */
  hasSomethingToSend(): boolean {
    const mine = this.visibleMine().some((o: any) => o.status === 'DRAFT' && o.items?.length);
    // Envío individual (por defecto): el botón manda sólo lo mío.
    if (this.orders()?.sendScope !== 'table') return mine;
    return mine || !!this.orders()?.someoneElseOrdering?.length;
  }
  stateIcon(s: string) { return s === 'sent' ? '✅' : s === 'choosing' ? '⏳' : '·'; }
  stateLabel(s: string, isYou: boolean) {
    if (s === 'sent') return isYou ? 'ya pediste' : 'ya pidió';
    if (s === 'choosing') return 'está eligiendo';
    return 'todavía nada';
  }

  badgeClass(status: string) { return STATUS_BADGE[status] ?? 'badge'; }
  toggle(code: string) { this.expanded.has(code) ? this.expanded.delete(code) : this.expanded.add(code); }

  label(s: string) {
    return { DRAFT: 'Sin mandar', HELD: '⏳ Esperando al mozo', CONFIRMED: 'Recibido', QUEUED: 'Recibido', PREPARING: '👨‍🍳 Preparando', READY: '🍽️ Listo, ya te lo traen', DELIVERED: '✅ En tu mesa', COMPLETED: '✅ En tu mesa', CANCELLED: 'Cancelado', REJECTED_STOCK: 'Sin stock' }[s] ?? s;
  }

  async ngOnInit() {
    try {
      const menu = await this.svc.menu(this.tenantSlug, this.branchCode);
      this.cats.set((menu.menus ?? []).flatMap((m: any) => m.categories));
    } catch { this.error.set('No se pudo cargar el menú.'); }
    this.menuLoading.set(false);
    await this.refreshOrders();
    await this.refreshBalance();
  }

  private async refreshBalance() {
    try { this.balance.set(await this.svc.balance()); } catch { /* ignore */ }
  }

  async pay(mode: 'GROUP' | 'INDIVIDUAL') {
    this.payError.set('');
    this.payBusy.set(true);
    try {
      const res = await this.svc.pay(mode);
      if (res.checkoutUrl) {
        this.payNotice.set('Si no terminaste de pagar en Mercado Pago, tocá «Pagar» y probá de nuevo.');
        window.location.href = res.checkoutUrl;
        return; // se queda «Abriendo Mercado Pago…» hasta que cambie la página
      } else {
        this.payError.set('El pago quedó iniciado. Actualizá en un momento.');
      }
    } catch (e: any) {
      this.payError.set(e?.error?.error ?? 'No se pudo iniciar el pago. Probá de nuevo.');
      // Lo apagaron con la mesa abierta: el panel deja de ofrecer pagar online.
      if (e?.error?.code === 'ONLINE_PAYMENT_DISABLED') void this.svc.refresh();
    }
    this.payBusy.set(false);
    await this.refreshBalance();
  }

  private async refreshOrders() {
    try {
      const r = await this.svc.myOrders();
      this.orders.set(r);
      this.watchReady(r.mine ?? []);
      this.markSentStatus(r.mine ?? []);
      const openDraft = (r.mine ?? []).find((o: any) => o.status === 'DRAFT');
      this.draftId = openDraft ? openDraft.id : null;
    } catch { /* ignore */ }
  }

  private async ensureDraft() {
    if (this.draftId) return this.draftId;
    const o = await this.svc.createOrder();
    this.draftId = o.id;
    return this.draftId;
  }

  async add(productCode: string, variantCode: string | null, qty = 1, note?: string): Promise<boolean> {
    this.feedback.unlock();
    this.error.set('');
    this.busy.set(true);
    this.expanded.delete(productCode);
    try {
      const id = await this.ensureDraft();
      await this.svc.addOrderItem(id!, { productCode, variantCode: variantCode || null, qty, ...(note ? { note } : {}) });
      await this.refreshOrders();
      this.celebrateAdd(productCode);
      return true;
    } catch (e: any) {
      const msg = e?.error?.error ?? 'No se pudo agregar.';
      this.error.set(msg);
      this.showToast(`${msg} Probá de nuevo.`, 4000, true);
      return false;
    } finally { this.busy.set(false); }
  }

  // ---- detalle del producto (ver product-sheet.ts)
  readonly detail = signal<{ p: MenuProduct; cat: MenuCat } | null>(null);
  openDetail(p: MenuProduct, cat: MenuCat) { this.error.set(''); this.detail.set({ p, cat }); }
  closeDetail() { this.detail.set(null); }
  async addFromDetail(e: { variantCode: string | null; qty: number; note?: string }) {
    const d = this.detail();
    if (!d) return;
    if (await this.add(d.p.code, e.variantCode, e.qty, e.note)) this.closeDetail();
  }

  async remove(order: any, itemId: number) {
    this.busy.set(true);
    await this.svc.removeOrderItem(order.id, itemId).catch(() => this.showToast('No se pudo quitar. Probá de nuevo.', 4000, true));
    await this.refreshOrders();
    this.busy.set(false);
  }

  async setQty(order: any, item: any, qty: number) {
    if (qty < 1 || qty > 99) return;
    this.error.set('');
    this.busy.set(true);
    try {
      await this.svc.updateOrderItem(order.id, item.id, qty);
      await this.refreshOrders();
    } catch (e: any) {
      this.error.set(e?.error?.error ?? 'No se pudo cambiar la cantidad.');
    } finally { this.busy.set(false); }
  }

  async submit(order: any) {
    this.feedback.unlock();
    this.error.set('');
    this.busy.set(true);
    try {
      const r: any = await this.svc.submitOrder(order.id);
      this.feedback.sent();
      // 5.31 #3: el primer pedido de la mesa espera que el mozo confirme.
      this.announce(r?.held ? 'Le avisamos al mozo. Cuando confirme que están en la mesa, tu pedido va a la cocina.' : 'Tu pedido se mandó a la cocina');
      this.draftId = null;
      this.confirmingId.set(null);
      await this.refreshOrders();
      await this.refreshBalance();
      await this.svc.refresh();
    } catch (e: any) {
      this.error.set(e?.error?.error ?? 'No se pudo confirmar el pedido.');
      await this.refreshOrders();
    } finally { this.busy.set(false); }
  }

  // "Ya pedimos todo" / "Confirmar y enviar mi pedido": por defecto manda
  // sólo lo mío; si el local eligió envío grupal, lo de toda la mesa.
  // Envío grupal: si alguien todavía está eligiendo, se pregunta qué hacer
  // (mandar lo que ya está, esperar, o que lo cierre el mozo).
  readonly groupAsk = signal(false);
  // Se recalcula con cada actualización de la mesa (si alguien termina, sale de la lista).
  missingNames(): string[] {
    return (this.orders()?.tableStatus ?? []).filter((p: any) => !p.isYou && p.state === 'choosing').map((p: any) => p.name);
  }
  async closeAll() {
    if (this.orders()?.sendScope === 'table') {
      if (this.missingNames().length) { this.groupAsk.set(true); return; }
      if (!confirm('¿Confirmamos y avisamos a cocina que ya terminamos de pedir?')) return;
    } else if (!confirm('¿Mandamos tu pedido a la cocina?')) return;
    await this.doCloseAll();
  }
  async askWaiterToClose() {
    this.groupAsk.set(false);
    try { await this.svc.callWaiter(); this.closeAllMsg.set('Le avisamos al mozo: él cierra el pedido de la mesa.'); }
    catch { this.error.set('No pudimos avisarle al mozo. Probá de nuevo o hacele señas.'); }
  }
  async doCloseAll() {
    this.feedback.unlock();
    this.groupAsk.set(false);
    this.closeAllMsg.set('');
    this.closingAll.set(true);
    try {
      const r = await this.svc.closeAllOrders();
      const held = r.held?.length ?? 0;
      if (r.submitted.length || held) { this.feedback.sent(); this.announce(held ? 'Le avisamos al mozo' : 'Tu pedido se mandó a la cocina'); }
      this.closeAllMsg.set(
        held ? '⏳ Le avisamos al mozo. Cuando confirme que están en la mesa, el pedido va a la cocina.'
          : r.submitted.length ? `Listo — se avisó a cocina (${r.submitted.length} pedido(s)).` : 'Ya estaba todo confirmado.'
      );
      // Un borrador vacío se saltea a propósito: no es un pedido que "no salió".
      const fallidos = (r.skipped ?? []).filter((x: any) => !/ningún ítem/i.test(x.reason || ''));
      if (fallidos.length) this.error.set(`No salió: ${fallidos.map((x: any) => x.participant || 'un pedido').join(', ')}. Pedile ayuda al mozo.`);
      await this.refreshOrders();
      await this.refreshBalance();
    } catch (e: any) {
      this.error.set(e?.error?.error ?? 'No se pudo avisar a cocina. Probá de nuevo.');
    } finally {
      this.closingAll.set(false);
    }
  }
}
