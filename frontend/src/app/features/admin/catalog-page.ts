import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { thumbUrl } from '../../core/image-utils';
import { PhotoCropper } from './photo-cropper';
import { ScreenHelp } from '../../core/help/screen-help';

interface Menu { id: number; code: string; name: string; branch_id: number | null; }
interface Category { id: number; menu_id: number; code: string; name: string; }
interface Product {
  id: number; category_id: number; code: string; name: string;
  base_price: string; currency: string; is_active: boolean;
  track_stock: boolean; stock_qty: number | null; stock_min: number | null;
  image_url: string | null;
}

@Component({
  selector: 'app-catalog-page',
  imports: [ScreenHelp, FormsModule, PhotoCropper],
  template: `
    <div class="page-head"><h1>Menú</h1><app-screen-help id="admin-menu" /></div>
    @if (error() && !errWhere()) { <p class="err">{{ error() }}</p> }

    <div class="card">
      <h3>Menús</h3>
      <ul>
        @for (m of menus(); track m.id) {
          <li>
            <button class="link" [class.sel]="m.id === selMenu()?.id" (click)="pickMenu(m)">{{ m.name }}</button>
            <span class="muted">({{ m.code }}{{ m.branch_id ? ' · sucursal ' + m.branch_id : ' · global' }})</span>
          </li>
        } @empty { <li class="muted">Sin menús.</li> }
      </ul>
      @if (canManage()) {
        <div class="row">
          <input placeholder="Nombre del menú" [(ngModel)]="newMenuName" />
          <button class="primary" (click)="addMenu()">Agregar menú</button>
        </div>
        @if (errWhere() === 'menu') { <p class="err">{{ error() }}</p> }
      }
    </div>

    @if (selMenu()) {
      <div class="card">
        <h3>Categorías de "{{ selMenu()!.name }}"</h3>
        <ul>
          @for (c of categories(); track c.id) {
            <li>
              <button class="link" [class.sel]="c.id === selCat()?.id" (click)="pickCat(c)">{{ c.name }}</button>
              <span class="muted">({{ c.code }})</span>
            </li>
          } @empty { <li class="muted">Sin categorías.</li> }
        </ul>
        @if (canManage()) {
          <div class="row">
            <input placeholder="Nombre de la categoría" [(ngModel)]="newCatName" />
            <button class="primary" (click)="addCat()">Agregar categoría</button>
          </div>
          @if (errWhere() === 'cat') { <p class="err">{{ error() }}</p> }
        }
      </div>
    }

    @if (selCat()) {
      <div class="card">
        <h3>Productos de "{{ selCat()!.name }}"</h3>
        <input class="search" placeholder="🔎 Buscar por nombre o código…" [(ngModel)]="search" />
        <table style="width:100%; border-collapse:collapse;">
          <thead><tr><th class="col-code">Código</th><th>Nombre</th><th>Precio</th><th>Estado</th><th class="col-stock">Stock</th><th></th></tr></thead>
          <tbody>
            @for (p of filteredProducts(); track p.id) {
              <tr>
                <td class="col-code">{{ p.code }}</td>
                <td>
                  @if (canManage()) {
                    <button class="link pname" [attr.aria-expanded]="editingId() === p.id" (click)="toggleEdit(p)">
                      @if (p.image_url) { <img class="pthumb" [src]="thumb(p.image_url, 40)" alt="" width="40" height="30" loading="lazy" decoding="async" /> }
                      {{ p.name }}
                    </button>
                  } @else {
                    <span class="pname">
                      @if (p.image_url) { <img class="pthumb" [src]="thumb(p.image_url, 40)" alt="" width="40" height="30" loading="lazy" decoding="async" /> }
                      {{ p.name }}
                    </span>
                  }
                </td><td>{{ p.currency }} {{ p.base_price }}</td>
                <td>
                  @if (!p.is_active) { <span class="badge">Oculto</span> }
                  @else if (p.track_stock && (p.stock_qty ?? 0) <= 0) { <span class="badge badge-danger">Agotado</span> }
                  @else if (p.track_stock && p.stock_min != null && (p.stock_qty ?? 0) <= p.stock_min) { <span class="badge badge-warning">Queda poco</span> }
                  @else { <span class="badge badge-success">Visible</span> }
                </td>
                <td class="col-stock">{{ p.track_stock ? (p.stock_qty ?? 0) : '—' }}</td>
                <td>
                  @if (canManage()) {
                    <button class="link" (click)="toggleEdit(p)">{{ editingId() === p.id ? 'cerrar' : 'editar' }}</button>
                  }
                </td>
              </tr>
              @if (editingId() === p.id) {
                <tr class="edit-row">
                  <td colspan="6">
                    <div class="edit-form">
                      <label class="grow">Nombre <input [(ngModel)]="edName" /></label>
                      @if (canPrice()) {
                        <label>Precio $ <input type="number" min="0" step="0.01" [(ngModel)]="edPrice" style="width:110px" /></label>
                      }
                    </div>
                    <div class="edit-form">
                      <label><input type="checkbox" [(ngModel)]="edIsActive" /> Mostrar en el menú</label>
                      <label><input type="checkbox" [(ngModel)]="edTrackStock" /> Controlar stock</label>
                      @if (edTrackStock) {
                        <label>Cantidad disponible <input type="number" min="0" [(ngModel)]="edStockQty" style="width:80px" /></label>
                        <label>Avisar cuando quede <input type="number" min="0" [(ngModel)]="edStockMin" style="width:80px" /></label>
                      }
                      <button class="primary" [disabled]="savingEdit()" (click)="saveEdit(p)">Guardar</button>
                    </div>
                    @if (errWhere() === 'edit') { <p class="err">{{ error() }}</p> }
                    <div class="photo-edit">
                      @if (p.image_url) {
                        <img class="photo-prev" [src]="thumb(p.image_url, 128)" alt="Foto de {{ p.name }}" width="128" height="96" />
                      } @else {
                        <div class="photo-prev photo-empty">Sin foto</div>
                      }
                      <div class="photo-actions">
                        <label class="btn-file" [class.disabled]="uploading()">
                          {{ uploading() ? 'Subiendo…' : (p.image_url ? 'Cambiar foto' : 'Agregar foto') }}
                          <input type="file" accept="image/*" [disabled]="uploading()" (change)="pickPhoto(p, $event)" hidden />
                        </label>
                        @if (p.image_url && !uploading()) {
                          <button class="link" (click)="adjustPhoto(p)">Ajustar foto</button>
                          <button class="link danger" (click)="removePhoto(p)">Quitar foto</button>
                        }
                        <span class="muted small">Antes de subirla podés moverla, hacer zoom y girarla. Se achica sola.</span>
                      </div>
                    </div>
                    <div class="del-row">
                      @if (confirmDelId() === p.id) {
                        <span>¿Eliminar "{{ p.name }}" del menú?</span>
                        <button class="danger-btn" [disabled]="savingEdit()" (click)="deleteProduct(p)">Sí, eliminar</button>
                        <button (click)="confirmDelId.set(null)">No</button>
                      } @else {
                        <button class="link danger" (click)="confirmDelId.set(p.id)">🗑 Eliminar producto</button>
                      }
                    </div>
                  </td>
                </tr>
              }
            } @empty { <tr><td colspan="6" class="muted">Sin productos{{ search ? ' que coincidan.' : '.' }}</td></tr> }
          </tbody>
        </table>
        @if (canManage()) {
          <div class="row">
            <input placeholder="Nombre del producto" [(ngModel)]="npName" />
            <input placeholder="Precio" type="number" [(ngModel)]="npPrice" style="max-width:120px" />
            <button class="primary" (click)="addProduct()">Agregar producto</button>
          </div>
          @if (errWhere() === 'prod') { <p class="err">{{ error() }}</p> }
        }
      </div>
    }

    @if (cropping(); as c) {
      <app-photo-cropper [file]="c.file" (done)="onCropped($event)" (cancel)="cropping.set(null)" />
    }
  `,
  styles: [`
    .card { margin-bottom: 16px; }
    .row { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; }
    .row input { max-width: 200px; }
    button.link { border:none; background:none; color:var(--primary); padding:2px 4px; }
    button.link.sel { font-weight:700; text-decoration:underline; }
    ul { padding-left: 18px; }
    .search { max-width: 320px; margin-bottom: 10px; }
    .edit-row td { padding: 10px; background: var(--surface-2); }
    .edit-form { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; font-size: .88rem; }
    .edit-form label { display: flex; align-items: center; gap: 6px; }
    .pname { display: inline-flex; align-items: center; gap: 8px; text-align: left; }
    button.link.pname { color: inherit; text-decoration: underline dotted; min-height: 44px; }
    .pthumb { width: 40px; height: 30px; border-radius: 6px; object-fit: cover; background: var(--surface-2); }
    .photo-edit { display: flex; gap: 14px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
    .photo-prev { width: 128px; height: 96px; border-radius: 10px; object-fit: cover; background: var(--surface); border: 1px solid var(--border); }
    .photo-empty { display: grid; place-items: center; color: var(--muted); font-size: .8rem; }
    .photo-actions { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
    .btn-file { display: inline-block; cursor: pointer; padding: .45rem .9rem; border-radius: var(--radius-sm); background: var(--primary); color: var(--primary-contrast); font-size: .88rem; }
    .btn-file.disabled { opacity: .6; cursor: default; }
    button.link.danger { color: var(--danger); }
    .small { font-size: .8rem; }
    .err { color: var(--danger); font-weight: 600; margin: 8px 0 0; }
    .edit-form + .edit-form { margin-top: 10px; }
    .edit-form .grow input { min-width: 220px; }
    .del-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); }
    .danger-btn { background: var(--danger); color: #fff; border: none; }
    /* Celular: el código se arma solo, no hace falta verlo; y lo que se edita
       entra en la pantalla aunque la tabla sea más ancha. */
    @media (max-width: 640px) {
      .col-code, .col-stock { display: none; }
      .edit-form, .photo-edit, .del-row { max-width: calc(100vw - 72px); }
      .edit-form .grow input { min-width: 0; width: 100%; }
      .edit-form .grow { flex: 1 1 100%; }
    }
  `],
})
export class CatalogPage implements OnInit {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly menus = signal<Menu[]>([]);
  readonly categories = signal<Category[]>([]);
  readonly products = signal<Product[]>([]);
  readonly selMenu = signal<Menu | null>(null);
  readonly selCat = signal<Category | null>(null);
  readonly error = signal('');
  // Dónde mostrar el error: al lado del formulario que se usó ('' = arriba).
  readonly errWhere = signal<'' | 'menu' | 'cat' | 'prod' | 'edit'>('');

  readonly productsOfCat = computed(() => {
    const c = this.selCat();
    return c ? this.products().filter((p) => p.category_id === c.id) : [];
  });
  search = '';
  readonly filteredProducts = computed(() => {
    const q = this.search.trim().toLowerCase();
    const list = this.productsOfCat();
    if (!q) return list;
    return list.filter((p) => p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q));
  });

  readonly editingId = signal<number | null>(null);
  readonly savingEdit = signal(false);
  readonly confirmDelId = signal<number | null>(null);
  edName = '';
  edPrice: number | null = null;
  edIsActive = true;
  edTrackStock = false;
  edStockQty: number | null = null;
  edStockMin: number | null = null;

  newMenuName = '';
  newCatName = '';
  npName = ''; npPrice: number | null = null;

  toggleEdit(p: Product) {
    if (this.editingId() === p.id) { this.editingId.set(null); return; }
    this.editingId.set(p.id);
    this.confirmDelId.set(null);
    this.clearError();
    this.edName = p.name;
    this.edPrice = Number(p.base_price);
    this.edIsActive = p.is_active;
    this.edTrackStock = p.track_stock;
    this.edStockQty = p.stock_qty;
    this.edStockMin = p.stock_min;
  }
  saveEdit(p: Product) {
    this.clearError();
    const name = this.edName.trim();
    if (name.length < 2) { this.fail(null, 'Escribí el nombre del producto (al menos 2 letras).', 'edit'); return; }
    const priceChanged = this.canPrice() && this.edPrice != null && Number(this.edPrice) !== Number(p.base_price);
    if (priceChanged && !(Number(this.edPrice) >= 0)) { this.fail(null, 'El precio no puede ser negativo.', 'edit'); return; }
    this.savingEdit.set(true);
    const body: any = { name, isActive: this.edIsActive, trackStock: this.edTrackStock };
    if (this.edTrackStock) { body.stockQty = this.edStockQty ?? 0; body.stockMin = this.edStockMin; }
    const done = () => { this.savingEdit.set(false); this.editingId.set(null); this.pickCat(this.selCat()!); };
    const failed = (e: any) => { this.savingEdit.set(false); this.fail(e, 'No se pudo guardar.', 'edit'); };
    this.api.patch(`/api/catalog/products/${p.id}`, body).subscribe({
      next: () => {
        if (!priceChanged) { done(); return; }
        this.api.put(`/api/catalog/products/${p.id}/price`, { basePrice: Number(this.edPrice) }).subscribe({ next: done, error: failed });
      },
      error: failed,
    });
  }
  deleteProduct(p: Product) {
    this.clearError();
    this.savingEdit.set(true);
    this.api.delete(`/api/catalog/products/${p.id}`).subscribe({
      next: () => { this.savingEdit.set(false); this.confirmDelId.set(null); this.editingId.set(null); this.pickCat(this.selCat()!); },
      error: (e) => { this.savingEdit.set(false); this.fail(e, 'No se pudo eliminar.', 'edit'); },
    });
  }

  readonly uploading = signal(false);
  readonly thumb = thumbUrl;

  // Editor de recorte: se abre al elegir una foto (o con "Ajustar foto").
  readonly cropping = signal<{ product: Product; file: File } | null>(null);

  pickPhoto(p: Product, ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.clearError();
    this.cropping.set({ product: p, file });
  }
  // Re-encuadrar la foto ya subida: se baja la ORIGINAL (no la miniatura)
  // y se abre el mismo editor.
  async adjustPhoto(p: Product) {
    if (!p.image_url) return;
    this.clearError();
    this.uploading.set(true);
    try {
      const res = await fetch(p.image_url);
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      this.cropping.set({ product: p, file: new File([blob], 'foto', { type: blob.type || 'image/jpeg' }) });
    } catch {
      this.fail(null, 'No se pudo abrir la foto actual. Elegí la foto de nuevo con "Cambiar foto".', 'edit');
    } finally {
      this.uploading.set(false);
    }
  }
  onCropped(blob: Blob) {
    const c = this.cropping();
    this.cropping.set(null);
    if (c) this.upload(c.product, blob);
  }
  private upload(p: Product, blob: Blob) {
    this.clearError();
    this.uploading.set(true);
    this.api.put<Product>(`/api/catalog/products/${p.id}/image`, blob).subscribe({
      next: (r) => { this.uploading.set(false); this.patchLocal(p.id, r.image_url); },
      error: (e) => { this.uploading.set(false); this.fail(e, 'No se pudo subir la foto.', 'edit'); },
    });
  }
  removePhoto(p: Product) {
    if (!confirm(`¿Quitar la foto de "${p.name}"?`)) return;
    this.clearError();
    this.uploading.set(true);
    this.api.delete<Product>(`/api/catalog/products/${p.id}/image`).subscribe({
      next: () => { this.uploading.set(false); this.patchLocal(p.id, null); },
      error: (e) => { this.uploading.set(false); this.fail(e, 'No se pudo quitar la foto.', 'edit'); },
    });
  }
  private patchLocal(id: number, imageUrl: string | null) {
    this.products.update((list) => list.map((x) => (x.id === id ? { ...x, image_url: imageUrl } : x)));
  }

  canManage() { return this.currentUser.hasPermission('catalog:manage'); }
  canPrice() { return this.currentUser.hasPermission('catalog:update_price'); }

  ngOnInit() { this.loadMenus(); }

  // Con error de validación muestra QUÉ corregir (details del servidor), no sólo "Revisá los datos".
  private fail = (e: any, msg: string, where: '' | 'menu' | 'cat' | 'prod' | 'edit' = '') => {
    const details: { message: string }[] | undefined = e?.error?.details;
    const text = details?.length ? details.map((d) => d.message).join(' ') : (e?.error?.error ?? msg);
    this.error.set(text);
    this.errWhere.set(where);
  };
  private clearError() { this.error.set(''); this.errWhere.set(''); }

  loadMenus() {
    this.api.get<{ data: Menu[] }>('/api/catalog/menus').subscribe({
      next: (r) => { this.menus.set(r.data); if (r.data[0]) this.pickMenu(r.data[0]); },
      error: (e) => this.fail(e, 'No se pudieron cargar los menús.'),
    });
  }
  pickMenu(m: Menu) {
    this.selMenu.set(m); this.selCat.set(null); this.products.set([]);
    this.api.get<{ data: Category[] }>(`/api/catalog/menus/${m.id}/categories`).subscribe({
      next: (r) => { this.categories.set(r.data); if (r.data[0]) this.pickCat(r.data[0]); },
      error: (e) => this.fail(e, 'No se pudieron cargar las categorías.'),
    });
  }
  pickCat(c: Category) {
    this.selCat.set(c);
    this.api.get<{ data: Product[] }>(`/api/catalog/products?categoryId=${c.id}`).subscribe({
      next: (r) => this.products.set(r.data),
      error: (e) => this.fail(e, 'No se pudieron cargar los productos.'),
    });
  }
  addMenu() {
    this.clearError();
    if (this.newMenuName.trim().length < 2) { this.fail(null, 'Escribí el nombre del menú (al menos 2 letras).', 'menu'); return; }
    this.api.post<Menu>('/api/catalog/menus', { name: this.newMenuName.trim() }).subscribe({
      next: () => { this.newMenuName = ''; this.loadMenus(); },
      error: (e) => this.fail(e, 'No se pudo crear el menú.', 'menu'),
    });
  }
  addCat() {
    this.clearError();
    if (this.newCatName.trim().length < 2) { this.fail(null, 'Escribí el nombre de la categoría (al menos 2 letras).', 'cat'); return; }
    this.api.post<Category>('/api/catalog/categories', {
      menuId: this.selMenu()!.id, name: this.newCatName.trim(),
    }).subscribe({
      next: () => { this.newCatName = ''; this.pickMenu(this.selMenu()!); },
      error: (e) => this.fail(e, 'No se pudo crear la categoría.', 'cat'),
    });
  }
  addProduct() {
    this.clearError();
    if (this.npName.trim().length < 2) { this.fail(null, 'Escribí el nombre del producto (al menos 2 letras).', 'prod'); return; }
    if (this.npPrice == null || !(Number(this.npPrice) >= 0)) { this.fail(null, 'Poné el precio del producto.', 'prod'); return; }
    this.api.post<Product>('/api/catalog/products', {
      categoryId: this.selCat()!.id, name: this.npName.trim(), basePrice: this.npPrice,
    }).subscribe({
      next: () => { this.npName = ''; this.npPrice = null; this.pickCat(this.selCat()!); },
      error: (e) => this.fail(e, 'No se pudo crear el producto.', 'prod'),
    });
  }
}
