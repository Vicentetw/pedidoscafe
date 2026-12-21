import { GuestFeedback } from '../../core/guest-feedback';
import { Component, OnDestroy, OnInit, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TableSessionService } from '../../core/table-session';
import { OrderPanel } from './order-panel';
import { ScreenHelp } from '../../core/help/screen-help';
import { LoadingBarista } from '../../core/loading-barista/loading-barista';
import { label, PesosPipe } from '../../core/labels';

// Superficie del comensal DESDE LA MESA — /t/:token (el token del QR).
// 1) resuelve el QR  2) el comensal pone su nombre y se une  3) ve la
// sesión (quiénes están, modo de pedido) + el panel de pedido.
const BIG_TEXT_KEY = 'pc.big-text';
function readBigText() { try { return localStorage.getItem(BIG_TEXT_KEY) === '1'; } catch { return false; } }
function applyBigText(on: boolean) { document.documentElement.classList.toggle('big-text', on); }

@Component({
  selector: 'app-table-session',
  imports: [FormsModule, RouterLink, OrderPanel, LoadingBarista, ScreenHelp, PesosPipe],
  template: `
    <div class="wrap">
      @if (loading()) {
        <app-loading-barista />
      } @else if (error()) {
        <div class="center-msg">
          @if (inviteGone()) {
            <div class="closed-screen">
              <div class="closed-icon" aria-hidden="true">⌛</div>
              <h1>Esta invitación ya no sirve</h1>
              <p class="closed-text">{{ error() }}</p>
            </div>
          } @else if (stale()) {
            <!-- Mesa con la cuenta anterior abierta (2026-12-17): el mozo ya
                 recibió el aviso; el celular vuelve a probar solo. -->
            <div class="closed-screen" role="status">
              <div class="closed-icon" aria-hidden="true">🙋</div>
              <h1>Ya le avisamos al mozo</h1>
              @if (waitFull()) {
                <!-- Mesa llena (5.31 #1): el mozo suma un lugar y el celular entra solo. -->
                <p class="closed-text">La mesa está completa. El mozo te suma un lugar y enseguida podés pedir.</p>
              } @else {
                <p class="closed-text">Esta mesa todavía tiene abierta la cuenta anterior. El mozo la revisa y enseguida podés pedir.</p>
              }
              @if (staleGaveUp()) {
                <p class="muted small">Cuando el mozo te diga, tocá <strong>Probar de nuevo</strong>.</p>
              } @else {
                <p class="muted small">No hace falta que hagas nada: cuando esté lista, entrás solo.</p>
              }
              <button type="button" class="primary block again" [disabled]="busy()" (click)="retryStale()">
                {{ busy() ? 'Probando…' : '🔄 Probar de nuevo' }}
              </button>
            </div>
          } @else {
            <div class="card"><p>{{ error() }}</p></div>
          }
        </div>
      } @else if (idle()) {
        <!-- Acceso vencido por inactividad: para seguir pidiendo hay que volver
             a entrar (pedido del dueño 2026-12-06: que el que se fue no siga
             pidiendo a la mesa que dejó). Mirar y pagar no se frenan. -->
        <div class="closed-screen">
          <div class="closed-icon" aria-hidden="true">⏱️</div>
          <h1>Pasó un rato sin que uses la mesa</h1>
          <p class="closed-text">Para seguir pidiendo en {{ tableLabel() }}, volvé a entrar. Si te fuiste del local, ya no hace falta: tu pedido quedó en la cuenta de la mesa.</p>
          @if (movedTo()) {
            <p class="closed-text">Escaneá el <strong>código QR de la {{ movedTo() }}</strong>, que es tu mesa ahora.</p>
          } @else if (viaInvite()) {
            <p class="closed-text">Escaneá el <strong>código QR de la mesa</strong>.</p>
          } @else {
            <button type="button" class="primary block again" (click)="reenter()">Sigo en la mesa: volver a entrar</button>
          }
        </div>
      } @else if (closed(); as c) {
        <!-- La mesa se cerró (se pagó todo, la cerró el personal) o a esta
             persona la quitaron: este link ya no sirve para pedir. -->
        <div class="closed-screen">
          <div class="closed-icon" aria-hidden="true">{{ c.kind === 'paid' ? '✅' : c.kind === 'removed' ? '👋' : '🔒' }}</div>
          <h1>{{ c.kind === 'paid' ? '¡Mesa pagada, gracias!' : c.kind === 'removed' ? 'Ya no estás en esta mesa' : 'Esta mesa se cerró' }}</h1>
          <p class="closed-text">
            @if (c.kind === 'removed') {
              Alguien de la mesa te quitó de la lista. Si seguís acá, podés volver a sumarte.
            } @else {
              La cuenta de {{ tableLabel() }} ya está cerrada: <strong>este link ya no sirve para pedir.</strong>
            }
          </p>
          @if (closedOrders().length) {
            <div class="card closed-orders">
              <h3>Tus pedidos</h3>
              <ul>
                @for (o of closedOrders(); track o.public_id) {
                  <li><span>#{{ o.public_id.slice(-5) }}</span><strong>{{ orderLabel(o.status) }}</strong></li>
                }
              </ul>
              @if (stillCooking()) {
                <p class="muted small">Lo que está en cocina se sigue preparando: te lo traen igual.</p>
              }
            </div>
          }
          @if (movedTo() && c.kind !== 'removed') {
            <p class="closed-text">Para pedir de nuevo, escaneá el <strong>código QR de la {{ movedTo() }}</strong>: empieza una cuenta nueva.</p>
          } @else if (viaInvite() && c.kind !== 'removed') {
            <!-- Entró por un link de invitación: ese link era de esta cuenta y ya no sirve. -->
            <p class="closed-text">Para pedir de nuevo, escaneá el <strong>código QR de la mesa</strong>: empieza una cuenta nueva.</p>
          } @else {
            <button type="button" class="primary block again" (click)="startOver()">
              {{ c.kind === 'removed' ? 'Volver a sumarme' : 'Pedir de nuevo en esta mesa' }}
            </button>
            @if (c.kind !== 'removed') { <p class="muted small">Empieza una cuenta nueva.</p> }
          }
        </div>
      } @else if (!joined()) {
        <div class="join-screen">
          <p class="eyebrow">Estás en</p>
          <h1>{{ tableLabel() }}</h1>
          <p class="muted branch">{{ place().branch }}</p>

          @if (sessionClosedNote()) {
            <p class="muted small closed-note">La cuenta anterior de esta mesa ya se cerró. Tocá <strong>Empezar a pedir</strong>: empieza una cuenta nueva.</p>
          }
          <div class="card join-card">
            @if (!nameTaken()) {
              <!-- Sin escribir nada se entra igual (pedido del dueño 2026-12-07:
                   una señora de 84 años no quería escribir su nombre). El
                   botón va primero y no se abre el teclado solo. -->
              <button class="primary block start-btn" [disabled]="busy()" (click)="join()">
                {{ busy() ? 'Entrando…' : '👉 Empezar a pedir' }}
              </button>
              <label for="name" class="name-label">Tu nombre <span class="muted">(si querés, no hace falta)</span></label>
              <input id="name" [(ngModel)]="name" placeholder="Por ejemplo: Marta" (keyup.enter)="join()" autocomplete="given-name" />
              @if (othersPresent() > 0) {
                <p class="muted small">👋 Ya hay {{ othersPresent() }} persona(s) en esta mesa.</p>
              }
            } @else {
              <p>Ya hay alguien anotado como <strong>"{{ name }}"</strong> en esta mesa. ¿Sos vos?</p>
              <button class="primary block" [disabled]="busy()" (click)="join(true)">Sí, soy yo</button>
              <button class="block" [disabled]="busy()" (click)="nameTaken.set(false)">No, uso otro nombre</button>
            }
          </div>
        </div>
      } @else {
        <header class="top">
          <div>
            <h1>{{ tableLabel() }}</h1>
            <span class="muted">{{ place().branch }}</span>
          </div>
          <div class="top-actions">
            <app-screen-help id="cliente-mesa" />
            <button type="button" class="aa-btn" [class.on]="bigText()" [attr.aria-pressed]="bigText()" (click)="toggleBigText()"
              [title]="bigText() ? 'Letra normal' : 'Letra más grande'" [attr.aria-label]="bigText() ? 'Letra normal' : 'Letra más grande'">Aa</button>
            <button type="button" class="aa-btn" [class.on]="feedback.soundOn()" [attr.aria-pressed]="feedback.soundOn()" (click)="feedback.toggleSound()"
              [title]="feedback.soundOn() ? 'Apagar el sonido' : 'Prender el sonido'" [attr.aria-label]="feedback.soundOn() ? 'Apagar el sonido' : 'Prender el sonido'">{{ feedback.soundOn() ? '🔔' : '🔕' }}</button>
            <button class="invite-btn" [disabled]="sharing()" (click)="shareLink()">{{ shareCopied() ? '¡Copiado!' : '📤 Invitar' }}</button>
          </div>
        </header>

        @if (joinNotice(); as jn) {
          <div class="card join-notice" role="status">
            @if (joinReported()) {
              <p>👍 <strong>Listo, le avisamos al mozo.</strong> Él se ocupa.</p>
              <button type="button" class="block" (click)="joinNotice.set(null)">Cerrar</button>
            } @else {
              <p>👋 <strong>Se sumó {{ jn.name }} a la mesa.</strong></p>
              <div class="jn-actions">
                <button type="button" class="primary" (click)="joinNotice.set(null)">Ok</button>
                <button type="button" (click)="reportJoin()">No lo conozco</button>
              </div>
            }
          </div>
        }
        @if (renamedTo()) {
          <div class="card renamed" role="status">
            <p>Ya había alguien con ese nombre en la mesa, así que entraste como <strong>{{ renamedTo() }}</strong>.</p>
            <p class="muted small">Si sos vos desde otro teléfono o navegador, lo que pediste quedó en el otro: pedile ayuda al mozo.</p>
            <label for="newname">¿Querés otro nombre?</label>
            <div class="rename-row">
              <input id="newname" [(ngModel)]="newName" placeholder="Por ejemplo: Ana de rojo" (keyup.enter)="saveNewName()" />
              <button class="primary" [disabled]="renaming() || !newName.trim()" (click)="saveNewName()">Cambiar</button>
            </div>
            @if (renameError()) { <p class="err" role="alert">{{ renameError() }}</p> }
            <button type="button" class="link" (click)="renamedTo.set('')">Dejar {{ renamedTo() }}</button>
          </div>
        }
        @if (state()?.waiterCall) {
          <p class="call-done" role="status">🙋 <span><strong>Ya llamaste al mozo.</strong> Viene enseguida.</span></p>
        } @else {
          <button type="button" class="call-btn" [disabled]="calling()" (click)="callWaiter()">{{ calling() ? 'Llamando…' : '🙋 Llamar al mozo' }}</button>
        }
        @if (billShown(); as b) {
          @if (b.ackAt) {
            <p class="call-done" role="status">🧾 <span><strong>Ya vienen con la cuenta.</strong></span></p>
          } @else {
            <p class="call-done" role="status">🧾 <span><strong>Ya pediste la cuenta.</strong> En un momento te atienden.</span></p>
          }
        } @else if (state()?.session?.status !== 'PAID' && +(state()?.session?.total ?? 0) > 0) {
          <button type="button" class="call-btn" [disabled]="billing()" (click)="requestBill()">{{ billing() ? 'Pidiendo…' : '🧾 Pedir la cuenta' }}</button>
          @if (billWait()) { <p class="muted" role="status">Hace un momento pidieron la cuenta. En un ratito podés volver a pedirla.</p> }
        }
        @if (billError()) { <p class="err" role="alert">{{ billError() }}</p> }
        @if (state()?.session?.status === 'PAID') {
          <p class="paid-note" role="status">✅ <span><strong>Ya está todo pagado.</strong> Si quieren algo más, pídanlo acá: se suma a la cuenta de la mesa.</span></p>
        }
        @if (callError()) { <p class="err" role="alert">{{ callError() }}</p> }
        @if (shareError()) { <p class="err" role="alert">{{ shareError() }}</p> }
        @if (movedTo()) {
          <p class="moved-note" role="status">🔀 Pasaron tu mesa a la <strong>{{ movedTo() }}</strong>. Seguís con la misma cuenta y tus pedidos.</p>
        }

        <app-order-panel [tenantSlug]="tenantSlug()" [branchCode]="branchCode()" />

        <details class="card mesa-card">
          <summary>👥 La mesa: {{ state()?.participants?.length || 0 }} persona(s)@if (state()?.allowIndividualPayment) { · {{ state()?.session?.orderMode === 'INDIVIDUAL' ? 'cada uno lo suyo' : 'un pedido para la mesa' }} }</summary>
          <p class="muted small">
            Para que alguien pida y pague <strong>por su cuenta</strong>, tiene que entrar
            desde SU PROPIO celular con el link de la mesa (botón <strong>📤 Invitar</strong> de arriba).
          </p>
          <ul class="people">
            @for (p of state()?.participants; track p.id) {
              <li>
                <span class="avatar">{{ initial(p.name) }}</span>
                <span class="pname">{{ p.name }} @if (p.isYou) { <span class="badge badge-primary">vos</span> }</span>
                @if (!p.isYou) {
                  <button class="link small-link" [disabled]="removing() === p.id" (click)="removePerson(p)">quitar</button>
                }
              </li>
            }
          </ul>
          <details class="note-add">
            <summary class="muted small">¿Alguien sin celular en la mesa? Anotalo acá</summary>
            <p class="muted small">
              Esto sólo anota el nombre para la cuenta — esa persona no va a poder pedir ni
              pagar sola; alguien más de la mesa tiene que hacerlo por ella.
            </p>
            <div class="row">
              <input [(ngModel)]="extraName" placeholder="Nombre" (keyup.enter)="addPerson()" />
              <button (click)="addPerson()" [disabled]="!extraName.trim()">Anotar</button>
            </div>
          </details>
          @if (actionError()) { <p class="err">{{ actionError() }}</p> }
          @if (state()?.allowIndividualPayment) {
            <div class="mode">
              <h3>Modo de pedido</h3>
              <div class="segmented">
                <button [class.active]="state()?.session?.orderMode === 'INDIVIDUAL'" (click)="setMode('INDIVIDUAL')">Cada uno lo suyo</button>
                <button [class.active]="state()?.session?.orderMode === 'GROUP'" (click)="setMode('GROUP')">Un pedido para la mesa</button>
              </div>
              @if (state()?.session?.orderMode === 'INDIVIDUAL') {
                <p class="muted small">Cada persona pide y paga SÓLO lo que agregó desde su propio celular (con este link).</p>
              } @else {
                <p class="muted small">Se arma un único pedido para toda la mesa; cualquiera puede pagar el total o dividirlo.</p>
              }
            </div>
          }
        </details>


        <p class="muted small footer-link">
          <a class="link" routerLink="/m/{{ tenantSlug() }}/{{ branchCode() }}">Ver el menú completo</a>
        </p>

        <!-- Aviso al entrar a una mesa donde ya hay gente: qué va a pasar -->
        @if (welcome(); as w) {
          <div class="sheet-backdrop" (click)="closeWelcome()"></div>
          <div class="welcome-sheet" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
            <h2 id="welcome-title">👥 Ya hay gente en esta mesa</h2>
            <p>Están: <strong>{{ w.others.join(', ') }}</strong>.</p>
            @if (w.orders > 0) {
              <p>Ya pidieron <strong>{{ w.orders }} pedido(s)</strong> por <strong>{{ w.total | pesos }}</strong>.
                Esos son de ellos: en <strong>Mis pedidos</strong> vas a ver sólo lo tuyo.</p>
            }
            <ul>
              <li>Pidan juntos: lo que cada uno confirma va a cocina y se suma a la <strong>cuenta de la mesa</strong>.</li>
              @if (w.canPayOwn) {
                <li>Al pagar, cada uno puede pagar <strong>su parte</strong> o la <strong>mesa entera</strong>.</li>
              } @else {
                <li>Al pagar, cualquiera puede pagar la <strong>mesa entera</strong>.</li>
              }
            </ul>
            <button type="button" class="primary block ok" (click)="closeWelcome()">Entendido</button>
          </div>
        }
      }
    </div>
  `,
  styles: [`
    .wrap { max-width: 480px; margin: 0 auto; padding: var(--space-4); padding-bottom: calc(var(--space-6) + env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: var(--space-4); min-height: 100dvh; }
    .center-msg { display: grid; place-items: center; flex: 1; }

    .join-screen { text-align: center; padding-top: 8vh; }
    .eyebrow { margin: 0; font-size: .85rem; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; }
    .join-screen h1 { margin: 2px 0 0; }
    .branch { margin: 0 0 var(--space-5); }
    .join-card { text-align: left; max-width: 360px; margin: 0 auto; }
    .start-btn { min-height: 64px; font-size: 1.3rem; font-weight: 700; margin-bottom: var(--space-4); }
    .name-label { display: block; font-size: 1.05rem; margin-bottom: 6px; }
    .join-card input { min-height: 52px; font-size: 1.15rem; }
    .closed-note { max-width: 360px; margin: 0 auto var(--space-3); text-align: center; }

    .top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .top-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
    .top { flex-wrap: wrap; }
    .aa-btn { min-height: 44px; min-width: 44px; padding: 0 10px; font-weight: 800; font-size: 1.1rem; font-family: Georgia, serif; flex-shrink: 0; }
    .aa-btn.on { background: var(--primary); color: var(--primary-contrast); border-color: transparent; }
    .invite-btn { min-height: 44px; font-size: 1rem; background: var(--primary-soft); border-color: transparent; color: var(--primary-hover); font-weight: 600; flex-shrink: 0; }
    .mesa-card > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; font-weight: 600; font-size: 1.05rem; }
    .mesa-card[open] > summary { margin-bottom: var(--space-2); }
    .top h1 { margin-bottom: 0; white-space: nowrap; }
    /* Con letra extra grande los botones pasan abajo del número de mesa. */
    :host-context(html.big-text) .top { flex-wrap: wrap; }

    .card { display: flex; flex-direction: column; gap: var(--space-2); }
    label { margin-top: 0; }

    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .row input { flex: 1; min-width: 140px; }
    .small { font-size: .95rem; margin: 0; }
    .block { width: 100%; }


    .note-add { margin-top: var(--space-2); }
    .note-add summary { cursor: pointer; }
    .note-add p { margin: 8px 0; }

    .people { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }
    .people li { display: flex; align-items: center; gap: 10px; }
    .pname { flex: 1; min-width: 0; }
    .avatar {
      display: inline-flex; align-items: center; justify-content: center;
      width: 30px; height: 30px; border-radius: 50%;
      background: var(--primary-soft); color: var(--primary-hover);
      font-weight: 700; font-size: .8rem; flex-shrink: 0;
    }
    .small-link { font-size: .9rem; flex-shrink: 0; min-height: 44px; min-width: 44px; padding: 0 10px; }
    .err { color: var(--danger); font-size: .95rem; margin: 4px 0 0; }

    .segmented { display: flex; gap: 4px; background: var(--surface-2); padding: 4px; border-radius: var(--radius-sm); }
    .segmented button { flex: 1; border: none; background: transparent; box-shadow: none; font-size: .95rem; padding: 0.55rem 0.5rem; min-height: 44px; }
    .segmented button.active { background: var(--surface); box-shadow: var(--shadow-1); font-weight: 600; color: var(--primary-hover); }

    .mode { margin-top: var(--space-3); display: flex; flex-direction: column; gap: var(--space-2); }
    .footer-link { text-align: center; margin: 0; }

    .closed-screen { text-align: center; padding-top: 6vh; display: flex; flex-direction: column; gap: var(--space-3); }
    .closed-icon { font-size: 3rem; line-height: 1; }
    .closed-screen h1 { margin: 0; font-size: 1.6rem; }
    .closed-text { margin: 0; font-size: 1.1rem; line-height: 1.5; }
    .paid-note { display: flex; align-items: center; gap: 10px; background: var(--success-soft, var(--surface-2)); padding: 12px 14px; border-radius: var(--radius-sm); font-size: 1.05rem; margin: 0 0 var(--space-3); }
    .join-notice { margin: 0 0 var(--space-3); font-size: 1.1rem; }
    .jn-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .jn-actions button { flex: 1; min-height: 52px; font-size: 1.05rem; }
    .renamed { margin: 0 0 var(--space-3); font-size: 1.05rem; }
    .renamed label { display: block; font-weight: 600; margin: 8px 0 4px; }
    .rename-row { display: flex; gap: 8px; }
    .rename-row input { flex: 1; min-width: 0; font-size: 1.05rem; }
    .call-btn { width: 100%; min-height: 56px; font-size: 1.2rem; font-weight: 700; margin: 0 0 var(--space-3); }
    .call-done { display: flex; align-items: center; gap: 10px; background: var(--success-soft, var(--surface-2)); color: var(--text); padding: 12px 14px; border-radius: var(--radius-sm); font-size: 1.1rem; margin: 0 0 var(--space-3); }
    .moved-note { background: var(--primary-soft, var(--surface-2)); padding: 10px 12px; border-radius: var(--radius-sm); font-size: 1.05rem; margin: 0 0 var(--space-3); }
    .closed-orders { text-align: left; }
    .closed-orders h3 { margin: 0; }
    .closed-orders ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; font-size: 1.05rem; }
    .closed-orders li { display: flex; justify-content: space-between; gap: 8px; }
    .again { min-height: 52px; font-size: 1.1rem; }

    .sheet-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 100; }
    .welcome-sheet {
      position: fixed; left: 50%; transform: translateX(-50%); bottom: 0; z-index: 101;
      width: min(560px, 100%); max-height: 85dvh; overflow-y: auto;
      background: var(--surface); color: var(--text); border-radius: 18px 18px 0 0;
      padding: 20px 20px calc(18px + env(safe-area-inset-bottom)); box-shadow: 0 -6px 24px rgba(0,0,0,.25);
      font-size: 1.1rem; line-height: 1.55;
    }
    .welcome-sheet h2 { margin: 0 0 10px; font-size: 1.3rem; }
    .welcome-sheet p { margin: 0 0 10px; }
    .welcome-sheet ul { margin: 0; padding-left: 1.3rem; display: flex; flex-direction: column; gap: 8px; }
    .welcome-sheet .ok { margin-top: 18px; min-height: 52px; font-size: 1.1rem; }
  `],
})
export class TableSession implements OnInit, OnDestroy {
  readonly feedback = inject(GuestFeedback); // 🔔 sonido al agregar y al mandar (apagado por defecto)
  private readonly svc = inject(TableSessionService);
  private readonly route = inject(ActivatedRoute);

  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly joined = signal(false);
  readonly othersPresent = signal(0);
  readonly nameTaken = signal(false);
  // «Se sumó Juan a la mesa» (5.14).
  readonly joinNotice = signal<{ id: string; name: string } | null>(null);
  readonly joinReported = signal(false);
  async reportJoin() {
    const n = this.joinNotice();
    if (!n) return;
    try { await this.svc.reportUnknown(n.id); this.joinReported.set(true); }
    catch (e: any) {
      if (e?.error?.code === 'SESSION_CLOSED') this.handleGone(e);
      else if (e?.status === 404) this.joinNotice.set(null); // ya no está en la mesa
      else this.actionError.set('No pudimos avisarle al mozo. Probá de nuevo o hacele señas.');
    }
  }
  // "Ana 2": aviso con cambio rápido de nombre.
  readonly renamedTo = signal('');
  newName = '';
  readonly renameError = signal('');
  readonly renaming = signal(false);
  async saveNewName() {
    const n = this.newName.trim();
    if (!n) return;
    this.renaming.set(true);
    this.renameError.set('');
    try { await this.svc.renameSelf(n); this.renamedTo.set(''); }
    catch (e: any) {
      if (e?.error?.code === 'SESSION_CLOSED') this.handleGone(e);
      else this.renameError.set(e?.error?.error ?? 'No se pudo cambiar el nombre. Probá de nuevo.');
    }
    finally { this.renaming.set(false); }
  }
  readonly place = signal<{ table: string; branch: string }>({ table: '', branch: '' });
  // "Cambiar de mesa": el mozo pasó la cuenta a otra mesa. El link/QR con el
  // que entró es el de la mesa vieja, así que para volver a entrar hay que
  // escanear el de la nueva (con el viejo caería en la cuenta de otro grupo).
  private readonly urlTableCode = signal('');
  readonly movedTo = signal<string | null>(null);
  private readonly trackMove = effect(() => {
    const t = this.state()?.table;
    if (t && this.urlTableCode() && t.code !== this.urlTableCode()) this.movedTo.set(t.name || `Mesa ${t.code}`);
  });
  tableLabel() { return this.movedTo() ?? this.place().table; }
  readonly tenantSlug = signal('');
  readonly branchCode = signal('');
  readonly state = this.svc.state;
  readonly removing = signal<string | null>(null);
  // Distinto de `error` (que decide qué PANTALLA mostrar, antes de unirse):
  // este es un error de una acción DENTRO de la mesa ya unida — si
  // reusara `error`, el @if/@else if de arriba taparía toda la vista de
  // la mesa apenas fallara sacar a alguien.
  readonly actionError = signal('');
  readonly shareCopied = signal(false);
  readonly inviteGone = signal(false);
  readonly idle = this.svc.idle;
  /** Volver a entrar tras la inactividad: pantalla del nombre con su nombre puesto ("sí, soy yo"). */
  async reenter() {
    this.closeStream();
    this.name = this.svc.idleName || this.name;
    this.svc.idle.set(false);
    this.sessionClosedNote.set(false);
    this.nameTaken.set(false);
    this.joined.set(false);
    // Con su nombre de antes entra directo como la misma persona (mismo
    // criterio que "sí, soy yo"); sin nombre, queda en la pantalla del nombre.
    if (this.name.trim()) await this.join(true);
  }
  viaInvite() { return this.qrToken.startsWith('i:'); }
  // "🙋 Llamar al mozo" (pedido del dueño 2026-12-07, personas mayores):
  // un toque y en Salón aparece "Mesa 5 te llama". Mientras está pendiente,
  // el botón se cambia por "Ya llamaste al mozo" (lo ven todos en la mesa).
  readonly calling = signal(false);
  readonly callError = signal('');
  async callWaiter() {
    this.calling.set(true);
    this.callError.set('');
    try { await this.svc.callWaiter(); }
    catch (e: any) {
      if (e?.error?.code === 'SESSION_CLOSED') this.handleGone(e);
      else this.callError.set(e?.error?.error ?? 'No se pudo llamar al mozo. Probá de nuevo o hacele señas.');
    } finally { this.calling.set(false); }
  }

  // «🧾 Pedir la cuenta» (2026-12-10): aviso al personal, como el llamado
  // pero propio. No cobra nada: pagar sigue siendo "Pagar". Si recién la
  // pidieron (espera de 1 minuto) se avisa sin mostrarlo como error.
  // Atendida hace más de 5 minutos y nadie vino: vuelve el botón para pedirla de nuevo.
  billShown() {
    const b = this.state()?.billRequest;
    if (!b || this.state()?.session?.status === 'PAID') return null;
    if (b.ackAt && Date.now() - new Date(b.ackAt).getTime() > 5 * 60 * 1000) return null;
    return b;
  }
  readonly billing = signal(false);
  readonly billError = signal('');
  readonly billWait = signal(false);
  async requestBill() {
    this.billing.set(true);
    this.billError.set('');
    this.billWait.set(false);
    try {
      const r = await this.svc.requestBill();
      this.billWait.set(r.cooldown);
    } catch (e: any) {
      if (e?.error?.code === 'SESSION_CLOSED') this.handleGone(e);
      else this.billError.set('No pudimos pedir la cuenta. Probá de nuevo o hacele señas al mozo.');
    } finally { this.billing.set(false); }
  }

  // Letra extra grande ("Aa", pedido del dueño 2026-12-07, personas mayores):
  // agranda la base de rem de toda la página. Queda guardado en el celular.
  readonly bigText = signal(readBigText());
  toggleBigText() {
    const on = !this.bigText();
    this.bigText.set(on);
    try { localStorage.setItem(BIG_TEXT_KEY, on ? '1' : '0'); } catch { /* sin almacenamiento */ }
    applyBigText(on);
  }

  readonly sharing = signal(false);
  readonly shareError = signal('');
  readonly sessionClosedNote = signal(false);
  // Aviso "ya hay gente en esta mesa" (pedido del dueño 2026-12-06: quien
  // entra después no sabía que otro ya había pedido). Una vez por persona.
  // Mesa cerrada mientras la persona la tenía abierta (pedido del dueño
  // 2026-12-06: "una vez que se paga o se cierra, que esos links sean
  // inválidos y avise"). El token sigue sirviendo para LEER (el backend
  // sólo rechaza escrituras en una mesa terminal), así se ve cómo van los
  // pedidos que siguen en cocina.
  readonly closed = signal<{ kind: 'paid' | 'closed' | 'removed' } | null>(null);
  readonly closedOrders = signal<any[]>([]);
  readonly welcome = signal<{ others: string[]; orders: number; total: string; currency: string; canPayOwn: boolean } | null>(null);

  name = '';
  extraName = '';
  private qrToken = '';
  private closeStream: () => void = () => {};

  initial(name: string) { return (name || '?').trim().charAt(0).toUpperCase(); }

  async ngOnInit() {
    applyBigText(this.bigText());
    const invite = this.route.snapshot.paramMap.get('invite');
    this.qrToken = invite ? `i:${invite}` : (this.route.snapshot.paramMap.get('token') || '');
    try {
      const r = await this.svc.resolveQr(this.qrToken);
      this.place.set({ table: r.table.name || `Mesa ${r.table.code}`, branch: r.branch.name });
      this.urlTableCode.set(r.table.code);
      this.tenantSlug.set(r.tenant.slug);
      this.branchCode.set(r.branch.code);
      // ¿ya hay un token guardado PARA ESTA MESA (de una visita anterior,
      // aunque haya cerrado la app)? Si sigue vigente, recupera el mismo
      // participante en vez de sumar uno nuevo.
      const stored = this.svc.loadStoredToken(this.qrToken);
      if (stored) {
        let closedNow = false;
        const s = await this.svc.refresh().catch((e: any) => {
          if (e?.error?.code === 'SESSION_CLOSED') closedNow = true;
          return null;
        });
        if (s) { this.joined.set(true); this.subscribe(); this.maybeWelcome(); }
        else if (closedNow) {
          // Volvió a una mesa que ya se cerró (p. ej. de pagar con Mercado
          // Pago): mismo aviso que en vivo. refresh() ya borró el token
          // guardado; se usa sólo en memoria para leer cómo quedó.
          this.svc.token.set(stored);
          await this.showClosed();
        }
      }
    } catch (e: any) {
      this.error.set(e?.error?.error ?? 'Este código no es válido. Pedile al personal uno actualizado.');
      if (['INVITE_EXPIRED', 'INVITE_CLOSED', 'INVITE_INVALID'].includes(e?.error?.code)) this.inviteGone.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  ngOnDestroy() { this.stopStaleRetry(); this.closeStream(); applyBigText(false); } // las otras pantallas siguen con su letra

  // Cuenta anterior abierta: reintenta sola cada 10 s (hasta 15 min) hasta
  // que el mozo la resuelva. El aviso al mozo suena una sola vez (backend).
  readonly stale = signal(false);
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private staleSince = 0;
  readonly staleGaveUp = signal(false);
  private armStaleRetry() {
    if (!this.staleSince) this.staleSince = Date.now();
    if (this.staleTimer) clearTimeout(this.staleTimer);
    if (Date.now() - this.staleSince > 15 * 60 * 1000) { this.staleGaveUp.set(true); return; }
    this.staleTimer = setTimeout(() => { if (!this.busy()) this.join(); else this.armStaleRetry(); }, 10000);
  }
  private stopStaleRetry() {
    if (this.staleTimer) { clearTimeout(this.staleTimer); this.staleTimer = null; }
    this.staleSince = 0;
    this.staleGaveUp.set(false);
  }
  // Mesa llena (5.31 #1): misma espera que la cuenta colgada, otro texto.
  readonly waitFull = signal(false);
  retryStale() { this.staleSince = Date.now(); this.staleGaveUp.set(false); this.join(); }

  async join(claim = false) {
    this.busy.set(true);
    if (!this.stale()) this.error.set(''); // reintento: el cartel queda quieto
    try {
      const res = await this.svc.startSession(this.qrToken, this.name.trim(), undefined, claim);
      this.othersPresent.set(res.othersPresent);
      // Otro celular con un nombre que ya estaba: entró como "Ana 2" (5.15).
      if (res.renamed) { this.renamedTo.set(res.participant.displayName); this.newName = ''; }
      this.stopStaleRetry();
      if (this.stale()) { this.stale.set(false); this.error.set(''); }
      this.joined.set(true);
      this.subscribe();
      this.maybeWelcome();
    } catch (e: any) {
      // Esperando al mozo: un corte de red o un error del servidor no saca
      // de la espera (se vuelve a probar); sólo una respuesta clara sí.
      const st = e?.status ?? 0;
      const waitCode = ['SESSION_STALE', 'TABLE_FULL'].includes(e?.error?.code);
      if (this.stale() && !waitCode && (st === 0 || st === 429 || st >= 500)) {
        this.armStaleRetry();
        return;
      }
      if (!waitCode && this.stale()) {
        this.stopStaleRetry(); this.stale.set(false); this.error.set('');
      }
      if (e?.error?.code === 'NAME_TAKEN') {
        this.nameTaken.set(true);
      } else if (waitCode) {
        this.waitFull.set(e.error.code === 'TABLE_FULL');
        this.stale.set(true);
        this.error.set(e.error.error);
        this.armStaleRetry();
      } else if (['INVITE_EXPIRED', 'INVITE_CLOSED', 'INVITE_INVALID'].includes(e?.error?.code)) {
        this.inviteGone.set(true);
        this.error.set(e.error.error);
      } else {
        this.error.set(e?.error?.error ?? 'No pudimos abrir la mesa. Probá de nuevo.');
      }
    } finally {
      this.busy.set(false);
    }
  }

  private welcomeKey() {
    const st = this.state();
    return st ? `pc.mesa-aviso:${st.session.id}:${st.you}` : '';
  }

  private async maybeWelcome() {
    const st = this.state();
    if (!st) return;
    const others = (st.participants ?? []).filter((p) => !p.isYou).map((p) => p.name);
    if (!others.length) return;
    try { if (localStorage.getItem(this.welcomeKey())) return; } catch { /* sin storage: se muestra igual */ }
    let orders = 0;
    let cents = 0;
    let currency = st.session.currency || 'ARS';
    try {
      const r = await this.svc.myOrders();
      for (const o of r.othersSummary ?? []) {
        orders += Number(o.orderCount || 0);
        cents += Math.round(Number(o.total || 0) * 100);
      }
      currency = r.currency || currency;
    } catch { /* sin el detalle igual se avisa quiénes están */ }
    this.welcome.set({
      others, orders, total: (cents / 100).toFixed(2), currency,
      canPayOwn: !!st.allowIndividualPayment,
    });
  }

  closeWelcome() {
    try { localStorage.setItem(this.welcomeKey(), '1'); } catch { /* nada */ }
    this.welcome.set(null);
  }

  private subscribe() {
    this.closeStream = this.svc.openStream((type, data) => this.onLive(type, data));
  }

  private onLive(type: string, data?: any) {
    if (this.closed()) { if (type.startsWith('order_')) this.loadClosedOrders(); return; }
    // «Se sumó Juan a la mesa» (5.14), con «No lo conozco» por si no es del grupo.
    if (type === 'participant_joined' && data?.notice && data.participantPublicId) {
      const me = this.state()?.participants?.find((p: any) => p.isYou)?.id;
      if (data.participantPublicId !== me) { this.joinNotice.set({ id: data.participantPublicId, name: data.displayName || 'Alguien' }); this.joinReported.set(false); }
    }
    // Si la persona del aviso ya no está (la sacaron o se fue), el aviso se va.
    if (type === 'participant_left' && this.joinNotice() && !this.joinReported()) {
      this.svc.refresh().then((st: any) => {
        const jn = this.joinNotice();
        if (jn && !(st?.participants ?? []).some((p: any) => p.id === jn.id)) this.joinNotice.set(null);
      }).catch((e: any) => this.handleGone(e));
      return;
    }
    if (type === 'session_closed') { this.showClosed(); return; }
    this.svc.refresh().catch((e: any) => this.handleGone(e));
  }

  /** La mesa ya no acepta a esta persona: cerrada (SESSION_CLOSED) o la quitaron (401). */
  private handleGone(e: any) {
    if (e?.error?.code === 'SESSION_CLOSED') this.showClosed();
    else if (e?.status === 401) { this.closeStream(); this.closed.set({ kind: 'removed' }); }
  }

  private async showClosed() {
    if (this.closed()) return;
    this.welcome.set(null);
    let paid = false;
    try {
      const b: any = await this.svc.balance();
      paid = Number(b?.total ?? 0) > 0 && Number(b?.remaining ?? 0) === 0;
    } catch { /* sin saldo: se avisa como cerrada */ }
    this.closed.set({ kind: paid ? 'paid' : 'closed' });
    await this.loadClosedOrders();
  }

  private async loadClosedOrders() {
    try {
      const r = await this.svc.myOrders();
      this.closedOrders.set((r.mine ?? []).filter((o: any) => !['DRAFT', 'CANCELLED', 'HELD'].includes(o.status)));
    } catch { /* sin pedidos para mostrar */ }
  }

  orderLabel(s: string) { return label('order', s); }
  stillCooking() { return this.closedOrders().some((o) => ['CONFIRMED', 'QUEUED', 'PREPARING', 'READY'].includes(o.status)); }

  /** "Pedir de nuevo": olvida la cuenta cerrada y vuelve a la pantalla del nombre (cuenta nueva). */
  startOver() {
    this.sessionClosedNote.set(this.closed()?.kind !== 'removed');
    this.closeStream();
    this.svc.clear();
    this.closed.set(null);
    this.closedOrders.set([]);
    this.joined.set(false);
    this.nameTaken.set(false);
  }

  // Comparte un link que vale SÓLO para la mesa de hoy y vence (pedido del
  // dueño 2026-12-06): antes se compartía el QR fijo, que servía para
  // entrar a esa mesa cualquier otro día.
  async shareLink() {
    if (this.sharing()) return;
    this.shareError.set('');
    this.sharing.set(true);
    let inv: { token: string; expiresAt: string };
    try {
      inv = await this.svc.createInvite();
    } catch (e: any) {
      this.shareError.set(e?.error?.error ?? 'No se pudo armar la invitación. Probá de nuevo.');
      this.sharing.set(false);
      return;
    }
    this.sharing.set(false);
    const url = `${location.origin}/i/${inv.token}`;
    const until = new Date(inv.expiresAt).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    const text = `Sumate a la mesa ${this.tableLabel()} en ${this.place().branch} (vale hasta las ${until} o hasta que se cierre la mesa): ${url}`;
    if (navigator.share) {
      try { await navigator.share({ title: 'Sumate a la mesa', text, url }); return; } catch { /* el usuario canceló, seguimos con copiar */ }
    }
    try {
      await navigator.clipboard?.writeText(url);
      this.shareCopied.set(true);
      setTimeout(() => this.shareCopied.set(false), 2500);
    } catch { /* nada más que hacer sin permiso de portapapeles */ }
  }

  async addPerson() {
    const n = this.extraName.trim();
    if (!n) return;
    this.extraName = '';
    this.actionError.set('');
    await this.svc.addParticipant(n).catch((e: any) => this.actionError.set(e?.error?.error ?? 'No se pudo anotar. Probá de nuevo.'));
  }

  async removePerson(p: { id: string; name: string }) {
    if (!confirm(`¿Sacar a ${p.name} de la mesa?`)) return;
    this.actionError.set('');
    this.removing.set(p.id);
    try {
      await this.svc.removeParticipant(p.id);
    } catch (e: any) {
      this.actionError.set(e?.error?.error ?? 'No se pudo sacar de la mesa.');
    } finally {
      this.removing.set(null);
    }
  }

  async setMode(m: 'INDIVIDUAL' | 'GROUP') {
    await this.svc.setOrderMode(m).catch(() => {});
  }
}
