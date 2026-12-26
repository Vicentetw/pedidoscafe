import { Component, EventEmitter, Input, Output } from '@angular/core';
import { PesosPipe } from '../../core/labels';

// «Pagar» en un solo lugar (pedido del dueño 2026-12-21). Antes había tres
// botones que decían «Pagar»: el de la barra de abajo sólo bajaba la
// pantalla, y los que pagaban de verdad estaban en una tarjeta más arriba;
// parecía que el de abajo no andaba. Ahora todo «Pagar» abre este panel con
// las opciones en letra grande. El cobro es el mismo de siempre (no cambia
// nada del servidor): «mi parte» = INDIVIDUAL, «toda la mesa» = GROUP.
@Component({
  selector: 'app-pay-sheet',
  imports: [PesosPipe],
  template: `
    <div class="sheet-backdrop" (click)="!busy && close.emit()"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="Pagar">
      <h2>{{ online ? '¿Qué querés pagar?' : '¿Cómo pago?' }}</h2>
      <p class="muted">Falta pagar en la mesa: <strong>{{ remaining | pesos }}</strong></p>
      @if (error) { <p class="err" role="alert">{{ error }}</p> }
      @if (busy) {
        <p class="opening" aria-live="polite">Abriendo Mercado Pago…</p>
      }
      @if (online) {
        @if (myShare) {
          <button type="button" class="primary big" [disabled]="busy" (click)="pay.emit('INDIVIDUAL')">
            💳 Pagar mi parte — {{ myShare | pesos }}
          </button>
        } @else {
          <p class="ok">✅ Tu parte ya está paga (o todavía no pediste nada).</p>
        }
        <button type="button" class="big" [class.primary]="!myShare" [disabled]="busy" (click)="pay.emit('GROUP')">
          💳 Pagar toda la mesa — {{ remaining | pesos }}
        </button>
        <p class="muted small">Con tarjeta o dinero en cuenta, por Mercado Pago.</p>
        <hr />
      } @else {
        @if (myShare) { <p>Tu parte: <strong>{{ myShare | pesos }}</strong></p> }
        <p>En este local se paga <strong>en la caja o con el mozo</strong>.</p>
      }
      <button type="button" class="big" [disabled]="busy || billing" (click)="bill.emit()">
        {{ billing ? 'Avisando…' : '🙋 Pedir la cuenta al mozo' }}
      </button>
      <p class="muted small">Para pagar en efectivo o con tarjeta en la mesa.</p>
      @if (billMsg) { <p class="ok" aria-live="polite">{{ billMsg }}</p> }
      <button type="button" class="link" [disabled]="busy" (click)="close.emit()">Volver</button>
    </div>
  `,
  styles: [`
    .sheet-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 100; }
    .sheet {
      position: fixed; left: 50%; transform: translateX(-50%); bottom: 0; z-index: 101;
      width: min(560px, 100%); max-height: 88dvh; overflow-y: auto;
      background: var(--surface); color: var(--text); border-radius: 18px 18px 0 0;
      padding: 18px 18px calc(18px + env(safe-area-inset-bottom)); box-shadow: 0 -6px 24px rgba(0,0,0,.25);
      display: flex; flex-direction: column; gap: 10px; font-size: 1.1rem;
    }
    h2 { margin: 0; font-size: 1.4rem; }
    p { margin: 0; }
    .big { width: 100%; min-height: 60px; font-size: 1.2rem; font-weight: 700; }
    .err { color: var(--danger); }
    .ok { color: var(--success, #2e7d32); font-weight: 600; }
    .opening { font-weight: 700; text-align: center; }
    .small { font-size: .95rem; }
    hr { width: 100%; border: 0; border-top: 1px solid var(--border); margin: 4px 0; }
    .link { background: none; border: 0; box-shadow: none; text-decoration: underline; min-height: 48px; font-size: 1.1rem; }
  `],
})
export class PaySheet {
  /** false = este local no cobra online: sólo se ofrece pedir la cuenta. */
  @Input() online = true;
  @Input() remaining: any = null;
  @Input() myShare: any = null;
  @Input() busy = false;
  @Input() error = '';
  @Input() billing = false;
  @Input() billMsg = '';
  @Output() pay = new EventEmitter<'GROUP' | 'INDIVIDUAL'>();
  @Output() bill = new EventEmitter<void>();
  @Output() close = new EventEmitter<void>();
}
