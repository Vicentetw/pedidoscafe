import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { ScreenHelp } from '../../core/help/screen-help';

interface Branch { id: number; name: string; }

// Configuración por negocio (prompt.txt §70). `settings` es genérica
// (clave→valor JSON, por empresa o por sucursal — sucursal pisa empresa),
// pero acá le damos un control de verdad a la que el usuario pidió en la
// aceptación en vez de sólo mostrar el JSON crudo.
@Component({
  selector: 'app-settings-page',
  imports: [ScreenHelp, FormsModule],
  template: `
    <div class="page-head"><h1>Configuración</h1><app-screen-help id="admin-configuracion" /></div>
    @if (error()) { <p class="err">{{ error() }}</p> }
    @if (msg()) { <p class="ok">{{ msg() }}</p> }

    <div class="card">
      <label>Sucursal</label>
      <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
        <option [ngValue]="null">Toda la empresa (por defecto, salvo que la sucursal lo pise)</option>
        @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
      </select>
    </div>

    @if (loading()) {
      <p class="muted">Cargando…</p>
    } @else {
      <div class="card toggle-card">
        <div class="toggle-row">
          <div>
            <h3>Pago individual por mesa ("cada uno lo suyo")</h3>
            <p class="muted small">
              Oculto por defecto: la mesa sólo ofrece un pedido único para todos. Si lo
              activás, el comensal va a poder elegir que cada persona pida y pague su
              propia parte desde su celular.
            </p>
          </div>
          <label class="switch">
            <input type="checkbox" [ngModel]="allowIndividual()" (ngModelChange)="toggleIndividual($event)" [disabled]="saving()" />
            <span class="slider"></span>
          </label>
        </div>
        @if (branchId() === null) {
          <p class="muted small hint">Esto se está guardando a nivel EMPRESA — aplica a todas las sucursales que no tengan su propio valor.</p>
        } @else {
          <p class="muted small hint">Esto se está guardando sólo para esta sucursal.</p>
        }
      </div>

      <div class="card toggle-card">
        <div class="toggle-row">
          <div>
            <h3>El mozo puede cobrar</h3>
            <p class="muted small">
              Oculto por defecto: el mozo sólo puede ver y armar pedidos, no cobrar. Si lo
              activás, le aparece "Caja" en su menú y puede cobrar en efectivo directo desde
              la mesa (con el mismo aviso de vuelto que usa Caja).
            </p>
          </div>
          <label class="switch">
            <input type="checkbox" [ngModel]="mozoCanCharge()" (ngModelChange)="toggleMozoCharge($event)" [disabled]="saving()" />
            <span class="slider"></span>
          </label>
        </div>
        @if (branchId() === null) {
          <p class="muted small hint">Esto se está guardando a nivel EMPRESA — aplica a todas las sucursales que no tengan su propio valor.</p>
        } @else {
          <p class="muted small hint">Esto se está guardando sólo para esta sucursal.</p>
        }
      </div>

      <div class="card toggle-card">
        <div>
          <h3>Aviso de mesa abierta hace mucho</h3>
          <p class="muted small">
            No cierra la mesa sola (nunca se descarta un saldo pendiente sin que alguien lo
            decida) — sólo la marca con un aviso en el panel de Mesas para que el mozo/encargado
            la revise.
          </p>
        </div>
        <div class="row">
          <label class="muted small">Avisar después de
            <input type="number" min="1" max="240" [(ngModel)]="staleMinutes" style="width:70px" />
            minutos
          </label>
          <button [disabled]="saving()" (click)="saveStale()">Guardar</button>
        </div>
      </div>

      <div class="card toggle-card">
        <div class="toggle-row">
          <div>
            <h3>Mesas: cierre automático</h3>
            <p class="muted small">
              Libera y cierra solas las mesas que ya no tienen nada pendiente, para que el próximo
              cliente que escanee el QR empiece una cuenta nueva. <strong>Una mesa con saldo sin cobrar
              nunca se cierra sola</strong>: queda marcada como "cuenta colgada" en Mesas y en Caja, y
              nadie nuevo puede sumarse a esa cuenta por QR hasta que alguien la revise.
            </p>
          </div>
          <label class="switch">
            <input type="checkbox" [ngModel]="hkEnabled()" (ngModelChange)="saveKey('tables.housekeeping_enabled', $event)" [disabled]="saving()" />
            <span class="slider"></span>
          </label>
        </div>
        <div class="hk-grid">
          <label class="small">Mesa sin consumo (escanearon y no pidieron nada): se libera tras
            <input type="number" min="5" max="720" [(ngModel)]="autoRelease" style="width:70px" /> min sin movimiento
          </label>
          <fieldset class="small paid-choice">
            <legend>Cuando la mesa queda <strong>paga</strong>:</legend>
            <label><input type="radio" name="closeWhenPaid" [value]="false" [(ngModel)]="closeWhenPaid" />
              <span><strong>Dejarla abierta</strong> (recomendado): si pagan apenas piden, pueden quedarse comiendo y pedir algo más. En Salón se ve "✅ Pagada" y el mozo toca <strong>Liberar mesa</strong> cuando se van.</span></label>
            <label><input type="radio" name="closeWhenPaid" [value]="true" [(ngModel)]="closeWhenPaid" />
              <span><strong>Cerrarla al instante</strong>: la mesa queda libre apenas se paga (para locales donde se paga y se va). Para pedir algo más hay que volver a escanear el QR.</span></label>
          </fieldset>
          <fieldset class="small paid-choice">
            <!-- 5.31 #3: el QR no cambia; con una foto se podía pedir desde afuera. -->
            <legend>Primer pedido de una mesa abierta con el <strong>QR</strong>:</legend>
            <label><input type="radio" name="qrLevel" value="open" [(ngModel)]="qrLevel" />
              <span><strong>Confirmar al abrir la mesa</strong> (recomendado): suena «Mesa 5: primer pedido, ¿están sentados?» con lo que pidió cada uno. Con <strong>Sí, están</strong> va a la cocina; con <strong>No hay nadie</strong> se cancela y se cierra la mesa. Lo que sigue va directo. Así nadie pide desde su casa con una foto del QR.</span></label>
            <label><input type="radio" name="qrLevel" value="person" [(ngModel)]="qrLevel" />
              <span><strong>Confirmar cada persona nueva</strong>: además, si alguien se suma después a una mesa ya confirmada, su primer pedido espera al mozo (<strong>Son de la mesa</strong> o <strong>No es de la mesa</strong>). Para mesas en la vereda o con el QR a la vista de la calle.</span></label>
            <label><input type="radio" name="qrLevel" value="off" [(ngModel)]="qrLevel" />
              <span><strong>Libre</strong>: todo va directo a la cocina, sin confirmar.</span></label>
          </fieldset>
          <label class="small">Si nadie la libera, una mesa paga se libera sola tras
            <input type="number" min="5" max="720" [(ngModel)]="paidClose" style="width:70px" /> min sin movimiento
            <span class="muted">(nunca mientras cocina tenga algo de esa mesa).</span>
          </label>
          <label class="small">Un pago de <strong>Mercado Pago</strong> que el cliente empezó y no terminó vence a los
            <input type="number" min="5" max="1440" [(ngModel)]="mpExpire" style="width:70px" /> min
            <span class="muted">(así la mesa se puede cobrar de otra forma y cerrar. Si igual lo termina después, el pago se registra: suma a la cuenta, o queda como devolución si ya estaba paga).</span>
          </label>
          <label class="small"><input type="checkbox" [(ngModel)]="mpRefunds" />
            Permitir <strong>devolver por Mercado Pago</strong> desde el sistema
            <span class="muted">(apagado de fábrica, por seguridad: la devolución se hace desde tu cuenta de Mercado Pago y en Cobros se anota con «Registrar devolución hecha por fuera»).</span>
          </label>
          <label class="small">El link de <strong>📤 Invitar</strong> que comparten los clientes dura
            <input type="number" min="10" max="1440" [(ngModel)]="inviteMinutes" style="width:70px" /> min
            <span class="muted">(y deja de servir apenas se cierra la mesa, lo que pase primero).</span>
          </label>
          <label class="small">Un cliente que no usa la mesa durante
            <input type="number" min="10" max="360" [(ngModel)]="guestIdleMinutes" style="width:70px" /> min
            <span class="muted">tiene que volver a entrar para seguir pidiendo (así el que se fue no sigue pidiendo a la mesa). Mirar y pagar no se frenan.</span>
          </label>
          <label class="small">Mesa con saldo: se marca como "cuenta colgada" tras
            <input type="number" min="1" max="48" [(ngModel)]="staleHours" style="width:60px" /> h sin movimiento
          </label>
          <label class="small">Hora de cierre del día:
            <select [(ngModel)]="dayCloseHour">
              <option [ngValue]="null">Sin cierre del día</option>
              @for (h of hours; track h) { <option [ngValue]="h">{{ h < 10 ? '0' + h : h }}:00</option> }
            </select>
            <span class="muted">a esa hora se liberan/cierran las mesas sin pendientes y se marcan las que tienen saldo, sin esperar los minutos.</span>
          </label>
        </div>
        <div class="row"><button [disabled]="saving()" (click)="saveHousekeeping()">Guardar</button></div>
        @if (branchId() === null) {
          <p class="muted small hint">Esto se está guardando a nivel EMPRESA — aplica a todas las sucursales que no tengan su propio valor.</p>
        } @else {
          <p class="muted small hint">Esto se está guardando sólo para esta sucursal.</p>
        }
      </div>

      <div class="card">
        <h3>Otros valores (avanzado)</h3>
        @if (entries().length) {
          <ul>
            @for (e of entries(); track e[0]) {
              <li><code>{{ e[0] }}</code> = {{ stringify(e[1]) }}</li>
            }
          </ul>
        } @else {
          <p class="muted small">Sin otros valores configurados — cada módulo usa su default.</p>
        }
      </div>
    }
  `,
  styles: [`
    .err { color: var(--danger); }
    .ok { color: var(--success); }
    .small { font-size: .85rem; }
    .toggle-card { display: flex; flex-direction: column; gap: var(--space-2); }
    .toggle-row { display: flex; justify-content: space-between; align-items: center; gap: var(--space-4); }
    .toggle-row h3 { margin-bottom: 2px; }
    .hint { margin: 0; }
    ul { padding-left: 18px; }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .hk-grid { display: flex; flex-direction: column; gap: 8px; }

    .switch { position: relative; display: inline-block; width: 44px; height: 26px; flex-shrink: 0; }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider { position: absolute; inset: 0; background: var(--border-strong); border-radius: var(--radius-pill); transition: background-color .15s ease; cursor: pointer; }
    .slider::before { content: ''; position: absolute; width: 20px; height: 20px; left: 3px; top: 3px; background: var(--surface); border-radius: 50%; transition: transform .15s ease; box-shadow: var(--shadow-1); }
    .switch input:checked + .slider { background: var(--primary); }
    .switch input:checked + .slider::before { transform: translateX(18px); }
    .switch input:disabled + .slider { opacity: .6; cursor: not-allowed; }
    .paid-choice { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 10px 12px; display: grid; gap: 10px; margin: 0; }
    .paid-choice legend { padding: 0 4px; }
    .paid-choice label { display: flex; gap: 10px; align-items: flex-start; }
    .paid-choice input[type=radio] { width: 22px; height: 22px; flex: none; margin-top: 2px; }
  `],
})
export class SettingsPage implements OnInit {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly data = signal<Record<string, unknown>>({});
  readonly allowIndividual = signal(false);
  readonly mozoCanCharge = signal(false);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly msg = signal('');

  private readonly KEY = 'orders.allow_individual_payment';
  // Reusa una clave ya sembrada desde la Fase 1 (`orders.abandon_timeout_minutes`,
  // reservada pero sin usar hasta ahora) en vez de sumar una nueva.
  private readonly STALE_KEY = 'orders.abandon_timeout_minutes';
  staleMinutes = 120;
  private readonly MOZO_KEY = 'staff.mozo_can_charge';
  // Mantenimiento de mesas (backend: tables.housekeeping.js). Mismos defaults que el backend.
  private readonly HK_KEYS = ['tables.housekeeping_enabled', 'tables.auto_release_minutes', 'tables.paid_autoclose_minutes', 'tables.stale_hours', 'tables.day_close_hour', 'tables.invite_minutes', 'tables.guest_idle_minutes', 'tables.close_when_paid', 'tables.confirm_first_qr_order', 'tables.qr_confirm_each_person', 'payments.mp_pending_expire_minutes', 'payments.mp_refunds_enabled'];
  inviteMinutes = 60;
  guestIdleMinutes = 45;
  readonly hkEnabled = signal(true);
  autoRelease = 60;
  paidClose = 30;
  mpExpire = 30; // pago de MP a medias → vence (2026-12-09)
  mpRefunds = false; // devolver por MP desde el sistema (F0-pre, de fábrica apagado)
  private mpRefundsLoaded = false; // valor al cargar: sólo se guarda si cambia (auditoría F0-pre H1)
  closeWhenPaid = false; // de fábrica: la mesa paga sigue abierta (2026-12-09)
  // Pedidos por QR (5.31 #3): 'off' Libre · 'open' Confirmar al abrir la mesa (de fábrica) · 'person' Confirmar cada persona nueva.
  qrLevel: 'off' | 'open' | 'person' = 'open';
  staleHours = 3;
  dayCloseHour: number | null = 4;
  readonly hours = Array.from({ length: 24 }, (_, i) => i);

  entries() {
    return Object.entries(this.data()).filter(([k]) => k !== this.KEY && k !== this.STALE_KEY && k !== this.MOZO_KEY && !this.HK_KEYS.includes(k));
  }
  saveKey(key: string, value: unknown, done?: () => void) {
    this.error.set(''); this.msg.set('');
    this.saving.set(true);
    const q = this.branchId() != null ? `?branchId=${this.branchId()}` : '';
    this.api.put(`/api/platform/settings/${key}${q}`, { value }).subscribe({
      next: () => { this.saving.set(false); if (done) done(); else { this.msg.set('Guardado.'); this.load(); } },
      error: (e) => { this.error.set(e?.error?.error ?? 'No se pudo guardar.'); this.saving.set(false); },
    });
  }
  // Una clave por vez, en orden; si una falla, se corta y se ve el error.
  saveHousekeeping() {
    const pairs: [string, unknown][] = [
      ['tables.auto_release_minutes', Number(this.autoRelease)],
      ['tables.paid_autoclose_minutes', Number(this.paidClose)],
      ['tables.close_when_paid', this.closeWhenPaid === true],
      ['tables.confirm_first_qr_order', this.qrLevel !== 'off'],
      ['tables.qr_confirm_each_person', this.qrLevel === 'person'],
      ['payments.mp_pending_expire_minutes', Number(this.mpExpire)],
      ['tables.stale_hours', Number(this.staleHours)],
      ['tables.day_close_hour', this.dayCloseHour],
      ['tables.invite_minutes', Number(this.inviteMinutes)],
      ['tables.guest_idle_minutes', Number(this.guestIdleMinutes)],
    ];
    // Interruptor de seguridad: sólo si lo tocaron. Si no, la sucursal sigue
    // heredando lo que diga la empresa (no queda un true/false propio).
    if ((this.mpRefunds === true) !== this.mpRefundsLoaded) pairs.push(['payments.mp_refunds_enabled', this.mpRefunds === true]);
    const next = (i: number) => {
      if (i >= pairs.length) { this.msg.set('Guardado.'); this.load(); return; }
      this.saveKey(pairs[i][0], pairs[i][1], () => next(i + 1));
    };
    next(0);
  }
  toggleMozoCharge(value: boolean) {
    this.error.set(''); this.msg.set('');
    this.saving.set(true);
    const q = this.branchId() != null ? `?branchId=${this.branchId()}` : '';
    this.api.put(`/api/platform/settings/${this.MOZO_KEY}${q}`, { value }).subscribe({
      next: () => { this.mozoCanCharge.set(value); this.msg.set('Guardado.'); this.saving.set(false); this.load(); },
      error: (e) => { this.error.set(e?.error?.error ?? 'No se pudo guardar.'); this.saving.set(false); },
    });
  }
  saveStale() {
    this.error.set(''); this.msg.set('');
    this.saving.set(true);
    const q = this.branchId() != null ? `?branchId=${this.branchId()}` : '';
    this.api.put(`/api/platform/settings/${this.STALE_KEY}${q}`, { value: this.staleMinutes }).subscribe({
      next: () => { this.msg.set('Guardado.'); this.saving.set(false); this.load(); },
      error: (e) => { this.error.set(e?.error?.error ?? 'No se pudo guardar.'); this.saving.set(false); },
    });
  }
  stringify(v: unknown) { return JSON.stringify(v); }

  ngOnInit() {
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => this.branches.set(r.data),
      error: () => {},
    });
    this.load();
  }

  pickBranch(id: number | null) {
    this.branchId.set(id);
    this.load();
  }

  private load() {
    this.loading.set(true);
    const q = this.branchId() != null ? `?branchId=${this.branchId()}` : '';
    this.api.get<{ data: Record<string, unknown> }>(`/api/platform/settings${q}`).subscribe({
      next: (r) => {
        this.data.set(r.data);
        this.allowIndividual.set(r.data[this.KEY] === true);
        this.mozoCanCharge.set(r.data[this.MOZO_KEY] === true);
        const stale = r.data[this.STALE_KEY];
        this.staleMinutes = typeof stale === 'number' ? stale : 120;
        const d = r.data;
        this.hkEnabled.set(typeof d['tables.housekeeping_enabled'] === 'boolean' ? d['tables.housekeeping_enabled'] as boolean : true);
        this.autoRelease = typeof d['tables.auto_release_minutes'] === 'number' ? d['tables.auto_release_minutes'] as number : 60;
        this.paidClose = typeof d['tables.paid_autoclose_minutes'] === 'number' ? d['tables.paid_autoclose_minutes'] as number : 30;
        this.closeWhenPaid = d['tables.close_when_paid'] === true;
        this.qrLevel = d['tables.confirm_first_qr_order'] === false ? 'off' : d['tables.qr_confirm_each_person'] === true ? 'person' : 'open';
        this.mpExpire = typeof d['payments.mp_pending_expire_minutes'] === 'number' ? d['payments.mp_pending_expire_minutes'] as number : 30;
        this.mpRefunds = d['payments.mp_refunds_enabled'] === true;
        this.mpRefundsLoaded = this.mpRefunds;
        this.guestIdleMinutes = typeof d['tables.guest_idle_minutes'] === 'number' ? d['tables.guest_idle_minutes'] as number : 45;
        this.inviteMinutes = typeof d['tables.invite_minutes'] === 'number' ? d['tables.invite_minutes'] as number : 60;
        this.staleHours = typeof d['tables.stale_hours'] === 'number' ? d['tables.stale_hours'] as number : 3;
        this.dayCloseHour = d['tables.day_close_hour'] === null ? null : typeof d['tables.day_close_hour'] === 'number' ? d['tables.day_close_hour'] as number : 4;
        this.loading.set(false);
      },
      error: (e) => {
        this.error.set(e?.error?.error ?? 'No se pudo cargar la configuración.');
        this.loading.set(false);
      },
    });
  }

  toggleIndividual(value: boolean) {
    this.error.set(''); this.msg.set('');
    this.saving.set(true);
    const q = this.branchId() != null ? `?branchId=${this.branchId()}` : '';
    this.api.put(`/api/platform/settings/${this.KEY}${q}`, { value }).subscribe({
      next: () => { this.allowIndividual.set(value); this.msg.set('Guardado.'); this.saving.set(false); this.load(); },
      error: (e) => { this.error.set(e?.error?.error ?? 'No se pudo guardar.'); this.saving.set(false); },
    });
  }
}
