import { Component, EventEmitter, Input, OnInit, Output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { thumbUrl } from '../../core/image-utils';
import { PesosPipe } from '../../core/labels';

export interface SheetProduct {
  code: string; name: string; description?: string | null; price: string; currency: string; available: boolean;
  imageUrl?: string | null; variants: { code: string; name: string; price: string; isDefault?: boolean }[];
}

// Detalle del producto para el comensal (estilo apps de delivery): foto
// grande, descripción, variante, cantidad − n +, aclaración y "Agregar".
// Hoja desde abajo en celular, diálogo centrado en pantallas grandes.
// Los precios que muestra son orientativos: el que cobra lo calcula
// siempre el backend.
@Component({
  selector: 'app-product-sheet',
  imports: [FormsModule, PesosPipe],
  template: `
    <!-- Detalle del producto (estilo apps de delivery): foto grande,
         descripción, variante, cantidad, aclaración y "Agregar". -->
    <div class="sheet-backdrop" (click)="close.emit()"></div>
    <div class="sheet" role="dialog" aria-modal="true" [attr.aria-label]="product.name" (keydown.escape)="close.emit()">
      <button class="sheet-close" (click)="close.emit()" aria-label="Cerrar">✕</button>
      @if (product.imageUrl) {
        <img class="sheet-img" [src]="thumb(product.imageUrl, 600)" [alt]="product.description || product.name" width="600" height="450" decoding="async" />
      } @else {
        <div class="sheet-img sheet-icon">{{ icon || '🍽️' }}</div>
      }
      <div class="sheet-body">
        <h3 class="sheet-name">{{ product.name }}</h3>
        @if (product.description) { <p class="sheet-desc">{{ product.description }}</p> }
        <div class="sheet-price">{{ unitPrice() | pesos }}</div>

        @if (product.variants.length) {
          <div class="sheet-section">
            <div class="sheet-label">Elegí una opción</div>
            @for (vr of product.variants; track vr.code) {
              <label class="opt" [class.on]="dVariant() === vr.code">
                <input type="radio" name="variant" [checked]="dVariant() === vr.code" (change)="dVariant.set(vr.code)" />
                <span class="opt-name">{{ vr.name }}</span>
                <span class="muted">{{ vr.price | pesos }}</span>
              </label>
            }
          </div>
        }

        <div class="sheet-section">
          <div class="sheet-label">Aclaraciones <span class="muted">(opcional)</span></div>
          <textarea rows="2" maxlength="300" placeholder="Ej.: sin azúcar, bien caliente…" [(ngModel)]="note"></textarea>
        </div>
      </div>
      @if (error) { <p class="sheet-err">{{ error }}</p> }
      <div class="sheet-foot">
        @if (product.available) {
          <div class="stepper" role="group" aria-label="Cantidad">
            <button type="button" (click)="dQty.set(dQty() - 1)" [disabled]="dQty() <= 1" aria-label="Uno menos">−</button>
            <span aria-live="polite">{{ dQty() }}</span>
            <button type="button" (click)="dQty.set(dQty() + 1)" [disabled]="dQty() >= 99" aria-label="Uno más">+</button>
          </div>
          <button class="primary sheet-add" [disabled]="busy || (product.variants.length > 0 && !dVariant())" (click)="confirm()">
            {{ busy ? 'Agregando…' : 'Agregar ' + dQty() }} · {{ lineTotal() | pesos }}
          </button>
        } @else {
          <span class="badge">Sin stock</span>
        }
      </div>
    </div>
  `,
  styles: [`
    /* detalle del producto: hoja desde abajo en celular, diálogo centrado en pantallas grandes */
    .sheet-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 1000; }
    .sheet {
      position: fixed; z-index: 1001; left: 0; right: 0; bottom: 0; max-height: 92dvh;
      display: flex; flex-direction: column; background: var(--surface);
      border-radius: 16px 16px 0 0; overflow: hidden; box-shadow: 0 -8px 30px rgba(0,0,0,.25);
      animation: sheet-up .18s ease-out;
    }
    @media (min-width: 640px) {
      .sheet { left: 50%; right: auto; bottom: auto; top: 50%; width: 460px; transform: translate(-50%, -50%); border-radius: 16px; animation: none; }
    }
    @keyframes sheet-up { from { transform: translateY(30%); opacity: .4; } to { transform: none; opacity: 1; } }
    .sheet-close {
      position: absolute; top: 10px; right: 10px; z-index: 2; width: 36px; height: 36px; min-height: 36px; padding: 0;
      border-radius: 50%; border: none; background: rgba(255,255,255,.95); color: #1a1a1a; font-size: 1.1rem; font-weight: 700; box-shadow: 0 1px 4px rgba(0,0,0,.2);
    }
    .sheet-img { width: 100%; aspect-ratio: 4 / 3; height: auto; object-fit: cover; display: block; background: var(--surface-2); flex-shrink: 0; max-height: 40dvh; }
    .sheet-icon { display: grid; place-items: center; font-size: 4rem; aspect-ratio: 16 / 7; }
    .sheet-body { padding: 14px 16px 4px; overflow-y: auto; }
    .sheet-name { margin: 0 0 4px; font-size: 1.2rem; }
    .sheet-desc { margin: 0 0 8px; color: var(--muted); font-size: 1rem; }
    .sheet-price { font-weight: 700; color: var(--primary); }
    .sheet-section { margin-top: 14px; }
    .sheet-label { font-weight: 600; font-size: .9rem; margin-bottom: 6px; }
    .opt { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); margin-bottom: 6px; cursor: pointer; }
    .opt.on { border-color: var(--primary); background: var(--primary-soft); }
    .opt-name { flex: 1; }
    .opt input { flex: 0 0 auto; width: 22px; height: 22px; min-height: 0; margin: 0; padding: 0; accent-color: var(--primary); }
    .opt .muted { white-space: nowrap; }
    .sheet textarea { width: 100%; resize: none; }
    .sheet-foot { display: flex; align-items: center; gap: 12px; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); border-top: 1px solid var(--border); }
    .stepper { display: flex; align-items: center; gap: 4px; border: 1px solid var(--border); border-radius: 999px; padding: 2px; }
    .stepper button { width: 38px; height: 38px; min-height: 38px; padding: 0; border: none; border-radius: 50%; background: var(--surface-2); font-size: 1.25rem; line-height: 1; }
    .stepper span { min-width: 26px; text-align: center; font-weight: 700; }
    .sheet-err { color: var(--danger); font-size: .88rem; margin: 0; padding: 8px 16px 0; }
    .sheet-add { flex: 1; min-height: 46px; }
  `],
})
export class ProductSheet implements OnInit {
  @Input({ required: true }) product!: SheetProduct;
  @Input() icon: string | null = null;
  @Input() busy = false;
  @Input() error = '';
  @Output() add = new EventEmitter<{ variantCode: string | null; qty: number; note?: string }>();
  @Output() close = new EventEmitter<void>();

  readonly thumb = thumbUrl;
  readonly dQty = signal(1);
  readonly dVariant = signal<string | null>(null);
  note = '';

  ngOnInit() {
    const def = this.product.variants.find((v) => v.isDefault) ?? this.product.variants[0];
    this.dVariant.set(def ? def.code : null);
  }
  unitPrice(): string {
    const v = this.product.variants.find((x) => x.code === this.dVariant());
    return v ? v.price : this.product.price;
  }
  lineTotal(): string {
    const cents = Math.round(Number(this.unitPrice()) * 100) * this.dQty();
    return (cents / 100).toFixed(2);
  }
  confirm() {
    this.add.emit({ variantCode: this.dVariant(), qty: this.dQty(), note: this.note.trim() || undefined });
  }
}
