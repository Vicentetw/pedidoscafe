import { Component, ElementRef, OnDestroy, afterNextRender, computed, effect, inject, output, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { timeout } from 'rxjs';
import { Api } from '../api';
import { savedBranchId } from '../branch-default';
import { CurrentUserService } from '../current-user';
import { MenuCounts } from '../menu-counts';
import { Go, NoticeRow, agoText, goOf, tasksGo, thingText, titleOf } from '../notices.logic';
import { UnknownGuests } from '../unknown-guests';

interface Line { key: string; title: string; texts: string[]; sub: string; late: boolean; go: Go | null; opened?: () => void; }
const PAGE = 10;

// 🔔 Campanita (5.61, paso 3): qué hay que hacer ahora, un renglón por mesa, lo
// demorado primero. No guarda avisos: lee del servidor lo que está sin resolver
// (`GET /api/notices/list`), así que sirve aunque recién se abra la página. Se
// relee cada vez que cambian los números del menú (core/menu-counts.ts).
@Component({
  selector: 'app-notices-panel',
  template: `
    <div class="scrim" (click)="closed.emit()"></div>
    <section class="panel" role="dialog" aria-modal="true" aria-label="Avisos: lo que falta hacer" (keydown.escape)="closed.emit()">
      <header>
        <h2>🔔 Lo que falta hacer</h2>
        <button class="x" #x (click)="closed.emit()" aria-label="Cerrar avisos">✕</button>
      </header>
      @if (!rows() || failed()) {
        <!-- Éstos no dependen del servidor: se ven aunque la lista no cargue. -->
        @for (u of unknown.all(); track $index) { <p><strong>🚨 Mesa {{ u.tableCode }}: no conocen a {{ u.name }}</strong></p> }
      }
      @if (failed()) {
        <p class="err" role="alert">No se pudieron cargar los avisos. <button (click)="load()">Probar de nuevo</button></p>
      } @else if (!rows()) {
        <p class="muted">Cargando…</p>
      } @else {
        @for (l of lines().slice(0, limit()); track l.key) {
          <article class="line" [class.late]="l.late">
            <div class="txt">
              <strong>{{ l.title }}</strong>
              @for (t of l.texts; track $index) { <span>{{ t }}</span> }
              <span class="muted">{{ l.late ? '⚠ Demorado · ' : '' }}{{ l.sub }}</span>
            </div>
            @if (l.go; as g) { <button class="go" (click)="open(g, l)" [attr.aria-label]="g.label + ': ' + l.title">{{ g.label }}</button> }
          </article>
        } @empty { <p class="ok">✅ No hay nada pendiente.</p> }
        @if (lines().length > limit()) { <button class="more" (click)="limit.set(limit() + 20)">Ver más ({{ lines().length - limit() }})</button> }
      }
    </section>
  `,
  styles: [`
    .scrim { position: fixed; inset: 0; background: rgba(20, 16, 12, 0.4); z-index: 44; }
    .panel { position: fixed; top: 0; right: 0; bottom: 0; width: min(420px, 100vw); box-sizing: border-box; z-index: 45; overflow-y: auto; background: var(--surface); box-shadow: var(--shadow-2);
      padding: calc(12px + env(safe-area-inset-top)) 14px calc(16px + env(safe-area-inset-bottom)); }
    header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
    h2 { margin: 0; font-size: 1.25rem; }
    .x { border: none; background: transparent; font-size: 1.4rem; min-width: 48px; min-height: 48px; }
    .line { display: flex; align-items: center; gap: 10px; border: 1px solid var(--border); border-left: 6px solid var(--border); border-radius: var(--radius); padding: 10px 12px; margin-bottom: 8px; }
    .line.late { border-left-color: var(--danger); }
    .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; font-size: 1.05rem; }
    .txt strong { font-size: 1.15rem; }
    .go { min-height: 48px; }
    .more { width: 100%; min-height: 48px; }
    .ok { font-size: 1.15rem; }
  `],
})
export class NoticesPanel implements OnDestroy {
  private readonly api = inject(Api);
  private readonly cu = inject(CurrentUserService);
  private readonly router = inject(Router);
  private readonly counts = inject(MenuCounts);
  readonly unknown = inject(UnknownGuests);
  private readonly x = viewChild<ElementRef<HTMLElement>>('x');
  private readonly before = document.activeElement as HTMLElement | null; // a dónde vuelve el foco
  readonly closed = output<void>();

  readonly rows = signal<NoticeRow[] | null>(null);
  readonly failed = signal(false);
  readonly limit = signal(PAGE);
  private branchId: number | null = null;
  private busy = false;
  private again = false;
  private gone = false;

  /** Los del servidor y, en un renglón cada uno, lo sin empezar de Cocina y Conciliación. */
  readonly lines = computed<Line[]>(() => {
    const me = this.cu.profile()?.id;
    const can = (p: string) => this.cu.hasPermission(p);
    const admin = this.router.url.startsWith('/admin');
    const out: Line[] = (this.rows() ?? []).map((r) => ({
      key: r.key, title: titleOf(r), texts: r.things.map(thingText), late: r.late, go: goOf(r, can, this.branchId, admin),
      sub: agoText(r.minutes) + (r.waiterUserId ? (r.waiterUserId === me ? ' · tu mesa' : ` · mozo ${r.waiterName}`) : ''),
    }));
    const s = this.counts.summary();
    const extra: Line[] = [];
    if (s?.kitchen?.count) {
      extra.push({ key: 'kitchen', title: 'Cocina', texts: [`🍳 ${s.kitchen.count} sin empezar`], sub: 'todas las estaciones', late: s.kitchen.late, go: { label: 'Ver cocina', path: '/staff/cocina', query: {} } });
    }
    if (s?.caja?.cases) {
      extra.push({ key: 'recon', title: 'Conciliación', texts: [`💵 ${s.caja.cases} para resolver`], sub: 'plata para revisar', late: false,
        go: tasksGo(this.branchId, admin) });
    }
    const cut = out.filter((l) => l.late).length;
    // «No lo conozco» no lo guarda el servidor: sale de esta pestaña, siempre primero.
    const strangers: Line[] = this.unknown.all().map((u) => ({
      key: `u${u.sessionId}${u.name}`, title: `Mesa ${u.tableCode}`, texts: [`🚨 no conocen a ${u.name}`], sub: u.by ? `avisó ${u.by}` : 'avisó un cliente', late: false,
      go: { label: 'Ver mesa', path: '/staff/mesas', query: { sesion: u.sessionId, sucursal: u.branchId } }, opened: () => this.unknown.dismiss(u),
    }));
    return [...strangers, ...out.slice(0, cut), ...extra.filter((l) => l.late), ...out.slice(cut), ...extra.filter((l) => !l.late)];
  });

  constructor() {
    afterNextRender(() => this.x()?.nativeElement.focus());
    effect(() => { this.counts.summary(); untracked(() => this.load()); });
  }

  ngOnDestroy() { this.gone = true; if (this.before?.isConnected) this.before.focus(); }

  /** De a una lectura: si llega otro cambio mientras tanto, se repite al terminar. */
  load() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    const done = () => { this.busy = false; if (this.again && !this.gone) { this.again = false; this.load(); } };
    const b = savedBranchId(this.cu);
    this.api.get<{ branchId: number | null; data: NoticeRow[] }>(`/api/notices/list${b ? `?branchId=${b}` : ''}`).pipe(timeout(15_000)).subscribe({
      next: (r) => { this.branchId = r.branchId; this.failed.set(false); this.rows.set(r.data); done(); },
      error: () => { this.failed.set(true); done(); },
    });
  }

  open(g: Go, l: Line) {
    l.opened?.();
    this.closed.emit();
    // `abrir` cambia cada vez: así el enlace anda aunque ya se esté en esa pantalla.
    this.router.navigate([g.path], { queryParams: { ...g.query, abrir: Date.now() } });
  }
}
