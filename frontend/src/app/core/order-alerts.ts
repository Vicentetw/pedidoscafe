import { Injectable, inject, signal } from '@angular/core';
import { Api } from './api';
import { LiveEvents } from './live-events';

// Avisos de pedidos nuevos para el personal (cocina, mozo, encargado, dueño).
//
// Antes: sólo un modal que sondeaba la sucursal por defecto del usuario —
// quien no tenía una (superadmin con empresa elegida, dueño de "todas las
// sucursales") nunca se enteraba; sin sonido ni notificación.
//
// Ahora: mira apenas llega un pedido confirmado por el canal en vivo
// (core/live-events.ts) y, de respaldo, cada 30 s los pedidos QUEUED (recién confirmados) de la
// sucursal del usuario o, si no tiene, de toda la empresa. Compara por id
// (no por cantidad: si uno sale y otro entra en la misma vuelta, igual
// avisa). La primera vuelta sólo registra lo que ya había: nunca avisa por
// pedidos viejos. Al llegar uno nuevo: sonido, vibración, "(n)" en la
// pestaña y, si el usuario lo permitió, notificación del navegador (útil
// con la pestaña en segundo plano). Sin servidor nuevo: usa GET /api/orders.
@Injectable({ providedIn: 'root' })
export class OrderAlerts {
  private readonly api = inject(Api);
  private checkNow?: () => void;

  constructor() {
    // En vivo: apenas se confirma un pedido, mirar ya (sin esperar la vuelta).
    inject(LiveEvents).on((e) => { if (e.event === 'order_confirmed') this.checkNow?.(); });
  }

  /** Cantidad de pedidos nuevos sin mirar (null = ninguno). */
  readonly pending = signal<number | null>(null);
  /** Permiso de notificaciones del navegador: default | granted | denied | unsupported. */
  readonly permission = signal<string>(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

  private timer?: ReturnType<typeof setInterval>;
  private seen: Set<number> | null = null;
  private key = '';
  private audio?: AudioContext;

  /** (Re)arranca la vigilancia. `scopeKey` cambia al cambiar de empresa/sucursal. */
  start(scopeKey: string, branchId: number | null) {
    if (this.key === scopeKey && this.timer) return;
    this.stop();
    this.key = scopeKey;
    this.seen = null;
    const q = branchId ? `branchId=${branchId}&status=QUEUED` : 'status=QUEUED';
    const check = () => {
      this.api.get<{ data: { id: number }[] }>(`/api/orders?${q}`).subscribe({
        next: (r) => {
          const ids = r.data.map((o) => o.id);
          if (this.seen == null) { this.seen = new Set(ids); return; }
          const fresh = ids.filter((id) => !this.seen!.has(id));
          ids.forEach((id) => this.seen!.add(id));
          if (fresh.length) this.notify(fresh.length);
        },
        error: () => { /* aviso de cortesía: si falla una vuelta, la próxima reintenta */ },
      });
    };
    this.checkNow = check;
    check();
    this.timer = setInterval(check, 30000); // respaldo si el canal en vivo se corta
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.checkNow = undefined;
    this.key = '';
  }

  dismiss() { this.pending.set(null); }

  /** Debe llamarse desde un toque/clic: pide permiso de notificaciones y habilita el sonido. */
  async enable() {
    this.unlockAudio();
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try { this.permission.set(await Notification.requestPermission()); } catch { /* navegador viejo */ }
    }
    this.beep();
  }

  /**
   * "🙋 Llamar al mozo": mismo ding-dong y vibración que un pedido nuevo, y
   * notificación del navegador si la pestaña está en segundo plano.
   */
  ring(title: string, body = 'Tocá para ver las mesas.', tag = 'llamado-mozo') {
    this.beep();
    try { navigator.vibrate?.([200, 100, 200, 100, 200]); } catch { /* sin vibración */ }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      try {
        const note = new Notification(title, { body, tag, renotify: true } as NotificationOptions);
        note.onclick = () => { window.focus(); note.close(); };
      } catch { /* algunos celulares sólo permiten notificaciones desde un service worker */ }
    }
  }

  private notify(n: number) {
    this.pending.set((this.pending() ?? 0) + n);
    const total = this.pending()!;
    this.beep();
    try { navigator.vibrate?.([200, 100, 200]); } catch { /* sin vibración */ }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      try {
        const note = new Notification(total === 1 ? 'Pedido nuevo' : `${total} pedidos nuevos`, {
          body: 'Tocá para verlo.', tag: 'pedidos-nuevos', renotify: true,
        } as NotificationOptions);
        note.onclick = () => { window.focus(); note.close(); };
      } catch { /* algunos celulares sólo permiten notificaciones desde un service worker */ }
    }
  }

  /** Habilita el sonido (los navegadores exigen un toque previo en la página). */
  armSound() { this.unlockAudio(); }

  private unlockAudio() {
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      this.audio ??= new Ctx();
      void this.audio!.resume();
    } catch { /* sin audio */ }
  }

  /** "Ding-dong" corto generado (sin archivos). El navegador lo bloquea hasta el primer toque en la página. */
  private beep() {
    try {
      this.unlockAudio();
      const ctx = this.audio;
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      for (const [freq, at] of [[880, 0], [660, 0.22]] as const) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, t + at);
        g.gain.exponentialRampToValueAtTime(0.35, t + at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.2);
        o.connect(g).connect(ctx.destination);
        o.start(t + at);
        o.stop(t + at + 0.22);
      }
    } catch { /* sin audio */ }
  }
}
