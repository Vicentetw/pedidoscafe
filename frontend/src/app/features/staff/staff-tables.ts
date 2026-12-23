import * as QRCode from 'qrcode';
import { PesosPipe, parseServerDate } from '../../core/labels';
import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { SessionOrderDetail } from '../shared/session-order-detail';
import { LiveEvents, debounced } from '../../core/live-events';
import { TableOrderComposer } from './table-order-composer';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';

interface Branch { id: number; name: string; }
interface Table { id: number; code: string; name: string | null; zone: string | null; current_session_id: number | null; }
interface OpenSession {
  id: number; public_id: string; table_code: string; status: string;
  order_mode: string; participant_count: number; opened_at: string;
  stale?: boolean; idleMinutes?: number; // "mesa colgada" (backend: tables.housekeeping.js)
  waiter_call?: { at: string; by: string | null; newGuest?: boolean; full?: boolean } | null; // "🙋 Llamar al mozo" (backend: waiterCalls.js)
  bill_request?: { at: string; by: string | null; ackAt: string | null } | null; // «🧾 Pedir la cuenta» (backend: billRequests.js)
  ready_count?: number; // «🍽️ N listos» sin entregar
  kitchen_count?: number; // «🍳 N en cocina»: mandados, todavía no listos
  draft_count?: number; // «✏️ N sin mandar»: no entran en el cobro
  total_amount?: string; paid_amount?: string;
  held_count?: number; // primer pedido por QR esperando que el mozo confirme (5.31 #3)
  held?: { participant: string | null; name: string; items: { qty: number; name: string }[] }[]; // qué pidió cada uno
  held_kind?: 'open' | 'person'; // primer pedido de la mesa, o alguien que se sumó después
  joined_tables?: { id: number; code: string }[]; // mesas juntadas a esta cuenta («Mesa 3 + 4»)
  people_max?: number; // tope por QR: lo habilitado hoy o los «Lugares» de la mesa (5.31 #1)
  table_id?: number;
  waiter_name?: string | null; // mozo de la mesa: el que la abrió o el primero que la atendió
}

const VIEW_KEY = 'pc.salon.view';
function readView(): 'cards' | 'list' { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'cards'; } catch { return 'cards'; } }
interface TableCard {
  key: string; code: string; zone: string | null; table: Table | null; session: OpenSession | null;
  state: string; icon: string; label: string; rank: number;
}
const byCode = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true });
// Un solo color por mesa: el de lo más urgente (orden de docs/DISENO_MESAS.md).
function cardFor(code: string, zone: string | null, t: Table | null, s: OpenSession | null): TableCard {
  const key = s ? `s${s.id}` : `t${t?.id}`;
  const base = { key, code, zone, table: t, session: s };
  if (!s) return { ...base, state: 'free', icon: '', label: 'libre', rank: 10 };
  if (s.held_count) return { ...base, state: 'call', icon: '🙋', label: s.held_kind === 'person' ? '¿Es de la mesa?' : '¿Están sentados?', rank: 0 };
  if (s.waiter_call) return { ...base, state: 'call', icon: '🙋', label: s.waiter_call.newGuest ? 'Quiere entrar' : 'Te llama', rank: 1 };
  if (s.stale) return { ...base, state: 'stale', icon: '⚠', label: 'Colgada', rank: 2 };
  if (s.bill_request && !s.bill_request.ackAt) return { ...base, state: 'bill', icon: '🧾', label: 'Pide la cuenta', rank: 3 };
  if (s.ready_count) return { ...base, state: 'ready', icon: '🍽️', label: `${s.ready_count} ${+s.ready_count === 1 ? 'listo' : 'listos'}`, rank: 4 };
  if (s.status === 'PAID') return { ...base, state: 'paid', icon: '✅', label: 'Pagado', rank: 7 };
  return { ...base, state: 'busy', icon: '👥', label: STATUS_LABEL[s.status] ?? 'Ocupada', rank: 8 };
}

const STATUS_LABEL: Record<string, string> = { OPEN: 'Abierta', ORDERING: 'Pidiendo', SERVING: 'Sirviendo', BILL_REQUESTED: 'Pide la cuenta', PARTIALLY_PAID: 'Pago parcial', PAID: 'Saldada' };

// Salón: mesas abiertas + qué pidió cada uno. Antes esta pantalla era un
// placeholder literal de la Fase 3 ("se implementa en la Fase 3") — el
// mozo no tenía ninguna forma real de ver el salón ni lo que se pidió en
// cada mesa (bug real encontrado en la aceptación).
@Component({
  selector: 'app-staff-tables',
  imports: [ScreenHelp, FormsModule, RouterLink, NgTemplateOutlet, PesosPipe, SessionOrderDetail, TableOrderComposer],
  template: `
    <div class="head">
      <h1>Salón</h1>
      @if (live.connected()) { <span class="live" title="Se actualiza sola">● en vivo</span> }
      <app-screen-help id="staff-mesas" />
    </div>
    @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
    @if (okMsg()) { <p class="ok" role="status">{{ okMsg() }}</p> }

    @if (branches().length > 1) {
      <div class="card">
        <label>Sucursal</label>
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </div>
    }

    <div class="card">
      <div class="head">
        <h3>{{ view() === 'cards' ? 'Mesas' : 'Mesas abiertas' }}</h3>
        @if (canOpen()) { <button class="primary" (click)="togglePicker()">{{ picking() ? 'Cancelar' : '+ Abrir mesa' }}</button> }
      </div>
      @if (picking()) {
        <div class="picker">
          <p class="muted small">Elegí la mesa. Queda abierta y podés cargar el pedido enseguida.</p>
          <div class="free">
            @for (t of freeTables(); track t.id) {
              <button [disabled]="busy()" (click)="openTable(t)">{{ t.code }}</button>
            } @empty { <p class="muted small">No hay mesas libres.</p> }
          </div>
        </div>
      }
      @for (s of confirming(); track s.id) {
        <!-- Primer pedido por QR (5.31 #3): el pedido no va a cocina hasta que el mozo confirma. -->
        <div class="calling held" role="alert">
          @if (s.held_kind === 'person') {
            <span>🙋 <strong>Mesa {{ s.table_code }}: se sumó alguien nuevo y pidió.</strong> ¿Es de la mesa? Hasta que confirmes, no va a la cocina.</span>
          } @else {
            <span>🙋 <strong>Mesa {{ s.table_code }}: primer pedido por QR.</strong> ¿Hay clientes sentados en la mesa? Hasta que confirmes, no va a la cocina.</span>
          }
          <!-- Qué pidió cada uno: para ver de un vistazo si tiene sentido con lo que hay en la mesa. -->
          <ul class="held-list">
            @for (h of s.held ?? []; track $index) {
              <li><strong>{{ h.name }}:</strong> @for (it of h.items; track $index) { {{ it.qty }}× {{ it.name }}@if (!$last) {, } }
                @if (s.held_kind === 'person' && h.participant && canMove()) {
                  <button class="link danger" [disabled]="deciding() === s.id" (click)="rejectPerson(s, h.participant!, h.name)">❌ No es de la mesa</button>
                }
              </li>
            }
          </ul>
          @if (canMove()) {
            <div class="row">
              <button class="primary" [disabled]="deciding() === s.id" (click)="decideOpening(s, 'accept')">{{ s.held_kind === 'person' ? '✅ Son de la mesa' : '✅ Sí, están' }}</button>
              @if (s.held_kind !== 'person') {
                <button [disabled]="deciding() === s.id" (click)="decideOpening(s, 'reject')">❌ No hay nadie</button>
              }
            </div>
          }
        </div>
      }
      @for (s of calling(); track s.id) {
        <div class="calling" role="alert">
          @if (s.waiter_call?.full) {
            <span>🙋 <strong>Mesa {{ s.table_code }} completa ({{ s.participant_count }} de {{ s.people_max }}): alguien quiere sumarse</strong> · hace {{ callMinutes(s) }}</span>
            @if (canMove()) { <button class="primary" (click)="addSeat(s)">+ Sumar 1 lugar</button> }
            <button (click)="attendCall(s)">Ya voy</button>
          } @else if (s.waiter_call?.newGuest) {
            <span>🙋 <strong>Mesa {{ s.table_code }}: alguien nuevo quiere entrar</strong> · la cuenta anterior sigue abierta · hace {{ callMinutes(s) }}</span>
            <button class="primary" (click)="openFromCall(s)">👉 Ver la mesa</button>
          } @else {
            <span>🙋 <strong>Mesa {{ s.table_code }} te llama</strong>@if (s.waiter_call?.by) { · {{ s.waiter_call?.by }} } · hace {{ callMinutes(s) }}</span>
            <button class="primary" (click)="attendCall(s)">Ya voy</button>
          }
        </div>
      }
      <div class="views" role="group" aria-label="Cómo ver las mesas">
        <button [attr.aria-pressed]="view() === 'cards'" [class.on]="view() === 'cards'" (click)="setView('cards')">▦ Tarjetas</button>
        <button [attr.aria-pressed]="view() === 'list'" [class.on]="view() === 'list'" (click)="setView('list')">☰ Lista</button>
      </div>

      @if (view() === 'cards') {
        <!-- Salón en tarjetas (2026-12-17, docs/DISENO_MESAS.md): todas las mesas,
             lo que necesita algo arriba, el resto por zona. -->
        @if (urgent().length) {
          <h4 class="zone">Necesitan algo</h4>
          <div class="tgrid">
            @for (c of urgent(); track c.key) { <ng-container *ngTemplateOutlet="cardTpl; context: { $implicit: c }" /> }
          </div>
        }
        @for (z of zones(); track z.name) {
          <h4 class="zone">{{ z.name }}</h4>
          <div class="tgrid">
            @for (c of z.cards; track c.key) { <ng-container *ngTemplateOutlet="cardTpl; context: { $implicit: c }" /> }
          </div>
        } @empty {
          @if (tablesError()) {
            <p class="err">No se pudo cargar la lista de mesas. <button class="link" (click)="refreshTables()">Probar de nuevo</button></p>
          } @else if (!urgent().length) { <p class="muted">Todavía no hay mesas cargadas. Se agregan en <strong>Mesas y QR</strong>.</p> }
        }
        @if (selectedCard(); as s) {
          <div class="tpanel" id="mesa-panel">
            <div class="tpanel-head">
              <h3>Mesa {{ tableLabel(s) }} · {{ s.participant_count }} persona(s) · {{ s.waiter_name ? 'mozo ' + s.waiter_name : 'sin mozo' }}</h3>
              <button (click)="selected.set(null)" aria-label="Cerrar el detalle">✕</button>
            </div>
            <ng-container *ngTemplateOutlet="detailTpl; context: { $implicit: s }" />
          </div>
        }
        <details class="legend">
          <summary>¿Qué significan los colores?</summary>
          <p><span class="lg st-call">🙋</span> te llama o alguien quiere entrar · <span class="lg st-stale">⚠</span> cuenta colgada · <span class="lg st-bill">🧾</span> pide la cuenta · <span class="lg st-ready">🍽️</span> listo para llevar · <span class="lg st-paid">✅</span> pagada, falta liberar · <span class="lg st-busy">👥</span> ocupada · <span class="lg st-free">libre</span></p>
        </details>
      } @else {
      <ul class="sessions">
        @for (s of sessions(); track s.id) {
          <li [id]="'mesa-' + s.id">
            <button class="srow" [class.sel]="selected()?.id === s.id" (click)="select(s)">
              <span>@if (s.ready_count) { <span class="badge badge-success">🍽️ {{ s.ready_count }} {{ +s.ready_count === 1 ? 'listo' : 'listos' }}</span> }@if (s.waiter_call) { <span class="badge badge-warning">🙋 Te llama</span> }@if (s.bill_request; as br) { <span class="badge" [class.badge-warning]="!br.ackAt">{{ br.ackAt ? '🧾 Cuenta en camino' : '🧾 Pide la cuenta' }}</span> }<strong>Mesa {{ s.table_code }}</strong> · {{ statusLabel(s.status) }} · {{ s.participant_count }} persona(s) · {{ s.waiter_name ? 'Mozo: ' + s.waiter_name : 'sin mozo' }}
                @if (s.status === 'PAID') { <span class="badge badge-success">✅ Pagado</span> }
                @if (s.kitchen_count) { <span class="badge">🍳 {{ s.kitchen_count }} en cocina</span> }
                @if (s.draft_count) { <span class="badge badge-warning">✏️ {{ s.draft_count }} sin mandar</span> }
                @if (isStale(s)) { <span class="badge badge-warning">⏱ hace {{ openMinutes(s) }} min</span> }
                @if (s.stale) { <span class="badge badge-danger" title="Tiene saldo sin cobrar y nadie la movió hace rato. Nadie nuevo puede sumarse por QR hasta que la revises.">⚠ Cuenta colgada · sin movimiento hace {{ idleLabel(s) }}</span> }
              </span>
              <span class="chev">{{ selected()?.id === s.id ? '▲' : '▼' }}</span>
            </button>
            @if (selected()?.id === s.id) {
              <ng-container *ngTemplateOutlet="detailTpl; context: { $implicit: s }" />
            }
          </li>
        } @empty { <li class="muted">Ninguna mesa abierta.</li> }
      </ul>
      }
    </div>

    <ng-template #cardTpl let-c>
      <div class="tcard" [class]="'tcard st-' + c.state" [class.sel]="c.session && selected()?.id === c.session.id">
        @if (c.session) {
          <button class="tmain" (click)="pickCard(c)" [attr.aria-label]="'Mesa ' + c.code + ': ' + c.label">
            <span class="tcode">{{ c.code }}</span>
            <span class="tstate">{{ c.icon }} {{ c.label }}</span>
            @if (pendLine(c.session); as pl) { <span class="tpend">{{ pl }}</span> }
            <span class="tsub">👥 {{ c.session.participant_count }}@if (c.session.people_max) { de {{ c.session.people_max }} }@if (c.session.waiter_name) { · {{ c.session.waiter_name }} }</span>
          </button>
        } @else if (confirmOpen() === c.table?.id) {
          <div class="tmain tconfirm">
            <span class="tcode">{{ c.code }}</span>
            <span class="tsub">¿Abrir esta mesa?</span>
            <span class="tbtns">
              <button class="primary" [disabled]="busy()" (click)="openTable(c.table)">Sí</button>
              <button (click)="confirmOpen.set(null)">No</button>
            </span>
          </div>
        } @else {
          <button class="tmain" [disabled]="!canOpen()" (click)="confirmOpen.set(c.table?.id ?? null)" [attr.aria-label]="'Mesa ' + c.code + ': libre'">
            <span class="tcode">{{ c.code }}</span>
            <span class="tstate">libre</span>
            @if (canOpen()) { <span class="tsub">+ Abrir</span> }
          </button>
        }
      </div>
    </ng-template>

    <ng-template #detailTpl let-s>
<div class="detail">
                <!-- Resumen (2026-12-17): lo que falta cobrar, grande, y lo que falta entregar. -->
                <div class="sum">
                  @if (owe(s) > 0) {
                    <p class="owe">Falta cobrar <strong>{{ owe(s) | pesos }}</strong></p>
                  } @else if (+(s.total_amount ?? 0) > 0) {
                    <p class="owe ok">✅ Todo pagado</p>
                  } @else {
                    <p class="owe none">Todavía no pidieron nada</p>
                  }
                  @if (s.kitchen_count || s.ready_count || s.draft_count) {
                    <p class="pend">
                      @if (s.kitchen_count) { <span>🍳 {{ s.kitchen_count }} en cocina</span> }
                      @if (s.ready_count) { <span>🍽️ {{ s.ready_count }} {{ +s.ready_count === 1 ? 'listo para llevar' : 'listos para llevar' }}</span> }
                      @if (s.draft_count) { <span class="warn">✏️ {{ s.draft_count }} sin mandar</span> }
                    </p>
                  }
                  <!-- Tope de personas por QR (5.31 #1). -->
                  <p class="people">
                    <span>👥 {{ s.participant_count }} de {{ s.people_max ?? '?' }} personas</span>
                    @if (canMove()) {
                      <button (click)="addSeat(s)">+ Sumar 1 lugar</button>
                      <button class="link" (click)="peopleEdit.set(peopleEdit() === s.id ? null : s.id); peopleVal = s.people_max ?? s.participant_count">Personas para hoy…</button>
                    }
                  </p>
                  @if (peopleEdit() === s.id) {
                    <p class="people-edit">
                      <label>Personas para hoy <input type="number" min="1" max="99" inputmode="numeric" [(ngModel)]="peopleVal" /></label>
                      <button class="primary" (click)="savePeople(s, peopleVal)">Guardar</button>
                      <span class="muted small">Vale hasta que se libere la mesa. Después vuelve a sus lugares de siempre.</span>
                    </p>
                  }
                  @if (s.draft_count) {
                    <p class="draft-help">✏️ <strong>{{ +s.draft_count === 1 ? 'Hay un pedido sin mandar a la cocina' : 'Hay ' + s.draft_count + ' pedidos sin mandar a la cocina' }}:</strong> no se prepara y no entra en el cobro. Mandalo desde <strong>Qué pidió cada uno</strong> (abajo), o borralo si ya no lo quieren.</p>
                  }
                </div>
                @if (s.status === 'PAID') {
                  <p class="paid-help">✅ <span><strong>Ya está todo pagado.</strong> Si siguen sentados, pueden pedir algo más (se suma a la cuenta). Cuando se vayan, tocá <strong>Liberar mesa</strong>.@if (s.kitchen_count || s.ready_count) { <br />Ojo: todavía falta entregarles lo de la cocina. }</span></p>
                }
                @if (s.stale || s.waiter_call?.newGuest) {
                  <!-- Cuenta colgada (2026-12-17): el mozo elige primero quién está sentado. -->
                  <div class="stale-help">
                    @if (s.stale) {
                      <p>⚠ Esta mesa tiene saldo sin cobrar y no tuvo movimiento hace {{ idleLabel(s) }}.
                        Mientras siga así, si alguien escanea el QR <strong>no entra</strong> a esta cuenta.</p>
                    }
                    @if (s.waiter_call?.newGuest) { <p><strong>🙋 Alguien está esperando para entrar por QR.</strong> No entra hasta que elijas.</p> }
                    <p><strong>¿Quién está sentado ahora?</strong></p>
                    <div class="stale-choice">
                      <button class="primary" (click)="reactivate(s)">👥 Los mismos, siguen consumiendo</button>
                      <button (click)="staleNew.set(staleNew() === s.id ? null : s.id)">🆕 Gente nueva (o no hay nadie)</button>
                    </div>
                    @if (staleNew() === s.id) {
                      <p class="stale-next">Primero cerrá la cuenta anterior, así los nuevos empiezan una cuenta limpia:</p>
                      <ul class="stale-next">
                        <li><strong>Si la pagaron:</strong> cargá el pago en <strong>💳 Cobrar en Caja</strong> y después tocá <strong>✅ Liberar mesa</strong>.</li>
                        <li><strong>Si se fueron sin pagar o era una prueba:</strong> {{ canForceClose() ? 'tocá Cierre forzado (abajo).' : 'pedile al encargado el Cierre forzado.' }}</li>
                      </ul>
                      <p class="stale-next">Cuando la liberás o la cerrás, el celular del cliente nuevo entra solo a una cuenta nueva.</p>
                    }
                  </div>
                }
                <div class="row main-actions">
                  @if (canOrder()) {
                    <button class="primary" (click)="compose(s, null)">+ Nuevo pedido</button>
                  }
                  @if (canCharge() && owe(s) > 0) {
                    <a class="cash-link" [routerLink]="['/staff/caja']" [queryParams]="{ branchId: branchId(), sessionId: s.id }">💳 Cobrar en Caja</a>
                  }
                  @if (s.status === 'PAID') {
                    <button class="primary" (click)="close(s)">✅ Liberar mesa</button>
                  }
                </div>
                <details class="fold" [open]="openWho(s)">
                  <summary>📋 Qué pidió cada uno</summary>
                  <app-session-order-detail [sessionId]="s.id" [allowCompose]="canOrder()" (continueDraft)="compose(s, $event)" (changed)="loadSessions()" />
                </details>
                <details class="fold">
                  <summary>⋯ Más opciones (QR, cambiar de mesa, cerrar)</summary>
                  <div class="row">
                    <button (click)="showQr(s)">📱 Mostrar QR de la mesa</button>
                    @if (canCharge() && owe(s) <= 0) {
                      <a class="cash-link" [routerLink]="['/staff/caja']" [queryParams]="{ branchId: branchId(), sessionId: s.id }">💳 Ver pagos en Caja</a>
                    }
                    @if (canMove()) { <button (click)="toggleMove(s)">{{ moving() === s.id ? 'No cambiar' : '🔀 Cambiar de mesa' }}</button> }
                    @if (canMove()) { <button (click)="toggleJoin(s)">{{ joining() === s.id ? 'No juntar' : '🔗 Juntar con mesa…' }}</button> }
                    @for (j of s.joined_tables ?? []; track j.id) {
                      @if (canMove()) { <button [disabled]="busy()" (click)="unjoin(s, j)">✂️ Separar la {{ j.code }}</button> }
                    }
                    @if (s.status !== 'PAID') { <button (click)="close(s)">Cerrar mesa</button> }
                    @if (canForceClose()) { <button class="danger" (click)="forceClose(s)">Cierre forzado</button> }
                  </div>
                </details>
                @if (qr(); as q) {
                  @if (q.sessionId === s.id) {
                    <div class="qr-show">
                      @if (q.img) { <img [src]="q.img" [attr.alt]="'QR de la mesa ' + q.code" width="280" height="280" /> }
                      <p>Mesa {{ q.code }} · que el cliente lo escanee</p>
                      @if (q.mode === 'show') { <button (click)="rotateQr(s)" [disabled]="q.busy">Cambiar QR</button> }
                      <button (click)="qr.set(null)">Cerrar</button>
                      @if (q.error) { <p class="err">{{ q.error }}</p> }
                    </div>
                  }
                }
                @if (joining() === s.id) {
                  <!-- Juntar mesas (2026-12-21): el QR de la otra mesa entra a esta cuenta y los lugares se suman. -->
                  <div class="picker move">
                    <p class="small">¿Con qué mesa se juntan? Su QR entra a <strong>esta misma cuenta</strong> y los lugares se suman. Al liberar la mesa, se liberan las dos.</p>
                    <div class="free">
                      @for (t of freeTables(); track t.id) {
                        <button [disabled]="busy()" (click)="joinWith(s, t)">{{ t.code }}</button>
                      } @empty { <p class="muted small">No hay mesas libres.</p> }
                    </div>
                  </div>
                }
                @if (moving() === s.id) {
                  <div class="picker move">
                    <p class="small">¿A qué mesa se pasan? Se lleva <strong>todo</strong>: lo que pidieron, lo que pagaron y las personas. Los celulares siguen andando y la Mesa {{ s.table_code }} queda libre.</p>
                    <div class="free">
                      @for (t of freeTables(); track t.id) {
                        <button [disabled]="busy()" (click)="moveTo(s, t)">{{ t.code }}</button>
                      } @empty { <p class="muted small">No hay mesas libres.</p> }
                    </div>
                  </div>
                }
              </div>
    </ng-template>

    @if (composing(); as c) {
      <app-table-order-composer [sessionId]="c.sessionId" [branchId]="branchId()!" [tableCode]="c.tableCode" [draftId]="c.draftId"
        (sent)="composed(c.tableCode)" (close)="composing.set(null)" />
    }
  `,
  styles: [`
    .qr-show { text-align: center; padding: 12px; margin: 8px 0; background: #fff; color: #111; border-radius: var(--radius-sm); }
    .qr-show img { width: min(280px, 80vw); height: auto; }
    .qr-show p { font-size: 1.1rem; font-weight: 700; }
    .qr-show button { margin: 4px; min-height: 48px; }
    .card { margin-bottom: var(--space-4); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .live { color: var(--success); font-size: .85rem; font-weight: 600; }
    .ok { color: var(--success); font-weight: 600; }
    .calling { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin: 0 0 8px; padding: 10px 12px; border-radius: var(--radius-sm); background: var(--warning-soft, var(--surface-2)); border: 2px solid var(--warning, var(--primary)); font-size: 1.05rem; }
    .paid-help { display: flex; gap: 8px; align-items: flex-start; background: var(--success-soft, var(--surface-2)); padding: 10px 12px; border-radius: var(--radius-sm); margin: 0 0 10px; }
    .calling button { min-height: 48px; min-width: 110px; font-size: 1.05rem; }
    .free { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 8px; margin: 8px 0; }
    .free button { min-height: 56px; font-size: 1.1rem; font-weight: 700; }
    .move { margin-top: var(--space-2); padding: 10px; border-radius: var(--radius-sm); background: var(--surface-2); }
    .move p { margin: 0 0 4px; font-size: .95rem; }
    .new-order { min-height: 52px; margin-bottom: var(--space-3); font-size: 1.05rem; }
    .err { color: var(--danger); }
    .stale-help { background: var(--danger-soft); color: var(--danger); padding: 8px 10px; border-radius: var(--radius-2, 8px); font-size: .95rem; margin: 0 0 8px; }
    .stale-help p { margin: 0 0 6px; }
    .stale-choice { display: flex; flex-direction: column; gap: 8px; margin: 6px 0; }
    .stale-choice button { min-height: 48px; font-size: 1rem; font-weight: 600; }
    .stale-next { color: var(--text); margin: 6px 0 0; padding-left: 18px; }
    p.stale-next { padding-left: 0; }
    .views { display: inline-flex; gap: 0; margin: 4px 0 10px; border: 1px solid var(--border-strong); border-radius: var(--radius-pill); overflow: hidden; }
    .views button { border: 0; border-radius: 0; min-height: 44px; padding: 0 16px; font-size: 1rem; }
    .views button.on { background: var(--primary); color: var(--primary-contrast); font-weight: 700; }
    .zone { margin: 12px 0 6px; font-size: .95rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
    .tgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(108px, 1fr)); gap: 8px; }
    .tcard { border-radius: var(--radius-sm); border: 2px solid var(--border); background: var(--surface-2); }
    .tcard.sel { outline: 3px solid var(--primary); outline-offset: 1px; }
    .tmain { width: 100%; min-height: 96px; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 2px; padding: 8px 10px; background: none; border: 0; text-align: left; }
    .tcode { font-size: 1.5rem; font-weight: 800; line-height: 1.1; }
    .tstate { font-size: 1rem; font-weight: 700; }
    .tsub { font-size: .92rem; color: var(--muted); }
    .tconfirm { cursor: default; }
    .tbtns { display: flex; gap: 6px; width: 100%; }
    .tbtns button { flex: 1; min-height: 40px; padding: 0 6px; }
    .st-call { border-color: #f08a24; background: rgba(240,138,36,.18); }
    .st-call .tstate { color: #f5a04a; }
    .st-stale { border-color: var(--danger); background: var(--danger-soft); }
    .st-stale .tstate { color: var(--danger); }
    .st-bill { border-color: #a678e0; background: rgba(166,120,224,.16); }
    .st-bill .tstate { color: #b993ea; }
    .st-ready { border-color: var(--success); background: rgba(80,180,110,.18); }
    .st-ready .tstate { color: var(--success); }
    .st-paid { border-color: rgba(80,180,110,.45); }
    .st-busy { border-color: #c9a46a; }
    .st-free { border-style: dashed; background: transparent; }
    .st-free .tstate { color: var(--muted); font-weight: 600; }
    @media (prefers-reduced-motion: no-preference) { .st-call { animation: pc-pulse 1.6s ease-in-out infinite; } }
    @keyframes pc-pulse { 50% { box-shadow: 0 0 0 4px rgba(240,138,36,.25); } }
    .tpanel { margin-top: 14px; border: 2px solid var(--primary); border-radius: var(--radius-sm); padding: 8px 10px; background: var(--surface); }
    .tpanel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .tpanel-head h3 { margin: 0; font-size: 1.1rem; }
    .tpanel-head button { min-width: 44px; }
    .legend { margin-top: 14px; font-size: .95rem; }
    .legend summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; }
    .lg { display: inline-block; padding: 0 6px; border-radius: 6px; border: 2px solid var(--border); }
    .sessions { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .srow {
      width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 8px;
      padding: 10px 12px; border-radius: var(--radius-sm); background: var(--surface-2); border: 1px solid transparent;
      text-align: left; font-size: .92rem;
    }
    .srow.sel { border-color: var(--primary); }
    .srow > span:first-child { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; }
    .srow .badge { white-space: normal; text-align: left; }
    .chev { color: var(--muted); font-size: .75rem; }
    .detail { padding: var(--space-3) 8px 4px; }
    .sum { margin: 0 0 10px; }
    .owe { font-size: 1.35rem; margin: 0 0 4px; }
    .owe strong { font-size: 1.6rem; }
    .owe.ok { color: var(--success); font-weight: 700; }
    .owe.none { color: var(--muted); font-size: 1.05rem; }
    .pend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 0 0 6px; font-size: 1.05rem; }
    .pend .warn { color: var(--warning, #f5a04a); font-weight: 700; }
    .draft-help { background: var(--warning-soft, var(--surface-2)); padding: 10px 12px; border-radius: var(--radius-sm); margin: 6px 0; }
    .main-actions { margin: 0 0 10px; }
    .calling.held { flex-direction: column; align-items: stretch; }
    .held-list { margin: 4px 0; padding-left: 18px; font-size: 1.05rem; }
    .held-list li { margin: 4px 0; }
    .link.danger { color: var(--danger); margin-left: 8px; min-height: 40px; }
    .people, .people-edit { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 6px 0; font-size: 1.05rem; }
    .people button { min-height: 44px; }
    .people-edit input { width: 80px; font-size: 1.1rem; min-height: 44px; }
    .fold { margin: 8px 0; border-top: 1px solid var(--border); padding-top: 8px; }
    .fold > summary { cursor: pointer; font-size: 1.05rem; font-weight: 600; padding: 6px 0; }
    .tpend { font-size: .92rem; font-weight: 600; color: var(--warning, #f5a04a); }
    .row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: var(--space-2); }
    .cash-link {
      display: inline-flex; align-items: center; gap: 4px; text-decoration: none;
      background: var(--primary); color: var(--primary-contrast); font-weight: 600;
      border-radius: var(--radius-sm); padding: 0.6rem 1.1rem; box-shadow: var(--shadow-1);
    }
    .cash-link:hover { background: var(--primary-hover); }
  `],
})
export class StaffTables implements OnInit, OnDestroy {
  // «📱 Mostrar QR» (2026-12-11): el mozo muestra el QR de la mesa en su celular.
  // Si el local eligió que lo muestra el mozo (tables.qr_mode = 'show'), puede cambiarlo.
  readonly qr = signal<{ sessionId: number; code: string; img: string | null; mode: string; busy?: boolean; error?: string } | null>(null);
  showQr(s: OpenSession) {
    if (!s.table_id) return;
    this.api.get<{ code: string; qr_token: string | null; mode: string }>(`/api/tables/${s.table_id}/qr`).subscribe({
      next: (r) => {
        this.qr.set({ sessionId: s.id, code: r.code, img: null, mode: r.mode });
        if (r.qr_token) QRCode.toDataURL(`${location.origin}/t/${r.qr_token}`, { width: 560, margin: 1 }).then((img: string) => { const c = this.qr(); if (c?.sessionId === s.id) this.qr.set({ ...c, img }); });
      },
      error: () => this.qr.set({ sessionId: s.id, code: s.table_code, img: null, mode: 'print', error: 'No se pudo cargar el QR.' }),
    });
  }
  rotateQr(s: OpenSession) {
    if (!s.table_id || !confirm('¿Cambiar el QR? El anterior deja de servir (también uno impreso).')) return;
    const c = this.qr(); if (c) this.qr.set({ ...c, busy: true });
    this.api.post(`/api/tables/${s.table_id}/qr/rotate`, {}).subscribe({
      next: () => this.showQr(s),
      error: (e) => { const x = this.qr(); if (x) this.qr.set({ ...x, busy: false, error: e?.error?.error ?? 'No se pudo cambiar.' }); },
    });
  }

  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly sessions = signal<OpenSession[]>([]);
  readonly selected = signal<OpenSession | null>(null);
  readonly error = signal('');

  readonly live = inject(LiveEvents);
  readonly okMsg = signal('');
  readonly busy = signal(false);
  readonly picking = signal(false);
  readonly freeTables = signal<Table[]>([]);
  // Salón en tarjetas (2026-12-17): todas las mesas de la sucursal, también libres.
  readonly allTables = signal<Table[]>([]);
  readonly view = signal<'cards' | 'list'>(readView());
  readonly confirmOpen = signal<number | null>(null);
  setView(v: 'cards' | 'list') {
    this.view.set(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* sin almacenamiento */ }
    if (v === 'cards' && !this.tablesLoadedFor) this.loadAllTables();
  }
  private readonly cards = computed(() => {
    // Ocupada o libre sale SÓLO de las cuentas abiertas (s.table_id), que se
    // recargan con cada cambio; la lista de mesas puede estar un poco vieja
    // (p. ej. recién cambiada de mesa) y no debe duplicar una tarjeta.
    const byTable = new Map(this.sessions().filter((s) => s.table_id != null).map((s) => [s.table_id!, s]));
    // Juntar mesas: la mesa juntada muestra «🔗 con 3» y abre la cuenta de la 3.
    const byJoined = new Map<number, OpenSession>();
    for (const s of this.sessions()) for (const j of s.joined_tables ?? []) byJoined.set(j.id, s);
    const out: TableCard[] = [];
    const seen = new Set<number>();
    for (const t of this.allTables()) {
      const s = byTable.get(t.id) ?? null;
      if (s) seen.add(s.id);
      const js = !s ? byJoined.get(t.id) : undefined;
      if (js) {
        out.push({ ...cardFor(t.code, t.zone, t, js), key: `j${t.id}`, state: 'busy', icon: '🔗', label: `con la ${js.table_code}`, rank: 9 });
        continue;
      }
      const c = cardFor(t.code, t.zone, t, s);
      out.push(s?.joined_tables?.length ? { ...c, code: this.tableLabel(s) } : c);
    }
    // Mesas abiertas cuya mesa no vino en la lista (por las dudas): igual se ven.
    for (const s of this.sessions()) if (!seen.has(s.id)) out.push(cardFor(s.table_code, null, null, s));
    return out;
  });
  readonly urgent = computed(() => this.cards().filter((c) => c.rank <= 4).sort((a, b) => a.rank - b.rank || byCode(a.code, b.code)));
  readonly zones = computed(() => {
    const rest = this.cards().filter((c) => c.rank > 4);
    const anyZone = rest.some((c) => c.zone);
    const m = new Map<string, TableCard[]>();
    for (const c of rest) {
      const z = c.zone || (anyZone ? 'Sin zona' : 'Mesas');
      if (!m.has(z)) m.set(z, []);
      m.get(z)!.push(c);
    }
    return [...m.entries()].map(([name, cards]) => ({ name, cards: cards.sort((a, b) => byCode(a.code, b.code)) }));
  });
  readonly selectedCard = computed(() => this.selected());
  pickCard(c: TableCard) {
    if (!c.session) return;
    this.confirmOpen.set(null);
    this.select(c.session);
    if (this.selected()) setTimeout(() => document.getElementById('mesa-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  /** Mesa (sesión) que se está por cambiar de lugar: muestra las mesas libres. */
  readonly moving = signal<number | null>(null);
  readonly composing = signal<{ sessionId: number; tableCode: string; draftId: number | null } | null>(null);

  canOpen() { return this.currentUser.hasPermission('tables:open_session') && this.currentUser.hasPermission('orders:create'); }
  canOrder() { return this.currentUser.hasPermission('orders:create'); }
  canMove() { return this.currentUser.hasPermission('tables:open_session'); }
  canForceClose() { return this.currentUser.hasPermission('tables:force_close'); }
  canCharge() { return this.currentUser.hasPermission('payments:charge'); }
  statusLabel(s: string) { return STATUS_LABEL[s] ?? s; }
  private staleMinutes = 120;
  isStale(s: OpenSession) { return this.openMinutes(s) >= this.staleMinutes; }
  idleLabel(s: OpenSession) {
    const m = s.idleMinutes ?? 0;
    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  }
  reactivate(s: OpenSession) {
    this.api.post(`/api/tables/sessions/${s.id}/reactivate`, {}).subscribe({
      next: () => this.loadSessions(),
      error: (e) => this.fail(e, 'No se pudo reactivar la mesa.'),
    });
  }
  // "🙋 Llamar al mozo": las mesas que llaman van arriba de todo, con "Ya voy".
  calling() { return this.sessions().filter((s) => !!s.waiter_call); }
  confirming() { return this.sessions().filter((s) => !!s.held_count); }
  // «Primer pedido por QR» (5.31 #3): confirmar manda el pedido a la cocina;
  // rechazar lo cancela y cierra la mesa (los celulares de esa mesa quedan afuera).
  readonly deciding = signal<number | null>(null);
  rejectPerson(s: OpenSession, participant: string, name: string) {
    if (!confirm(`¿${name} no es de la mesa ${s.table_code}? Se cancela lo que pidió y queda afuera de la mesa.`)) return;
    this.postOpening(s, { decision: 'reject', participant });
  }
  decideOpening(s: OpenSession, decision: 'accept' | 'reject') {
    if (decision === 'reject' && !confirm(`¿Seguro que no hay nadie en la mesa ${s.table_code}? Se cancela el pedido y se cierra la mesa.`)) return;
    // «Son de la mesa»: sólo las personas que se ven en pantalla.
    const seen = (s.held ?? []).map((h) => h.participant).filter((p): p is string => !!p);
    this.postOpening(s, decision === 'accept' && s.held_kind === 'person' ? { decision, participants: seen } : { decision });
  }
  private postOpening(s: OpenSession, body: { decision: 'accept' | 'reject'; participant?: string; participants?: string[] }) {
    this.deciding.set(s.id);
    this.api.post<{ skipped?: { reason: string }[] }>(`/api/tables/sessions/${s.id}/qr-opening`, body).subscribe({
      next: (r) => {
        this.deciding.set(null);
        if (r?.skipped?.length) this.error.set(`Algo no salió: ${r.skipped.map((x) => x.reason).join(' · ')}`);
        this.loadSessions();
      },
      error: (e) => { this.deciding.set(null); this.fail(e, 'No se pudo guardar. Probá de nuevo.'); this.loadSessions(); },
    });
  }
  callMinutes(s: OpenSession) {
    const m = Math.max(0, Math.floor((Date.now() - new Date(s.waiter_call!.at).getTime()) / 60000));
    return m < 1 ? 'un momento' : `${m} min`;
  }
  readonly staleNew = signal<number | null>(null);
  openFromCall(s: OpenSession) {
    this.selected.set(s);
    setTimeout(() => document.getElementById(this.view() === 'cards' ? 'mesa-panel' : 'mesa-' + s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  // «+ Sumar 1 lugar» / «Personas para hoy» (5.31 #1): sólo para esta cuenta.
  readonly peopleEdit = signal<number | null>(null);
  peopleVal = 0;
  addSeat(s: OpenSession) { this.putPeople(s, { add: 1 }); }
  savePeople(s: OpenSession, n: number) {
    const v = Math.round(+n);
    if (!(v >= 1 && v <= 99)) { this.fail(null, 'Poné un número de 1 a 99.'); return; }
    this.putPeople(s, { maxPeople: v });
  }
  private putPeople(s: OpenSession, body: { add: 1 } | { maxPeople: number }) {
    this.api.put(`/api/tables/sessions/${s.id}/people`, body).subscribe({
      next: () => { this.peopleEdit.set(null); this.loadSessions(); },
      error: (e) => this.fail(e, 'No se pudo cambiar la cantidad de personas.'),
    });
  }
  attendCall(s: OpenSession) {
    this.api.post(`/api/tables/sessions/${s.id}/waiter-call/clear`, {}).subscribe({
      next: () => this.loadSessions(),
      error: (e) => this.fail(e, 'No se pudo marcar el llamado como atendido.'),
    });
  }
  openMinutes(s: OpenSession) { return Math.floor((Date.now() - parseServerDate(s.opened_at).getTime()) / 60000); }

  private poll?: ReturnType<typeof setInterval>;
  // En vivo: cualquier cambio de mesas, pedidos o pagos refresca la lista
  // (y el detalle abierto se refresca solo, ver session-order-detail).
  private readonly reloadSoon = debounced(() => this.loadSessions());
  private readonly offLive = this.live.on(() => this.reloadSoon());

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private openOnLoad: number | null = null;
  ngOnInit() {
    // Llegó desde el aviso «alguien quiere entrar» (?sesion=ID), aunque ya estuviera en Salón.
    // Si la mesa es de otra sucursal, cambia a esa. Después se limpia la URL
    // (si no, un segundo aviso de la misma mesa no la volvía a abrir).
    this.route.queryParamMap.subscribe((m) => {
      const id = Number(m.get('sesion'));
      if (!id) return;
      const br = Number(m.get('sucursal'));
      this.router.navigate([], { relativeTo: this.route, queryParams: { sesion: null, sucursal: null }, queryParamsHandling: 'merge', replaceUrl: true });
      const hit = this.sessions().find((x) => x.id === id);
      if (hit) { this.openFromCall(hit); return; }
      this.openOnLoad = id;
      if (br && br !== this.branchId()) this.pickBranch(br); else this.loadSessions();
    });
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.currentUser); if (id) this.pickBranch(id); },
      error: (e) => this.fail(e, 'No se pudieron cargar las sucursales.'),
    });
    this.poll = setInterval(() => { if (this.branchId()) this.loadSessions(); }, 30000); // respaldo si el canal en vivo se corta
  }
  ngOnDestroy() { clearInterval(this.poll); this.offLive(); }
  private fail(e: any, m: string) { this.error.set(e?.error?.error ?? m); }

  pickBranch(id: number) {
    rememberBranch(this.currentUser, id);
    this.branchId.set(id);
    this.selected.set(null);
    this.allTables.set([]);
    this.tablesLoadedFor = null;
    this.staleNew.set(null);
    this.loadSessions();
    this.api.get<{ data: Record<string, unknown> }>(`/api/platform/settings?branchId=${id}`).subscribe({
      next: (r) => { const v = r.data['orders.abandon_timeout_minutes']; this.staleMinutes = typeof v === 'number' ? v : 120; },
      error: () => { this.staleMinutes = 120; }, // el mozo puede no tener settings:view — degrada a default, no rompe
    });
  }

  loadSessions() {
    if (!this.branchId()) return;
    const b = this.branchId();
    this.api.get<{ data: OpenSession[] }>(`/api/tables/sessions/open?branchId=${this.branchId()}`).subscribe({
      next: (r) => {
        if (this.branchId() !== b) return; // respuesta de la sucursal anterior
        this.sessions.set(r.data);
        if (this.view() === 'cards' && !this.tablesLoadedFor) this.loadAllTables();
        // la mesa abierta en pantalla sigue abierta (si todavía existe)
        const sel = this.selected();
        if (sel) this.selected.set(r.data.find((x) => x.id === sel.id) ?? null);
        // Llegó desde el aviso «alguien quiere entrar» (?sesion=ID): abre esa mesa.
        if (this.openOnLoad != null) {
          const hit = r.data.find((x) => x.id === this.openOnLoad);
          this.openOnLoad = null;
          if (hit) this.openFromCall(hit);
          else this.error.set('Esa mesa ya no está abierta: se cerró o se liberó.');
        }
      },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
  }

  // La lista de mesas cambia poco: se pide al entrar, al cambiar de sucursal
  // o de vista, y después de abrir/mover/cerrar (no con cada evento en vivo).
  private tablesLoadedFor: number | null = null;
  readonly tablesError = signal(false);
  private loadAllTables() {
    const b = this.branchId();
    if (!b) return;
    this.tablesLoadedFor = b;
    this.api.get<{ data: Table[] }>(`/api/tables?branchId=${b}`).subscribe({
      next: (r) => { if (this.branchId() === b) { this.allTables.set(r.data ?? []); this.tablesError.set(false); } },
      error: () => { if (this.branchId() === b) { this.tablesLoadedFor = null; this.tablesError.set(true); } },
    });
  }
  refreshTables() { this.tablesLoadedFor = null; if (this.view() === 'cards') this.loadAllTables(); }

  togglePicker() {
    if (this.picking()) { this.picking.set(false); return; }
    this.error.set('');
    this.api.get<{ data: Table[] }>(`/api/tables?branchId=${this.branchId()}`).subscribe({
      next: (r) => { this.freeTables.set(this.onlyFree(r.data)); this.picking.set(true); },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
  }

  // Abrir la mesa y pasar directo a cargar el pedido: un solo paso para el mozo.
  openTable(t: Table) {
    this.busy.set(true);
    this.error.set('');
    this.api.post<{ id: number }>('/api/tables/sessions', { tableId: t.id, assignSelfAsWaiter: true }).subscribe({
      next: (s) => {
        this.busy.set(false);
        this.picking.set(false);
        this.confirmOpen.set(null);
        this.refreshTables();
        this.loadSessions();
        this.composing.set({ sessionId: s.id, tableCode: t.code, draftId: null });
      },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudo abrir la mesa.'); },
    });
  }

  // Juntar mesas (2026-12-21). «Mesa 3 + 4» y las mesas juntadas no son libres.
  tableLabel(s: OpenSession) { return [s.table_code, ...(s.joined_tables ?? []).map((j) => j.code)].join(' + '); }
  private onlyFree(list: Table[]) {
    const joined = new Set(this.sessions().flatMap((s) => (s.joined_tables ?? []).map((j) => j.id)));
    return list.filter((t) => !t.current_session_id && !joined.has(t.id));
  }
  readonly joining = signal<number | null>(null);
  toggleJoin(s: OpenSession) {
    if (this.joining() === s.id) { this.joining.set(null); return; }
    this.error.set('');
    this.api.get<{ data: Table[] }>(`/api/tables?branchId=${this.branchId()}`).subscribe({
      next: (r) => { this.freeTables.set(this.onlyFree(r.data)); this.moving.set(null); this.joining.set(s.id); },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
  }
  joinWith(s: OpenSession, t: Table) {
    if (!confirm(`¿Juntar la Mesa ${t.code} con la Mesa ${s.table_code}?\n\nEl QR de la ${t.code} entra a esta misma cuenta y los lugares se suman.`)) return;
    this.busy.set(true);
    this.api.post(`/api/tables/sessions/${s.id}/join`, { tableId: t.id }).subscribe({
      next: () => { this.busy.set(false); this.joining.set(null); this.okMsg.set(`✓ Mesa ${s.table_code} + ${t.code}: una sola cuenta.`); setTimeout(() => this.okMsg.set(''), 5000); this.loadSessions(); this.loadAllTables(); },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudieron juntar las mesas.'); },
    });
  }
  unjoin(s: OpenSession, j: { id: number; code: string }) {
    if (!confirm(`¿Separar la Mesa ${j.code}?\n\nSu QR va a abrir una cuenta nueva. Los que ya estaban siguen en esta cuenta.`)) return;
    this.busy.set(true);
    this.api.post(`/api/tables/sessions/${s.id}/unjoin`, { tableId: j.id }).subscribe({
      next: () => { this.busy.set(false); this.loadSessions(); this.loadAllTables(); },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudo separar la mesa.'); },
    });
  }

  // "Cambiar de mesa" (les da el sol, hace frío afuera): la cuenta entera
  // pasa a una mesa libre. Pide confirmación antes.
  toggleMove(s: OpenSession) {
    if (this.moving() === s.id) { this.moving.set(null); return; }
    this.error.set('');
    this.api.get<{ data: Table[] }>(`/api/tables?branchId=${this.branchId()}`).subscribe({
      next: (r) => { this.freeTables.set(this.onlyFree(r.data)); this.joining.set(null); this.moving.set(s.id); },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
  }
  moveTo(s: OpenSession, t: Table) {
    if (!confirm(`¿Pasar la Mesa ${s.table_code} a la Mesa ${t.code}?

Se pasa todo: pedidos, pagos y personas. La Mesa ${s.table_code} queda libre.`)) return;
    this.busy.set(true);
    this.error.set('');
    this.api.post(`/api/tables/sessions/${s.id}/move`, { tableId: t.id }).subscribe({
      next: () => {
        this.busy.set(false);
        this.moving.set(null);
        this.okMsg.set(`✓ La Mesa ${s.table_code} ahora es la Mesa ${t.code}.`);
        setTimeout(() => this.okMsg.set(''), 5000);
        this.loadSessions();
      },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudo cambiar de mesa.'); },
    });
  }

  compose(s: OpenSession, draftId: number | null) {
    this.error.set('');
    this.composing.set({ sessionId: s.id, tableCode: s.table_code, draftId });
  }

  composed(tableCode: string) {
    this.composing.set(null);
    this.okMsg.set(`✓ Pedido de la Mesa ${tableCode} enviado a cocina.`);
    setTimeout(() => this.okMsg.set(''), 4000);
    this.loadSessions();
  }

  select(s: OpenSession) {
    this.moving.set(null);
    this.staleNew.set(null);
    this.selected.set(this.selected()?.id === s.id ? null : s);
  }

  /** Lo que falta cobrar, sólo para mostrar (el cobro real lo calcula Caja). */
  owe(s: OpenSession): number { return Math.max(0, +(s.total_amount ?? 0) - +(s.paid_amount ?? 0)); }
  /** «🍳 1 en cocina · ✏️ 1 sin mandar» para la tarjeta; null si no hay nada. */
  /** «Qué pidió cada uno» se abre solo si hay algo sin mandar, y queda abierto
   *  aunque al mandarlo la recarga ponga draft_count en 0 (no se cierra en la mano). */
  private autoOpened = new Set<number>();
  openWho(s: OpenSession): boolean {
    if (s.draft_count) this.autoOpened.add(s.id);
    return this.autoOpened.has(s.id);
  }
  pendLine(s: OpenSession): string | null {
    const out: string[] = [];
    if (s.kitchen_count) out.push(`🍳 ${s.kitchen_count} en cocina`);
    if (s.draft_count) out.push(`✏️ ${s.draft_count} sin mandar`);
    return out.length ? out.join(' · ') : null;
  }
  close(s: OpenSession) {
    // Liberar con algo pendiente (2026-12-17): la mesa queda libre igual, pero
    // lo de cocina se sigue preparando y lo sin mandar se pierde. Se pregunta.
    const warn: string[] = [];
    if (s.kitchen_count) warn.push(`🍳 ${s.kitchen_count} ${+s.kitchen_count === 1 ? 'pedido sigue' : 'pedidos siguen'} en la cocina (se va a preparar igual)`);
    if (s.ready_count) warn.push(`🍽️ ${s.ready_count} ${+s.ready_count === 1 ? 'plato listo' : 'platos listos'} sin entregar`);
    if (s.draft_count) warn.push(`✏️ ${s.draft_count} ${+s.draft_count === 1 ? 'pedido sin mandar (se pierde)' : 'pedidos sin mandar (se pierden)'}`);
    if (s.held_count) warn.push(`🙋 ${s.held_count} ${+s.held_count === 1 ? 'primer pedido esperando que lo confirmes (se pierde)' : 'pedidos esperando que los confirmes (se pierden)'}`);
    if (warn.length && !confirm(`Mesa ${s.table_code}: todavía hay\n\n• ${warn.join('\n• ')}\n\n¿Liberar la mesa igual?`)) return;
    this.api.post(`/api/tables/sessions/${s.id}/close`, {}).subscribe({
      next: () => { this.loadSessions(); this.selected.set(null); },
      error: (e) => {
        const msg = e?.error?.error ?? 'No se pudo cerrar (¿saldo pendiente?).';
        this.fail(e, msg);
        alert(msg); // este aviso no se puede pasar por alto — se ve como modal
      },
    });
  }
  forceClose(s: OpenSession) {
    const reason = prompt('Motivo del cierre forzado:');
    if (reason == null) return;
    this.api.post(`/api/tables/sessions/${s.id}/force-close`, { reason }).subscribe({
      next: () => { this.loadSessions(); this.selected.set(null); },
      error: (e) => this.fail(e, 'No se pudo forzar el cierre.'),
    });
  }
}
