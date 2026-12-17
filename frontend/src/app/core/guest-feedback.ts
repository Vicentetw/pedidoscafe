import { Injectable, signal } from '@angular/core';

// Respuesta al tocar (2026-12-17, pedido del dueño): al agregar un producto y
// al mandar el pedido, el celular responde con una vibración corta (Android) y,
// si la persona lo prendió con 🔔, un sonido suave. Por defecto SIN sonido
// (en un salón lleno puede molestar). El sonido se arma con el propio celular
// (Web Audio): sin archivos que descargar.
@Injectable({ providedIn: 'root' })
export class GuestFeedback {
  readonly soundOn = signal(this.read());
  private ctx?: AudioContext;

  private read() { try { return localStorage.getItem('pc.sound') === '1'; } catch { return false; } }
  toggleSound() {
    const on = !this.soundOn();
    this.soundOn.set(on);
    try { localStorage.setItem('pc.sound', on ? '1' : '0'); } catch { /* sin storage */ }
    if (on) this.added(); // que escuche cómo suena
  }

  /** Llamar SINCRÓNICAMENTE al tocar (antes de cualquier await): en iPhone el
   *  audio sólo se habilita dentro del toque; después ya puede sonar. */
  unlock() {
    if (!this.soundOn()) return;
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      this.ctx ??= new Ctx();
      if (this.ctx!.state !== 'running') this.ctx!.resume().catch(() => {});
    } catch { /* sin sonido */ }
  }

  /** Producto agregado: "pop" corto + vibración mínima. */
  added() {
    this.vibrate(25);
    this.tones([[660, 0, 0.07], [880, 0.06, 0.08]]);
  }
  /** Pedido mandado: dos notas subiendo + vibración doble. */
  sent() {
    this.vibrate([40, 60, 40]);
    this.tones([[523, 0, 0.12], [784, 0.12, 0.18]]);
  }

  private vibrate(p: number | number[]) { try { navigator.vibrate?.(p); } catch { /* sin vibración */ } }
  private tones(list: [freq: number, start: number, dur: number][]) {
    if (!this.soundOn()) return;
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      this.ctx ??= new Ctx();
      const ctx = this.ctx!;
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      const t0 = ctx.currentTime;
      for (const [freq, start, dur] of list) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.exponentialRampToValueAtTime(0.12, t0 + start + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
        o.connect(g).connect(ctx.destination);
        o.start(t0 + start);
        o.stop(t0 + start + dur + 0.02);
      }
    } catch { /* sin sonido */ }
  }
}
