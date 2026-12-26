import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';

// Estado de la sesión de mesa del comensal (superficie sin login). Guarda
// el table_session_token en localStorage, con una clave POR MESA (por
// qrToken) — así, si alguien cierra la pestaña/app y vuelve a entrar con
// el MISMO link (lo normal: cerró el navegador, volvió más tarde a pedir
// algo más), recupera SU MISMO participante en vez de sumar uno nuevo.
// Antes usaba sessionStorage con una clave fija: sobrevivía sólo mientras
// la pestaña seguía abierta, así que salir y volver a entrar creaba un
// participante nuevo cada vez — con su propio pedido, inaccesible desde
// el nuevo participante, y saldos que nunca cerraban (bug real encontrado
// en la aceptación: "puedo generar 5 nombres Vicente"). El token vence
// solo a las SESSION_TOKEN_TTL_HOURS igual que antes (el backend lo
// valida); si venció, se limpia y se vuelve a pedir el nombre — ahí sí
// hace falta un participante nuevo, no hay forma de evitarlo.
// Todas las llamadas a /api/session mandan ese token como Bearer — el
// interceptor de Firebase no lo pisa (un invitado no tiene sesión de Firebase).
export interface GuestParticipant { id: string; name: string; isYou: boolean; seatNo: number | null; }
export interface GuestSessionState {
  session: { id: string; status: string; orderMode: 'INDIVIDUAL' | 'GROUP'; total: string; paid: string; currency: string };
  /** Mesa actual de la cuenta (el mozo la puede cambiar de mesa). */
  table?: { code: string; name: string | null } | null;
  /** "🙋 Llamar al mozo": llamado pendiente de la mesa (null si no hay). */
  waiterCall?: { at: string; by: string | null } | null;
  // «🧾 Pedir la cuenta»: ackAt = el personal ya la atendió ("Ya vienen con la cuenta").
  billRequest?: { at: string; by: string | null; ackAt: string | null } | null;
  you: number;
  allowIndividualPayment: boolean;
  /** ¿Este local cobra online? (undefined = servidor anterior: se ofrece como siempre) */
  onlinePayment?: boolean;
  participants: GuestParticipant[];
}

@Injectable({ providedIn: 'root' })
export class TableSessionService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.backendUrl;

  readonly token = signal<string | null>(null);
  readonly state = signal<GuestSessionState | null>(null);
  // Acceso vencido por inactividad (GUEST_IDLE, ver backend sessionToken.js):
  // hay que volver a entrar. `idleName` = el nombre con el que estaba, para
  // que al volver sólo confirme "sí, soy yo".
  readonly idle = signal(false);
  idleName = '';

  /** Envuelve las acciones que suman a la mesa: si el acceso venció por inactividad, lo olvida y avisa. */
  private w<T>(p: Promise<T>): Promise<T> {
    return p.catch((e: any) => {
      if (e?.error?.code === 'GUEST_IDLE') {
        this.idleName = this.state()?.participants?.find((x) => x.isYou)?.name ?? '';
        this.clear();
        this.idle.set(true);
      }
      throw e;
    });
  }
  /** Sube con cada evento en vivo de la mesa; las pantallas lo miran para recargar. */
  readonly liveTick = signal(0);

  private key(qrToken: string) { return `pc.session.${qrToken}`; }
  private currentQr: string | null = null;

  // Se llama ANTES de mostrar la pantalla de "¿cómo te llamás?" — si hay un
  // token guardado para ESTA mesa, lo carga (todavía no se sabe si sigue
  // vigente; eso lo confirma el primer refresh()).
  loadStoredToken(qrToken: string): string | null {
    this.currentQr = qrToken;
    let t: string | null = null;
    try { t = localStorage.getItem(this.key(qrToken)); } catch { /* ignore */ }
    this.token.set(t);
    return t;
  }
  private saveToken(qrToken: string, t: string) {
    this.token.set(t);
    try { localStorage.setItem(this.key(qrToken), t); } catch { /* ignore */ }
  }
  clear() {
    this.token.set(null);
    this.state.set(null);
    if (this.currentQr) { try { localStorage.removeItem(this.key(this.currentQr)); } catch { /* ignore */ } }
  }

  // `ref` es el token del QR de la mesa, o "i:<token>" si se entró por un
  // link de invitación (vale sólo para la cuenta de hoy; ver createInvite).
  resolveQr(ref: string) {
    this.currentQr = ref;
    const url = ref.startsWith('i:')
      ? `${this.base}/api/public/invite/${encodeURIComponent(ref.slice(2))}/resolve`
      : `${this.base}/api/public/qr/${encodeURIComponent(ref)}/resolve`;
    return firstValueFrom(
      this.http.get<{ tenant: { slug: string; name: string }; branch: { code: string; name: string }; table: { code: string; name: string | null }; needsCaptcha: boolean }>(url)
    );
  }

  /** Link de invitación de la mesa de hoy: vence a los minutos configurados o al cerrarse la mesa. */
  createInvite() {
    return this.w(firstValueFrom(
      this.http.post<{ token: string; minutes: number; expiresAt: string }>(`${this.base}/api/session/invite`, {}, { headers: this.authHeaders() })
    ));
  }

  async startSession(qrToken: string, displayName: string, turnstileToken?: string, claim = false) {
    const ref = qrToken.startsWith('i:') ? { inviteToken: qrToken.slice(2) } : { qrToken };
    // Llaves de "soy yo" de ESTE celular (5.15): no se borran al vencer el
    // acceso; se mandan todas (el servidor sólo acepta la de esta mesa), así
    // vuelve a ser la misma persona aunque entre por el QR o por una invitación.
    const claimKeys = this.claimKeys();
    const res = await firstValueFrom(
      this.http.post<{ token: string; claimKey?: string; renamed?: boolean; session: any; participant: any; othersPresent: number; table: any; branch: any }>(
        `${this.base}/api/public/table-sessions`,
        { ...ref, displayName: displayName.trim() || undefined, turnstileToken, claim, claimKeys: claimKeys.length ? claimKeys : undefined } // sin nombre: el servidor pone "Persona N"
      )
    );
    if (res.claimKey) this.saveClaimKey(res.claimKey);
    this.saveToken(qrToken, res.token);
    this.idle.set(false);
    await this.refresh();
    return res;
  }

  private authHeaders(): Record<string, string> {
    const t = this.token();
    return t ? { Authorization: `Bearer ${t}` } : {};
  }

  // Si el token guardado ya venció (o la mesa se cerró), el backend
  // devuelve 401/404 — ahí lo limpiamos para no quedar reintentando con un
  // token muerto en cada llamada; quien use esto vuelve a mostrar la
  // pantalla de "¿cómo te llamás?" (recién ahí es inevitable un participante
  // nuevo, porque el anterior ya no es identificable).
  async refresh() {
    const t = this.token();
    if (!t) return null;
    try {
      const s = await firstValueFrom(
        this.http.get<GuestSessionState>(`${this.base}/api/session`, { headers: this.authHeaders() })
      );
      this.state.set(s);
      return s;
    } catch (e: any) {
      // 401/404 = token vencido o mesa inexistente; SESSION_CLOSED = la
      // mesa se cerró (force-close u otro) — en los tres casos el token
      // guardado ya no sirve, hay que limpiarlo.
      if (e?.status === 401 || e?.status === 404 || e?.error?.code === 'SESSION_CLOSED') this.clear();
      throw e;
    }
  }

  async addParticipant(displayName: string) {
    await this.w(firstValueFrom(
      this.http.post(`${this.base}/api/session/participants`, { displayName }, { headers: this.authHeaders() })
    ));
    return this.refresh();
  }

  async removeParticipant(participantPublicId: string) {
    await this.w(firstValueFrom(
      this.http.delete<{ removed: boolean }>(`${this.base}/api/session/participants/${participantPublicId}`, { headers: this.authHeaders() })
    ));
    return this.refresh();
  }

  async setOrderMode(orderMode: 'INDIVIDUAL' | 'GROUP') {
    await this.w(firstValueFrom(
      this.http.put(`${this.base}/api/session/order-mode`, { orderMode }, { headers: this.authHeaders() })
    ));
    return this.refresh();
  }

  /** "🙋 Llamar al mozo": avisa en Salón. Tocar de nuevo no repite el llamado. */
  async callWaiter() {
    await this.w(firstValueFrom(this.http.post(`${this.base}/api/session/call-waiter`, {}, { headers: this.authHeaders() })));
    return this.refresh();
  }

  private claimKeys(): string[] {
    try { const v = JSON.parse(localStorage.getItem('pc.claims') || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 10) : []; } catch { return []; }
  }
  private saveClaimKey(k: string) {
    const list = [k, ...this.claimKeys().filter((x) => x !== k)].slice(0, 10); // las 10 más recientes
    try { localStorage.setItem('pc.claims', JSON.stringify(list)); } catch { /* sin storage */ }
  }

  /** «No lo conozco»: avisa al personal que alguien que se sumó no es del grupo. */
  reportUnknown(participantPublicId: string) {
    return this.w(firstValueFrom(this.http.post(`${this.base}/api/session/participants/${encodeURIComponent(participantPublicId)}/report`, {}, { headers: this.authHeaders() })));
  }

  /** Cambiarse el nombre (p. ej. quien entró como "Ana 2"). */
  async renameSelf(displayName: string) {
    await this.w(firstValueFrom(this.http.patch(`${this.base}/api/session/me`, { displayName }, { headers: this.authHeaders() })));
    return this.refresh();
  }

  /** «🧾 Pedir la cuenta»: aviso al personal (no cobra). Tocar de nuevo no repite. */
  async requestBill(): Promise<{ cooldown: boolean }> {
    const r: any = await this.w(firstValueFrom(this.http.post(`${this.base}/api/session/request-bill`, {}, { headers: this.authHeaders() })));
    await this.refresh();
    return { cooldown: !!r?.cooldown };
  }

  // -------- pedidos del comensal (Fase 4) --------
  menu(tenantSlug: string, branchCode: string) {
    return firstValueFrom(this.http.get<any>(`${this.base}/api/public/menu/${tenantSlug}/${branchCode}`));
  }
  // Un pedido mandado que espera que el mozo confirme la mesa (5.31 #3) sigue
  // siendo un borrador en el servidor; acá se muestra como «HELD» (mandado,
  // no se edita) para que ninguna pantalla lo tome por el carrito.
  async myOrders() {
    const r = await firstValueFrom(this.http.get<any>(`${this.base}/api/session/orders`, { headers: this.authHeaders() }));
    if (Array.isArray(r?.mine)) r.mine = r.mine.map((o: any) => (o.held ? { ...o, status: 'HELD' } : o));
    return r;
  }
  createOrder() {
    return this.w(firstValueFrom(this.http.post<any>(`${this.base}/api/session/orders`, {}, { headers: this.authHeaders() })));
  }
  // orderId es SIEMPRE el id numérico interno del pedido (no public_id): el
  // backend gatea estas rutas por table_session_token + dueño del pedido,
  // así que exponer el id numérico acá no filtra nada entre tenants — y es
  // el mismo contrato que usan las rutas de staff. Pasar public_id rompía
  // con "Unknown column 'NaN'" (bug real encontrado en aceptación).
  addOrderItem(orderId: number, body: { productCode: string; variantCode?: string | null; modifierCodes?: string[]; qty: number; note?: string }) {
    return this.w(firstValueFrom(this.http.post<any>(`${this.base}/api/session/orders/${orderId}/items`, body, { headers: this.authHeaders() })));
  }
  updateOrderItem(orderId: number, itemId: number, qty: number) {
    return this.w(firstValueFrom(this.http.patch<any>(`${this.base}/api/session/orders/${orderId}/items/${itemId}`, { qty }, { headers: this.authHeaders() })));
  }
  removeOrderItem(orderId: number, itemId: number) {
    return this.w(firstValueFrom(this.http.delete(`${this.base}/api/session/orders/${orderId}/items/${itemId}`, { headers: this.authHeaders() })));
  }
  submitOrder(orderId: number) {
    return this.w(firstValueFrom(this.http.post<any>(`${this.base}/api/session/orders/${orderId}/submit`, {}, { headers: this.authHeaders() })));
  }
  // "Ya terminamos de pedir" — confirma TODOS los pedidos sin confirmar de
  // la mesa de una vez (no sólo los míos), para avisarle a cocina.
  closeAllOrders() {
    return this.w(firstValueFrom(this.http.post<{ submitted: number[]; held?: number[]; skipped: { orderId: number; participant: string | null; reason: string }[] }>(
      `${this.base}/api/session/orders/close-all`, {}, { headers: this.authHeaders() }
    )));
  }

  // -------- pagos del comensal (Fase 6) — sólo online; el efectivo lo cobra el mostrador
  balance() {
    return firstValueFrom(this.http.get<any>(`${this.base}/api/session/payments/balance`, { headers: this.authHeaders() }));
  }
  pay(mode: 'GROUP' | 'INDIVIDUAL') {
    return firstValueFrom(this.http.post<any>(`${this.base}/api/session/payments`, { mode }, { headers: this.authHeaders() }));
  }

  // SSE de la sesión (participantes que entran, cambios de modo). Devuelve
  // una función para cerrar el stream.
  openStream(onEvent: (type: string, data: any) => void): () => void {
    const t = this.token();
    if (!t) return () => {};
    // EventSource no permite headers → el token va como query param, sólo
    // aceptado en /api/session/stream.
    const url = `${this.base}/api/session/stream?access_token=${encodeURIComponent(t)}`;
    const es = new EventSource(url);
    const handler = (e: MessageEvent) => onEvent(e.type, safeParse(e.data));
    // Todo lo que pasa en la mesa (lo haga otro comensal, el mozo, cocina o
    // caja) llega acá: así el celular muestra lo mismo que ve el personal.
    const events = ['participant_joined', 'participant_renamed', 'participant_left', 'order_mode_changed', 'session_closed',
      'someone_ordering', 'order_confirmed', 'order_status', 'order_updated', 'order_cancelled',
      'balance_updated', 'menu_availability_changed', 'waiter_call', 'bill_request', 'table_moved', 'order_held'];
    for (const ev of events) es.addEventListener(ev, (e) => { this.liveTick.update((n) => n + 1); handler(e as MessageEvent); });
    es.onerror = () => { /* el navegador reintenta solo */ };
    return () => es.close();
  }
}

function safeParse(s: string) { try { return JSON.parse(s); } catch { return s; } }
