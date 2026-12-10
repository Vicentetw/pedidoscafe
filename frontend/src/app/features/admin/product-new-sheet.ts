import { Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { PhotoCropper } from './photo-cropper';

interface Category { id: number; name: string; }

/**
 * Panel "Nuevo producto" (pedido del dueño 2026-12-09): todo en un paso —
 * nombre, precio, categoría, descripción, foto (con el mismo recorte) y stock.
 * Crea el producto y después sube la foto: si la foto falla, el producto
 * queda creado y se avisa (se puede subir desde "editar").
 * El código es opcional (se arma solo desde el nombre).
 */
@Component({
  selector: 'app-product-new-sheet',
  imports: [FormsModule, PhotoCropper],
  template: `
    <div class="backdrop" (click)="close.emit()"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="np-title">
      <h2 id="np-title">Nuevo producto</h2>

      <label>Nombre
        <input [(ngModel)]="name" placeholder="Ej.: Café con leche" autocomplete="off" />
      </label>
      <label>Precio $
        <input type="number" min="0" step="0.01" inputmode="decimal" [(ngModel)]="price" />
      </label>
      <label>Categoría
        <select [(ngModel)]="categoryId">
          @for (c of categories; track c.id) { <option [ngValue]="c.id">{{ c.name }}</option> }
        </select>
      </label>
      <label>Descripción <span class="muted">(opcional)</span>
        <textarea rows="2" maxlength="1000" [(ngModel)]="description" placeholder="Ej.: Con leche espumada"></textarea>
      </label>

      <div class="photo">
        @if (previewUrl()) {
          <img [src]="previewUrl()" alt="Foto elegida" width="128" height="96" />
        } @else {
          <div class="photo-empty">Sin foto</div>
        }
        <div class="photo-actions">
          <label class="btn-file">
            {{ blob() ? 'Cambiar foto' : '📷 Agregar foto' }}
            <input type="file" accept="image/*" (change)="pick($event)" hidden />
          </label>
          @if (blob()) { <button type="button" class="link danger" (click)="clearPhoto()">Quitar foto</button> }
          <span class="muted small">Opcional. Antes de guardarla podés moverla y hacer zoom.</span>
        </div>
      </div>

      <label class="chk"><input type="checkbox" [(ngModel)]="trackStock" /> Controlar stock</label>
      @if (trackStock) {
        <label>Cantidad disponible
          <input type="number" min="0" step="1" inputmode="numeric" [(ngModel)]="stockQty" />
        </label>
      }

      <details class="more">
        <summary>Más opciones</summary>
        <label>Código <span class="muted">(opcional; si no lo ponés se arma solo)</span>
          <input [(ngModel)]="code" placeholder="Ej.: cafe-leche" autocapitalize="off" autocomplete="off" />
        </label>
      </details>

      @if (error()) { <p class="err" role="alert">{{ error() }}</p> }

      <div class="actions">
        <button type="button" (click)="close.emit()" [disabled]="saving()">Cancelar</button>
        <button type="button" class="primary" (click)="save()" [disabled]="saving()">{{ saving() ? 'Guardando…' : 'Guardar producto' }}</button>
      </div>
    </div>

    @if (cropFile(); as f) {
      <app-photo-cropper [file]="f" (done)="onCropped($event)" (cancel)="cropFile.set(null)" />
    }
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.55); z-index: 900; }
    .sheet {
      position: fixed; z-index: 901; left: 50%; top: 50%; transform: translate(-50%, -50%);
      width: min(520px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow-y: auto;
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 18px; display: grid; gap: 12px;
    }
    h2 { margin: 0; }
    label { display: grid; gap: 4px; font-weight: 600; }
    input, select, textarea { min-height: 44px; font-size: 1rem; }
    .chk { display: flex; align-items: center; gap: 8px; }
    .chk input { width: 22px; height: 22px; min-height: 0; }
    .photo { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .photo img, .photo-empty { width: 128px; height: 96px; border-radius: 10px; object-fit: cover; border: 1px solid var(--border); background: var(--surface-2); }
    .photo-empty { display: grid; place-items: center; color: var(--muted); font-size: .85rem; }
    .photo-actions { display: grid; gap: 6px; justify-items: start; }
    .btn-file { display: inline-block; cursor: pointer; padding: .6rem 1rem; border-radius: var(--radius-sm); background: var(--primary); color: var(--primary-contrast); font-weight: 600; }
    button.link { border: none; background: none; color: var(--primary); padding: 2px 4px; }
    button.link.danger { color: var(--danger); }
    .more summary { cursor: pointer; color: var(--muted); min-height: 32px; }
    .more label { margin-top: 8px; }
    .err { color: var(--danger); font-weight: 600; margin: 0; }
    .actions { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
    .actions button { min-height: 48px; min-width: 120px; }
    .small { font-size: .82rem; }
  `],
})
export class ProductNewSheet implements OnInit {
  private readonly api = inject(Api);

  @Input({ required: true }) categories: Category[] = [];
  @Input({ required: true }) defaultCategoryId!: number;
  /** El producto creado, y si hubo un problema con la foto (el producto queda igual). */
  @Output() created = new EventEmitter<{ product: any; photoError: string | null }>();
  @Output() close = new EventEmitter<void>();

  name = '';
  price: number | null = null;
  categoryId: number | null = null;
  description = '';
  trackStock = false;
  stockQty: number | null = null;
  code = '';

  readonly blob = signal<Blob | null>(null);
  readonly previewUrl = signal<string | null>(null);
  readonly cropFile = signal<File | null>(null);
  readonly saving = signal(false);
  readonly error = signal('');

  ngOnInit() { this.categoryId = this.defaultCategoryId; }

  pick(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) this.cropFile.set(file);
  }
  onCropped(b: Blob) {
    this.cropFile.set(null);
    this.setPreview(b);
  }
  clearPhoto() { this.setPreview(null); }
  private setPreview(b: Blob | null) {
    const old = this.previewUrl();
    if (old) URL.revokeObjectURL(old);
    this.blob.set(b);
    this.previewUrl.set(b ? URL.createObjectURL(b) : null);
  }

  save() {
    this.error.set('');
    const name = this.name.trim();
    if (name.length < 2) { this.error.set('Escribí el nombre del producto (al menos 2 letras).'); return; }
    if (this.price == null || !(Number(this.price) >= 0)) { this.error.set('Poné el precio del producto.'); return; }
    if (this.trackStock && (this.stockQty == null || !Number.isInteger(Number(this.stockQty)) || Number(this.stockQty) < 0)) {
      this.error.set('Poné cuántos hay disponibles (un número entero, 0 o más).'); return;
    }
    const body: any = { categoryId: this.categoryId, name, basePrice: Number(this.price) };
    if (this.description.trim()) body.description = this.description.trim();
    if (this.code.trim()) body.code = this.code.trim();
    if (this.trackStock) { body.trackStock = true; body.stockQty = Number(this.stockQty); }
    this.saving.set(true);
    this.api.post<any>('/api/catalog/products', body).subscribe({
      next: (product) => {
        const b = this.blob();
        if (!b) { this.done(product, null); return; }
        this.api.put<any>(`/api/catalog/products/${product.id}/image`, b).subscribe({
          next: (p) => this.done(p, null),
          error: (e) => this.done(product, e?.error?.error ?? 'No se pudo subir la foto.'),
        });
      },
      error: (e) => {
        this.saving.set(false);
        const details: { message: string }[] | undefined = e?.error?.details;
        this.error.set(details?.length ? details.map((d) => d.message).join(' ') : (e?.error?.error ?? 'No se pudo crear el producto.'));
      },
    });
  }
  private done(product: any, photoError: string | null) {
    this.saving.set(false);
    this.setPreview(null);
    this.created.emit({ product, photoError });
  }
}
