import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnDestroy, Output, ViewChild, signal } from '@angular/core';
import { PHOTO_ASPECT, PhotoBackground, drawFramed, framedToBlob, loadOriented, rotate90 } from '../../core/image-utils';

// Editor de recorte de la foto del producto, antes de subirla.
// Marco fijo 4:3 (la misma proporción con la que se muestra en todo el
// menú: lo que queda dentro del marco es exactamente lo que ve el cliente).
// Arrastrar = mover · barra / rueda / pellizco = zoom · botón = girar 90°.
// Se puede achicar hasta ver la foto entera (y algo más): el espacio que
// sobra se rellena con el fondo elegido (blanco, negro o difuminado).
@Component({
  selector: 'app-photo-cropper',
  template: `
    <div class="backdrop" (click)="cancel.emit()"></div>
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Ajustar foto">
      <h3>Ajustar foto</h3>
      <p class="muted small">Arrastrá para ubicarla y usá el zoom para agrandar o achicar. Lo que queda dentro del marco es lo que se ve en el menú.</p>
      <div #frame class="frame"
           (pointerdown)="down($event)" (pointermove)="move($event)" (pointerup)="up($event)" (pointercancel)="up($event)"
           (wheel)="wheel($event)">
        <canvas #view></canvas>
        @if (loading()) { <div class="loading">Cargando…</div> }
      </div>
      <div class="controls">
        <span aria-hidden="true">−</span>
        <input type="range" [min]="minZoom()" max="4" step="0.01" [value]="zoom()" (input)="setZoom(+$any($event.target).value)" aria-label="Zoom" />
        <span aria-hidden="true">+</span>
      </div>
      <div class="controls wrap">
        <button type="button" (click)="fitWhole()" [disabled]="loading()">Ver entera</button>
        <button type="button" (click)="fill()" [disabled]="loading()">Llenar marco</button>
        <button type="button" (click)="rotate()" [disabled]="loading()" aria-label="Girar 90 grados">↻ Girar</button>
      </div>
      <div class="controls wrap bg">
        <span class="muted small">Fondo:</span>
        @for (b of backgrounds; track b.v) {
          <button type="button" class="chip" [class.on]="bg() === b.v" (click)="setBg(b.v)">{{ b.label }}</button>
        }
      </div>
      @if (error()) { <p class="err">{{ error() }}</p> }
      <div class="actions">
        <button type="button" (click)="cancel.emit()">Cancelar</button>
        <button type="button" class="primary" [disabled]="loading() || busy()" (click)="confirm()">{{ busy() ? 'Preparando…' : 'Usar foto' }}</button>
      </div>
    </div>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.55); z-index: 1000; }
    .dialog {
      position: fixed; z-index: 1001; left: 50%; top: 50%; transform: translate(-50%, -50%);
      width: min(420px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); overflow: auto;
      background: var(--surface); border-radius: var(--radius-md, 12px); padding: 16px; box-shadow: 0 10px 40px rgba(0,0,0,.3);
    }
    h3 { margin: 0 0 4px; }
    .small { font-size: .82rem; margin: 0 0 10px; }
    .frame {
      position: relative; width: 100%; aspect-ratio: 4 / 3; overflow: hidden; border-radius: 10px;
      background: #222; touch-action: none; cursor: grab; user-select: none;
    }
    .frame:active { cursor: grabbing; }
    canvas { width: 100%; height: 100%; display: block; }
    .loading { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; }
    .controls { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
    .controls input { flex: 1; }
    .controls.wrap { flex-wrap: wrap; margin-top: 8px; }
    .controls.bg { gap: 6px; }
    .controls .small { margin: 0; }
    .chip { padding: .3rem .7rem; font-size: .82rem; border-radius: 999px; }
    .chip.on { background: var(--primary); color: var(--primary-contrast); border-color: var(--primary); }
    .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
    .err { color: var(--danger); font-size: .85rem; }
  `],
})
export class PhotoCropper implements AfterViewInit, OnDestroy {
  @Input({ required: true }) file!: File;
  @Output() done = new EventEmitter<Blob>();
  @Output() cancel = new EventEmitter<void>();

  @ViewChild('frame', { static: true }) frameRef!: ElementRef<HTMLDivElement>;
  @ViewChild('view', { static: true }) viewRef!: ElementRef<HTMLCanvasElement>;

  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly zoom = signal(1);
  readonly minZoom = signal(0.5);
  readonly bg = signal<PhotoBackground>('white');
  readonly backgrounds: { v: PhotoBackground; label: string }[] = [
    { v: 'white', label: 'Blanco' }, { v: 'black', label: 'Negro' }, { v: 'blur', label: 'Difuminado' },
  ];

  private src: HTMLCanvasElement | null = null;
  private W = 0; private H = 0;           // tamaño del marco en px CSS
  private x = 0; private y = 0;           // esquina sup. izq. de la foto en el marco
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private ro?: ResizeObserver;

  async ngAfterViewInit() {
    try {
      this.src = await loadOriented(this.file);
      this.measure();
      this.updateMinZoom();
      this.center();
      this.ro = new ResizeObserver(() => { const cx = this.focus(); this.measure(); this.refocus(cx); });
      this.ro.observe(this.frameRef.nativeElement);
    } catch (e: any) {
      this.error.set(e?.message ?? 'No se pudo leer la foto.');
    } finally {
      this.loading.set(false);
    }
  }
  ngOnDestroy() { this.ro?.disconnect(); }

  // ---- geometría
  private baseScale() { return this.src ? Math.max(this.W / this.src.width, this.H / this.src.height) : 1; }
  private scale() { return this.baseScale() * this.zoom(); }
  private measure() {
    const r = this.frameRef.nativeElement.getBoundingClientRect();
    this.W = r.width; this.H = r.width / PHOTO_ASPECT;
    const dpr = window.devicePixelRatio || 1;
    const c = this.viewRef.nativeElement;
    c.width = Math.round(this.W * dpr); c.height = Math.round(this.H * dpr);
  }
  private center() {
    if (!this.src) return;
    const s = this.scale();
    this.x = (this.W - this.src.width * s) / 2;
    this.y = (this.H - this.src.height * s) / 2;
    this.clampAndDraw();
  }
  /** Punto de la foto (en coords. del original) que está en el centro del marco. */
  private focus() {
    const s = this.scale();
    return { fx: (this.W / 2 - this.x) / s, fy: (this.H / 2 - this.y) / s };
  }
  private refocus(f: { fx: number; fy: number }) {
    const s = this.scale();
    this.x = this.W / 2 - f.fx * s;
    this.y = this.H / 2 - f.fy * s;
    this.clampAndDraw();
  }
  /** zoom 1 = llena el marco. "Entera" = la foto completa adentro; se permite achicar un 20% más (margen). */
  private fitZoom() {
    if (!this.src) return 1;
    const contain = Math.min(this.W / this.src.width, this.H / this.src.height);
    return contain / this.baseScale();
  }
  private updateMinZoom() { this.minZoom.set(Math.min(1, this.fitZoom()) * 0.8); }
  private clampAndDraw() {
    if (!this.src) return;
    const s = this.scale();
    const iw = this.src.width * s, ih = this.src.height * s;
    // En cada eje: si la foto es más grande que el marco, no deja huecos;
    // si es más chica, se puede mover pero sin salirse del marco.
    this.x = iw >= this.W ? Math.min(0, Math.max(this.W - iw, this.x)) : Math.max(0, Math.min(this.W - iw, this.x));
    this.y = ih >= this.H ? Math.min(0, Math.max(this.H - ih, this.y)) : Math.max(0, Math.min(this.H - ih, this.y));
    const c = this.viewRef.nativeElement;
    const ctx = c.getContext('2d')!;
    const dpr = c.width / (this.W || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    drawFramed(ctx, this.src, this.x, this.y, s, this.W, this.H, this.bg());
    // guías de tercios, suaves
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (const k of [1, 2]) {
      ctx.moveTo((this.W * k) / 3, 0); ctx.lineTo((this.W * k) / 3, this.H);
      ctx.moveTo(0, (this.H * k) / 3); ctx.lineTo(this.W, (this.H * k) / 3);
    }
    ctx.stroke();
  }

  // ---- interacción
  setZoom(z: number) {
    const f = this.focus();
    this.zoom.set(Math.min(4, Math.max(this.minZoom(), z)));
    this.refocus(f);
  }
  wheel(ev: WheelEvent) {
    ev.preventDefault();
    this.setZoom(this.zoom() * (ev.deltaY < 0 ? 1.08 : 1 / 1.08));
  }
  down(ev: PointerEvent) {
    (ev.target as Element).setPointerCapture?.(ev.pointerId);
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size === 2) this.pinchDist = this.dist();
  }
  move(ev: PointerEvent) {
    const prev = this.pointers.get(ev.pointerId);
    if (!prev) return;
    const cur = { x: ev.clientX, y: ev.clientY };
    this.pointers.set(ev.pointerId, cur);
    if (this.pointers.size === 1) {
      this.x += cur.x - prev.x; this.y += cur.y - prev.y;
      this.clampAndDraw();
    } else if (this.pointers.size === 2 && this.pinchDist > 0) {
      const d = this.dist();
      this.setZoom(this.zoom() * (d / this.pinchDist));
      this.pinchDist = d;
    }
  }
  up(ev: PointerEvent) {
    this.pointers.delete(ev.pointerId);
    this.pinchDist = this.pointers.size === 2 ? this.dist() : 0;
  }
  private dist() {
    const [a, b] = [...this.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  rotate() {
    if (!this.src) return;
    this.src = rotate90(this.src);
    this.updateMinZoom();
    this.zoom.set(1);
    this.center();
  }
  fitWhole() { this.zoom.set(Math.min(1, this.fitZoom())); this.center(); }
  fill() { this.zoom.set(1); this.center(); }
  setBg(b: PhotoBackground) { this.bg.set(b); this.clampAndDraw(); }

  async confirm() {
    if (!this.src) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const s = this.scale();
      const blob = await framedToBlob(this.src, this.x, this.y, s, this.W, this.H, this.bg());
      this.done.emit(blob);
    } catch (e: any) {
      this.error.set(e?.message ?? 'No se pudo preparar la foto.');
    } finally {
      this.busy.set(false);
    }
  }
}
