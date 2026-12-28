import { Component, EventEmitter, Input, OnDestroy, OnInit, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import * as QRCode from 'qrcode';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { LiveEvents } from '../../core/live-events';
import { PesosPipe } from '../../core/labels';

interface CashSession { id: number; register_code: string; register_name: string; }

// Cobro de un pedido de mostrador (sin mesa). Dos botones grandes:
// Efectivo (con vuelto) o Mercado Pago (QR para que el cliente escanee con
// su celular). Si algo falta (caja cerrada, MP sin configurar), el error
// dice qué hacer y ofrece el botón para resolverlo.
@Component({
  selector: 'app-counter-charge',
  imports: [FormsModule, RouterLink, PesosPipe],
  template: `
    <div class="charge">
      <h4>Cobrar {{ total | pesos }}</h4>
      @if (error()) {
        <div class="err" role="alert">
          {{ error() }}
          @if (errCode() === 'CASH_SESSION_REQUIRED') {
            @if (canOpenCash()) { <a routerLink="/admin/cajas">Abrir una caja</a> } @else { Pedile al encargado que la abra. }
            <button type="button" class="link-inline" (click)="loadCash()">Ya la abrí</button>
          }
        </div>
      }

      @if (mode() === 'pick') {
        <div class="two">
          <button type="button" class="big primary" [disabled]="busy()" (click)="mode.set('cash')">💵 Efectivo</button>
          @if (onlinePayment()) {
            <button type="button" class="big" [disabled]="busy()" (click)="startMp()">{{ busy() ? 'Generando…' : '📱 Mercado Pago' }}</button>
          }
        </div>
      }

      @if (mode() === 'cash') {
        @if (cashSessions(); as cs) {
          @if (cs.length > 1) {
            <label>¿En qué caja entra?
              <select [(ngModel)]="cashSessionId">
                <option [ngValue]="null" disabled>Elegí una caja…</option>
                @for (c of cs; track c.id) { <option [ngValue]="c.id">{{ c.register_name }}</option> }
              </select>
            </label>
          }
        }
        <label>Paga con (vacío = justo)
          <input type="number" inputmode="decimal" min="0" step="0.01" [(ngModel)]="tendered" [placeholder]="total" />
        </label>
        @if (change() > 0) { <p class="ok">Vuelto: <strong>{{ change() | pesos }}</strong></p> }
        @if (short()) { <p class="err">Entrega menos que el total.</p> }
        <div class="two">
          <button type="button" class="big" [disabled]="busy()" (click)="mode.set('pick')">Volver</button>
          <button type="button" class="big primary" [disabled]="busy() || short() || !cashReady()" (click)="payCash()">{{ busy() ? 'Cobrando…' : 'Confirmar cobro' }}</button>
        </div>
      }

      @if (mode() === 'mp') {
        <p class="muted small">Que el cliente escanee este código con la cámara del celular y pague. Se marca solo cuando Mercado Pago lo aprueba.</p>
        @if (qr()) { <img class="qr" [src]="qr()" alt="Código QR para pagar con Mercado Pago" /> }
        <div class="two">
          <a class="big btn" [href]="checkoutUrl()" target="_blank" rel="noopener">Abrir link de pago</a>
          <button type="button" class="big" [disabled]="checking()" (click)="checkMp()">{{ checking() ? 'Verificando…' : 'Ya pagó, verificar' }}</button>
        </div>
        <button type="button" class="link-inline" (click)="mode.set('pick')">Cobrar de otra forma</button>
      }
    </div>
  `,
  styles: [`
    .charge { border-top: 1px solid var(--border); margin-top: 12px; padding-top: 10px; }
    h4 { margin: 0 0 8px; font-size: 1.15rem; }
    .two { display: flex; gap: 8px; margin: 8px 0; }
    .big { flex: 1; min-height: 52px; font-size: 1.05rem; font-weight: 600; }
    a.btn { display: flex; align-items: center; justify-content: center; text-align: center; border: 1px solid var(--border); border-radius: 8px; color: var(--text); text-decoration: none; }
    label { display: block; margin: 6px 0; }
    .qr { display: block; width: 240px; max-width: 100%; margin: 8px auto; background: #fff; padding: 8px; border-radius: 8px; }
    .err { color: var(--danger); }
    .ok { color: var(--success, #2e7d32); font-size: 1.1rem; }
    .small { font-size: .9rem; }
    .link-inline { border: none; background: none; color: var(--primary); text-decoration: underline; padding: 0 4px; min-height: 44px; }
  `],
})
export class CounterCharge implements OnInit, OnDestroy {
  @Input({ required: true }) orderId!: number;
  @Input({ required: true }) branchId!: number;
  @Input() total = '0.00';
  @Input() currency = 'ARS';
  @Output() paid = new EventEmitter<void>();

  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);
  private readonly live = inject(LiveEvents);
  private off?: () => void;

  readonly mode = signal<'pick' | 'cash' | 'mp'>('pick');
  readonly busy = signal(false);
  readonly checking = signal(false);
  readonly error = signal('');
  readonly errCode = signal('');
  readonly cashSessions = signal<CashSession[] | null>(null);
  readonly checkoutUrl = signal('');
  readonly qr = signal('');
  private mpPaymentId: number | null = null;
  cashSessionId: number | null = null;
  tendered: number | null = null;

  onlinePayment() { return this.currentUser.profile()?.onlinePayment !== false; }
  canOpenCash() { return this.currentUser.hasPermission('cash:open'); }

  ngOnInit() {
    this.loadCash();
    // Mercado Pago avisa por webhook; el servidor lo empuja por el canal en vivo.
    this.off = this.live.on((e) => {
      if (this.mpPaymentId && e.event === 'payment_approved' && e.data?.paymentId === this.mpPaymentId) this.paid.emit();
      if (this.mpPaymentId && e.event === 'payment_review' && e.data?.paymentId === this.mpPaymentId) this.error.set('Entró un pago con otro monto y no se sumó. No cobres de nuevo sin mirar Caja → Conciliación.');
      if (e.event === 'payment_status' && e.data?.orderId === this.orderId && e.data?.paymentStatus === 'PAID') this.paid.emit();
    });
  }
  ngOnDestroy() { this.off?.(); }

  loadCash() {
    this.error.set('');
    this.errCode.set('');
    // Sin cash:view (p. ej. mozo habilitado a cobrar) no se lista: el
    // servidor elige la caja abierta o explica qué falta.
    if (!this.currentUser.hasPermission('cash:view')) { this.cashSessions.set(null); return; }
    this.api.get<{ data: CashSession[] }>(`/api/cash/sessions/open?branchId=${this.branchId}`).subscribe({
      next: (r) => {
        this.cashSessions.set(r.data);
        if (r.data.length === 1) this.cashSessionId = r.data[0].id;
        else if (!r.data.some((c) => c.id === this.cashSessionId)) this.cashSessionId = null;
      },
      error: () => this.cashSessions.set(null),
    });
  }
  cashReady() {
    const cs = this.cashSessions();
    return cs == null || cs.length <= 1 || this.cashSessionId != null;
  }
  change() { return this.tendered ? Math.max(0, this.tendered - +this.total) : 0; }
  short() { return this.tendered != null && this.tendered > 0 && this.tendered < +this.total; }

  private fail(e: any, fallback: string) {
    this.error.set(e?.error?.error ?? fallback);
    this.errCode.set(e?.error?.code ?? '');
  }

  payCash() {
    this.error.set('');
    this.busy.set(true);
    const body: any = { provider: 'CASH' };
    if (this.cashSessionId != null) body.cashSessionId = this.cashSessionId;
    this.api.post(`/api/payments/orders/${this.orderId}/charge`, body).subscribe({
      next: () => { this.busy.set(false); this.paid.emit(); },
      error: (e) => {
        this.busy.set(false);
        this.fail(e, 'No se pudo cobrar. Probá de nuevo.');
      },
    });
  }

  startMp() {
    this.error.set('');
    this.busy.set(true);
    this.api.post<{ id: number; checkoutUrl?: string }>(`/api/payments/orders/${this.orderId}/charge`, { provider: 'MERCADOPAGO' }).subscribe({
      next: (p) => {
        this.busy.set(false);
        if (!p.checkoutUrl) { this.error.set('Mercado Pago no devolvió el link de pago. Probá de nuevo o cobrá en efectivo.'); return; }
        this.mpPaymentId = p.id;
        this.checkoutUrl.set(p.checkoutUrl);
        this.mode.set('mp');
        QRCode.toDataURL(p.checkoutUrl, { width: 320, margin: 1 }).then((img: string) => this.qr.set(img)).catch(() => this.qr.set(''));
      },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudo generar el cobro con Mercado Pago.'); },
    });
  }

  checkMp() {
    if (!this.mpPaymentId) return;
    this.error.set('');
    this.checking.set(true);
    this.api.post<{ foundUpdate: boolean; needsReview?: boolean; status: string }>(`/api/payments/${this.mpPaymentId}/check-mp-status`, {}).subscribe({
      next: (r) => {
        this.checking.set(false);
        if (r.status === 'APPROVED') this.paid.emit();
        else if (r.needsReview) this.error.set('Entró un pago con otro monto y no se sumó. No cobres de nuevo sin mirar Caja → Conciliación.');
        else this.error.set('Mercado Pago todavía no lo tiene como pagado. Esperá unos segundos y verificá de nuevo.');
      },
      error: (e) => { this.checking.set(false); this.fail(e, 'No se pudo verificar el pago.'); },
    });
  }
}
