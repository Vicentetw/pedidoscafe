import { Component, EventEmitter, Input, Output } from '@angular/core';
import { PesosPipe } from '../../core/labels';

// "Mandar mi pedido" en un paso (pedido del dueño 2026-12-07, pensando en
// personas mayores). Desde la barra de abajo se abre este panel con el
// pedido en letra grande y dos botones: mandarlo a la cocina o seguir
// eligiendo. Antes eran 3 pasos (Ver pedido → Revisar y confirmar → Sí,
// confirmar) y había que encontrar el pedido bajando por la pantalla.
// Después de mandar, el mismo panel dice que ya está en la cocina.
@Component({
  selector: 'app-send-sheet',
  imports: [PesosPipe],
  template: `
    <div class="sheet-backdrop" (click)="close.emit()"></div>
    <div class="sheet" role="dialog" aria-modal="true" [attr.aria-label]="sent ? 'Pedido enviado' : 'Tu pedido'">
      @if (sent) {
        <div class="done">
          @if (held) {
            <!-- Primer pedido de una mesa abierta por QR (5.31 #3): espera al mozo. -->
            <div class="done-icon pop-in" aria-hidden="true">🙋</div>
            <h2 aria-live="polite">Le avisamos al mozo</h2>
            <p>Es el primer pedido de la mesa: el mozo confirma que están sentados y enseguida va a la cocina. No hace falta que hagas nada.</p>
          } @else if (preparing) {
            <div class="done-icon pop-in" aria-hidden="true">👨‍🍳</div>
            <h2 aria-live="polite">Ya lo están preparando</h2>
            <p>Te avisamos acá cuando esté listo.</p>
          } @else {
            <div class="done-icon pop-in" aria-hidden="true">👍</div>
            <h2 aria-live="polite">Tu pedido ya está en la cocina</h2>
            <p>Te avisamos acá cuando esté listo. Si querés algo más, podés pedir de nuevo cuando quieras.</p>
          }
          <button type="button" class="primary big" (click)="close.emit()">Entendido</button>
        </div>
      } @else if (order?.items?.length) {
        <h2>Tu pedido</h2>
        <ul>
          @for (it of order.items; track it.id) {
            <li>
              <div class="info">
                <span class="name">{{ it.name_snapshot }}{{ it.variant_snapshot ? ' (' + it.variant_snapshot + ')' : '' }}</span>
                @if (it.note) { <span class="muted note">“{{ it.note }}”</span> }
                <span class="muted">{{ it.line_total | pesos }}</span>
              </div>
              <div class="qty" role="group" [attr.aria-label]="'Cantidad de ' + it.name_snapshot">
                @if (it.qty > 1) {
                  <button type="button" [disabled]="busy" (click)="qty.emit({ item: it, qty: it.qty - 1 })" [attr.aria-label]="'Uno menos de ' + it.name_snapshot">−</button>
                } @else {
                  <button type="button" class="trash" [disabled]="busy" (click)="remove.emit(it)" [attr.aria-label]="'Quitar ' + it.name_snapshot">🗑</button>
                }
                <span class="n" aria-live="polite">{{ it.qty }}</span>
                <button type="button" [disabled]="busy || it.qty >= 99" (click)="qty.emit({ item: it, qty: it.qty + 1 })" [attr.aria-label]="'Uno más de ' + it.name_snapshot">+</button>
              </div>
            </li>
          }
        </ul>
        <p class="total">Total: <strong>{{ order.total | pesos }}</strong></p>
        @if (error) { <p class="err" role="alert">{{ error }}</p> }
        <button type="button" class="primary big" [disabled]="busy || !order.items?.length" (click)="send.emit()">
          {{ busy ? 'Mandando…' : '✅ Sí, mandar a la cocina' }}
        </button>
        <button type="button" class="big" [disabled]="busy" (click)="close.emit()">Seguir eligiendo</button>
      } @else {
        <h2>Tu pedido está vacío</h2>
        <button type="button" class="primary big" (click)="close.emit()">Elegir del menú</button>
      }
    </div>
  `,
  styles: [`
    .pop-in { animation: pc-in .5s ease-out; }
    @keyframes pc-in { 0% { transform: scale(.3); opacity: 0; } 60% { transform: scale(1.2); opacity: 1; } 100% { transform: scale(1); } }
    @media (prefers-reduced-motion: reduce) { .pop-in { animation: none; } }
    .sheet-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 100; }
    .sheet {
      position: fixed; left: 50%; transform: translateX(-50%); bottom: 0; z-index: 101;
      width: min(560px, 100%); max-height: 88dvh; overflow-y: auto;
      background: var(--surface); color: var(--text); border-radius: 18px 18px 0 0;
      padding: 18px 18px calc(18px + env(safe-area-inset-bottom)); box-shadow: 0 -6px 24px rgba(0,0,0,.25);
      display: flex; flex-direction: column; gap: 10px; font-size: 1.1rem;
    }
    h2 { margin: 0; font-size: 1.4rem; }
    ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
    li { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--border); }
    .info { display: flex; flex-direction: column; min-width: 0; }
    .name { font-weight: 600; font-size: 1.15rem; }
    .note { font-size: 1rem; }
    .qty { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .qty button { width: 48px; height: 48px; min-height: 48px; padding: 0; font-size: 1.4rem; border-radius: 50%; }
    .n { min-width: 1.6em; text-align: center; font-weight: 700; font-size: 1.25rem; }
    .total { margin: 4px 0; font-size: 1.25rem; text-align: right; }
    .big { width: 100%; min-height: 60px; font-size: 1.2rem; font-weight: 700; }
    .err { color: var(--danger); margin: 0; }
    .done { text-align: center; display: flex; flex-direction: column; gap: 12px; padding: 8px 0; }
    .done-icon { font-size: 3.5rem; }
    .done p { margin: 0; line-height: 1.5; }
  `],
})
export class SendSheet {
  @Input() order: any = null;
  @Input() busy = false;
  @Input() error = '';
  @Input() sent = false;
  @Input() preparing = false;
  @Input() held = false;
  @Output() qty = new EventEmitter<{ item: any; qty: number }>();
  @Output() remove = new EventEmitter<any>();
  @Output() send = new EventEmitter<void>();
  @Output() close = new EventEmitter<void>();
}
