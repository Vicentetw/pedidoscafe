import { Injectable, inject, signal } from '@angular/core';
import { environment } from '../../environments/environment';
import { AuthService } from './auth';

export interface LiveEvent { event: string; data: any; }
type Handler = (e: LiveEvent) => void;

// Cambios en vivo para el personal: un solo canal por pestaña (SSE de
// /api/stream) que comparten Mesas, el detalle de la mesa, Cocina y los
// avisos. Así mozo, cocina y encargado ven lo mismo apenas pasa, sin
// esperar al próximo refresco.
//
// EventSource no deja mandar el token de Firebase en un header, así que se
// lee el stream con fetch. Si se corta (red, deploy, token vencido), vuelve
// a conectar sola con espera creciente. Las pantallas igual mantienen un
// refresco lento de respaldo.
@Injectable({ providedIn: 'root' })
export class LiveEvents {
  private readonly auth = inject(AuthService);

  /** true mientras el canal está conectado (para mostrar "en vivo"). */
  readonly connected = signal(false);

  private readonly handlers = new Set<Handler>();
  private key = '';
  private ctrl?: AbortController;
  private retry?: ReturnType<typeof setTimeout>;
  private backoff = 1000;

  /** Suscribe un handler; devuelve la función para desuscribirse. */
  on(h: Handler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  /** (Re)conecta para una empresa (superadmin: la elegida) y, opcional, una sucursal. */
  start(tenantId: number, isSuperadmin: boolean, branchId: number | null) {
    const key = `${tenantId}:${branchId ?? 'all'}`;
    if (this.key === key && this.ctrl) return;
    this.stop();
    this.key = key;
    const q = new URLSearchParams();
    if (isSuperadmin) q.set('tenantId', String(tenantId));
    if (branchId) q.set('branchId', String(branchId));
    void this.connect(`${environment.backendUrl}/api/stream?${q}`, key);
  }

  stop() {
    this.key = '';
    clearTimeout(this.retry);
    this.ctrl?.abort();
    this.ctrl = undefined;
    this.connected.set(false);
  }

  private async connect(url: string, key: string) {
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    try {
      const token = await this.auth.getIdToken();
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (environment.apiKey) headers['x-api-key'] = environment.apiKey;
      const res = await fetch(url, { headers, signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
      this.connected.set(true);
      this.backoff = 1000;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          if (!event) continue; // comentarios / keep-alive
          const raw = /^data: (.*)$/m.exec(block)?.[1];
          let data: any = null;
          try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
          for (const h of this.handlers) { try { h({ event, data }); } catch { /* un handler roto no corta el canal */ } }
        }
      }
    } catch { /* cortado o abortado */ }
    this.connected.set(false);
    if (ctrl.signal.aborted || this.key !== key) return;
    // Reconexión con espera creciente (1 s, 2 s, 4 s… hasta 30 s).
    this.retry = setTimeout(() => { if (this.key === key) void this.connect(url, key); }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, 30000);
  }
}

/** Agrupa ráfagas de eventos en una sola recarga (p. ej. un envío genera 3 eventos). */
export function debounced(fn: () => void, ms = 300): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return () => { clearTimeout(t); t = setTimeout(fn, ms); };
}
