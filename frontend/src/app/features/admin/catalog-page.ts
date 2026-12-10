import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { thumbUrl } from '../../core/image-utils';
import { PhotoCropper } from './photo-cropper';
import { ProductNewSheet } from './product-new-sheet';
import { ScreenHelp } from '../../core/help/screen-help';
import { PesosPipe } from '../../core/labels';

interface Menu { id: number; code: string; name: string; branch_id: number | null; }
interface Category { id: number; menu_id: number; code: string; name: string; status?: string; }
interface Product {
  id: number; category_id: number; code: string; name: string;
  base_price: string; currency: string; is_active: boolean;
  track_stock: boolean; stock_qty: number | null; stock_min: number | null;
  image_url: string | null; description: string | null;
}

// Para buscar sin importar mayúsculas ni tildes.
const norm = (s: string | null | undefined) => (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

@Component({
  selector: 'app-catalog-page',
  imports: [ScreenHelp, FormsModule, PhotoCropper, ProductNewSheet, PesosPipe],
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
        <details class="more">
          <summary>Más opciones</summary>
          <input placeholder="Código (opcional)" [(ngModel)]="newMenuCode" autocapitalize="off" autocomplete="off" />
        </details>
        @if (errWhere() === 'menu') { <p class="err">{{ error() }}</p> }
      }
    </div>

    @if (selMenu()) {
      <div class="card">
        <h3>Categorías de "{{ selMenu()!.name }}"</h3>
        <!-- Categorías como botones: la elegida se ve marcada (antes sólo negrita: parecía que
             una categoría recién creada ya tenía los productos de la de al lado). -->
        @if (categories().length) {
          <div class="cat-chips" role="group" aria-label="Categorías">
            @for (c of categories(); track c.id) {
              <button type="button" class="cat-chip" [class.on]="c.id === selCat()?.id" [attr.aria-pressed]="c.id === selCat()?.id" (click)="pickCat(c)">{{ c.name }}</button>
            }
          </div>
        } @else {
          <p class="muted">Todavía no hay categorías. Creá la primera abajo (por ejemplo, "Cafetería").</p>
        }
        @if (canManage()) {
          <div class="row">
            <input placeholder="Nombre de la categoría" [(ngModel)]="newCatName" />
            <button class="primary" (click)="addCat()">Agregar categoría</button>
          </div>
          <details class="more">
            <summary>Más opciones</summary>
            <input placeholder="Código (opcional)" [(ngModel)]="newCatCode" autocapitalize="off" autocomplete="off" />
          </details>
          @if (errWhere() === 'cat') { <p class="err">{{ error() }}</p> }
        }
      </div>
    }

    @if (selCat()) {
      <div class="card">
        <h3>{{ search().trim() ? 'Buscando «' + search().trim() + '» en todo el menú' : 'Productos de "' + selCat()!.name + '"' }}</h3>
        @if (canManage()) {
          <button class="primary add-prod" (click)="creating.set(true)">+ Agregar producto</button>
          @if (errWhere() === 'prod') { <p class="err">{{ error() }}</p> }
          @if (notice()) { <p class="ok" role="status">{{ notice() }}</p> }
        }
        <input class="search" type="search" placeholder="🔎 Buscar en todo el menú…" aria-label="Buscar producto en todo el menú"
          [ngModel]="search()" (ngModelChange)="onSearch($event)" autocomplete="off" />
        @if (search().trim() && searchState() === 'error' && !allProducts()) {
          <p class="err" role="status">No se pudo buscar. Revisá la conexión. <button class="link" (click)="loadAllProducts()">Probar de nuevo</button></p>
        } @else if (search().trim() && allProducts()) {
          <p class="muted small" role="status">{{ filteredProducts().length === 1 ? '1 producto encontrado' : filteredProducts().length + ' productos encontrados' }}</p>
        }
        @if (!filteredProducts().length) {
          <p class="muted empty" role="status">{{ search().trim() ? (allProducts() ? 'Ningún producto del menú coincide con «' + search().trim() + '».' : (searchState() === 'error' ? '' : 'Buscando…')) : 'Todavía no hay productos en «' + selCat()!.name + '».' + (canManage() ? ' Tocá + Agregar producto.' : '') }}</p>
        } @else {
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
                      @if (search().trim()) { <span class="muted small">· {{ catName(p.category_id) }}</span> }
                    </button>
                  } @else {
                    <span class="pname">
                      @if (p.image_url) { <img class="pthumb" [src]="thumb(p.image_url, 40)" alt="" width="40" height="30" loading="lazy" decoding="async" /> }
                      {{ p.name }}
                      @if (search().trim()) { <span class="muted small">· {{ catName(p.category_id) }}</span> }
                    </span>
                  }
                </td><td>{{ p.base_price | pesos }}</td>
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
                      <label>Categoría
                        <select [(ngModel)]="edCategoryId" aria-label="Categoría del producto">
                          @for (c of moveTargets(); track c.id) { <option [ngValue]="c.id">{{ c.name }}</option> }
                        </select>
                      </label>
                      <label>Código <input [(ngModel)]="edCode" autocapitalize="off" autocomplete="off" style="width:150px" /></label>
                      @if (canPrice()) {
                        <label>Precio $ <input type="number" min="0" step="0.01" [(ngModel)]="edPrice" style="width:110px" /></label>
                      }
                    </div>
                    <div class="edit-form">
                      <label class="desc-lab">Descripción (opcional)
                        <textarea rows="2" maxlength="1000" [(ngModel)]="edDescription" placeholder="Ej.: Con leche espumada"></textarea>
                      </label>
                    </div>
                    <p class="muted small">El cliente la ve en el menú. Si tiene foto, también la usa como texto de la foto para quien no ve bien; si no hay descripción, se usa el nombre.</p>
                    <div class="edit-form">
                      <label><input type="checkbox" [(ngModel)]="edIsActive" /> Mostrar en el menú</label>
                      <label><input type="checkbox" [(ngModel)]="edTrackStock" /> Controlar stock</label>
                      @if (edTrackStock) {
                        <label>Cantidad disponible <input type="number" min="0" [(ngModel)]="edStockQty" style="width:80px" /></label>
                        <label>Avisar cuando quede <input type="number" min="0" [(ngModel)]="edStockMin" style="width:80px" /></label>
                      }
                      <button class="primary" [disabled]="savingEdit()" (click)="saveEdit(p)">Guardar</button>
                    </div>
                    @if (edCode.trim().toLowerCase() !== p.code) {
                      <p class="muted small warn">Cambiar el código: hacelo con el local cerrado. Quien tenga el menú abierto en ese momento va a tener que recargarlo.</p>
                    }
                    @if (edCategoryId !== p.category_id) {
                      <p class="muted small warn">Al guardar, el producto pasa a la otra categoría. Lo ya enviado a la cocina o barra no cambia; lo que se envíe desde ahora va a la de la categoría nueva. Sus ventas anteriores siguen contando en la categoría de antes.</p>
                    }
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
            }
          </tbody>
        </table>
        }
      </div>
    }

    @if (creating() && selCat()) {
      <app-product-new-sheet [categories]="categories()" [defaultCategoryId]="selCat()!.id"
        (created)="onCreated($event)" (close)="creating.set(false)" />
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
    .edit-form input[type=checkbox] { width: 22px; height: 22px; min-height: 0; flex: none; margin: 0; }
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
    .ok { color: var(--success); font-weight: 600; margin: 8px 0 0; }
    .cat-chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 8px; }
    .cat-chip { min-height: 44px; padding: 0 16px; border-radius: 999px; border: 2px solid var(--border); background: var(--surface-2); color: var(--text); font-size: 1rem; }
    .cat-chip.on { border-color: var(--primary); background: var(--primary); color: var(--primary-contrast); font-weight: 700; }
    .more { margin-top: 8px; }
    .more summary { cursor: pointer; color: var(--muted); min-height: 32px; }
    .more input { max-width: 200px; margin-top: 6px; }
    .add-prod { min-height: 48px; margin: 0 10px 12px 0; }
    .warn { margin: 8px 0 0; }
    .edit-form + .edit-form { margin-top: 10px; }
    .edit-form .grow input { min-width: 220px; }
    .edit-form .desc-lab { flex: 1; flex-direction: column; align-items: stretch; }
    .edit-form .desc-lab textarea { width: 100%; min-width: 220px; font: inherit; font-size: 1rem; }
    .del-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); }
    .danger-btn { background: var(--danger); color: #fff; border: none; }
    /* Celular: el código se arma solo, no hace falta verlo; y lo que se edita
       entra en la pantalla aunque la tabla sea más ancha. */
    @media (max-width: 640px) {
      .col-code, .col-stock { display: none; }
      .edit-form, .photo-edit, .del-row, .edit-row .warn, .edit-row .err, .edit-row .small { max-width: calc(100vw - 72px); white-space: normal; }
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
  // Buscador (5.10): antes `search` era un campo común y la lista (computed)
  // nunca se recalculaba al escribir. Ahora es una señal y busca en TODO el
  // menú elegido mientras se escribe, sin importar tildes ("cafe" = "Café").
  readonly search = signal('');
  readonly allProducts = signal<Product[] | null>(null);
  readonly filteredProducts = computed(() => {
    const q = norm(this.search().trim());
    if (!q) return this.productsOfCat();
    const inMenu = new Set(this.categories().map((c) => c.id));
    return (this.allProducts() ?? [])
      .filter((p) => inMenu.has(p.category_id))
      .filter((p) => norm(p.name).includes(q) || norm(p.code).includes(q));
  });
  // 'idle' | 'loading' | 'error'. Una sola carga a la vez; si falla no se
  // reintenta en cada tecla (botón "Probar de nuevo"); `searchSeq` descarta
  // respuestas viejas que lleguen después de una más nueva.
  readonly searchState = signal<'idle' | 'loading' | 'error'>('idle');
  private allStale = true;
  private searchSeq = 0;
  onSearch(v: string) {
    this.search.set(v ?? '');
    if (v?.trim() && this.allStale && this.searchState() === 'idle') this.loadAllProducts();
  }
  loadAllProducts() {
    const seq = ++this.searchSeq;
    this.searchState.set('loading');
    this.api.get<{ data: Product[] }>('/api/catalog/products').subscribe({
      next: (r) => {
        if (seq !== this.searchSeq) return;
        this.allProducts.set(r.data); this.allStale = false; this.searchState.set('idle');
      },
      error: () => { if (seq === this.searchSeq) this.searchState.set('error'); },
    });
  }
  catName(id: number) { return this.categories().find((c) => c.id === id)?.name ?? ''; }

  // Categorías a las que se puede mover un producto: las activas del menú
  // elegido (el servidor también lo exige). La actual del producto que se
  // edita siempre aparece (con el buscador puede ser otra que la elegida).
  readonly editCatId = signal<number | null>(null);
  readonly moveTargets = computed(() =>
    this.categories().filter((c) => (c.status ?? 'active') === 'active' || c.id === this.selCat()?.id || c.id === this.editCatId()));

  readonly editingId = signal<number | null>(null);
  readonly savingEdit = signal(false);
  readonly confirmDelId = signal<number | null>(null);
  edName = '';
  edCategoryId: number | null = null;
  edCode = '';
  edPrice: number | null = null;
  edIsActive = true;
  edTrackStock = false;
  edStockQty: number | null = null;
  edStockMin: number | null = null;
  edDescription = '';

  newMenuName = ''; newMenuCode = '';
  newCatName = ''; newCatCode = '';
  readonly creating = signal(false);
  readonly notice = signal('');

  toggleEdit(p: Product) {
    if (this.editingId() === p.id) { this.editingId.set(null); return; }
    this.editingId.set(p.id);
    this.confirmDelId.set(null);
    this.clearError();
    this.edName = p.name;
    this.edCategoryId = p.category_id;
    this.editCatId.set(p.category_id);
    this.edCode = p.code;
    this.edPrice = Number(p.base_price);
    this.edIsActive = p.is_active;
    this.edTrackStock = p.track_stock;
    this.edStockQty = p.stock_qty;
    this.edStockMin = p.stock_min;
    this.edDescription = p.description ?? '';
  }
  saveEdit(p: Product) {
    this.clearError();
    const name = this.edName.trim();
    if (name.length < 2) { this.fail(null, 'Escribí el nombre del producto (al menos 2 letras).', 'edit'); return; }
    const priceChanged = this.canPrice() && this.edPrice != null && Number(this.edPrice) !== Number(p.base_price);
    if (priceChanged && !(Number(this.edPrice) >= 0)) { this.fail(null, 'El precio no puede ser negativo.', 'edit'); return; }
    this.savingEdit.set(true);
    const body: any = { name, isActive: this.edIsActive, trackStock: this.edTrackStock };
    const code = this.edCode.trim().toLowerCase();
    if (code && code !== p.code) body.code = code;
    const desc = this.edDescription.trim();
    if (desc !== (p.description ?? '')) body.description = desc || null;
    if (this.edTrackStock) { body.stockQty = this.edStockQty ?? 0; body.stockMin = this.edStockMin; }
    // Mover de categoría: después de guardar se muestra la categoría nueva,
    // así el producto no "desaparece" de la lista.
    const moveTo = this.edCategoryId != null && this.edCategoryId !== p.category_id
      ? this.categories().find((c) => c.id === this.edCategoryId) ?? null : null;
    if (moveTo) body.categoryId = moveTo.id;
    const done = () => {
      this.savingEdit.set(false); this.editingId.set(null);
      this.pickCat(moveTo ?? this.selCat()!);
      if (moveTo) this.notice.set(`✓ "${name}" movido a ${moveTo.name}.`);
    };
    const failed = (e: any) => { this.savingEdit.set(false); this.fail(e, 'No se pudo guardar.', 'edit'); };
    // Si se movió pero falló el precio, la lista se refresca (el producto ya no
    // está en esta categoría); el error queda a la vista.
    const priceFailed = (e: any) => {
      if (!moveTo) { failed(e); return; }
      this.savingEdit.set(false); this.editingId.set(null); this.pickCat(moveTo);
      this.fail(e, 'No se pudo guardar.', '');
      this.error.set(`"${name}" se movió a ${moveTo.name}, pero el precio no se guardó: ${this.error()}`);
    };
    this.api.patch(`/api/catalog/products/${p.id}`, body).subscribe({
      next: () => {
        if (!priceChanged) { done(); return; }
        this.api.put(`/api/catalog/products/${p.id}/price`, { basePrice: Number(this.edPrice) }).subscribe({ next: done, error: priceFailed });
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
    this.allProducts.update((list) => list && list.map((x) => (x.id === id ? { ...x, image_url: imageUrl } : x)));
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

  /** `selectId`: el menú que queda elegido (p. ej. el recién creado); si no, el primero. */
  loadMenus(selectId?: number) {
    this.api.get<{ data: Menu[] }>('/api/catalog/menus').subscribe({
      next: (r) => {
        this.menus.set(r.data);
        const m = r.data.find((x) => x.id === selectId) ?? r.data[0];
        if (m) this.pickMenu(m);
      },
      error: (e) => this.fail(e, 'No se pudieron cargar los menús.'),
    });
  }
  /** `selectCatId`: la categoría que queda elegida (p. ej. la recién creada); si no, la primera. */
  pickMenu(m: Menu, selectCatId?: number) {
    this.selMenu.set(m); this.selCat.set(null); this.products.set([]); this.notice.set('');
    this.api.get<{ data: Category[] }>(`/api/catalog/menus/${m.id}/categories`).subscribe({
      next: (r) => {
        if (this.selMenu()?.id !== m.id) return; // llegó tarde: ya se eligió otro menú
        this.categories.set(r.data);
        const c = r.data.find((x) => x.id === selectCatId) ?? r.data[0];
        if (c) this.pickCat(c);
      },
      error: (e) => this.fail(e, 'No se pudieron cargar las categorías.'),
    });
  }
  pickCat(c: Category) {
    if (this.selCat()?.id !== c.id) { this.search.set(''); this.editingId.set(null); }
    this.selCat.set(c);
    // Después de guardar, mover o borrar: la búsqueda vuelve a traer los datos
    // (la lista anterior queda a la vista hasta que llega la nueva).
    this.allStale = true;
    if (this.search().trim()) this.loadAllProducts();
    this.api.get<{ data: Product[] }>(`/api/catalog/products?categoryId=${c.id}`).subscribe({
      next: (r) => this.products.set(r.data),
      error: (e) => this.fail(e, 'No se pudieron cargar los productos.'),
    });
  }
  addMenu() {
    this.clearError();
    if (this.newMenuName.trim().length < 2) { this.fail(null, 'Escribí el nombre del menú (al menos 2 letras).', 'menu'); return; }
    const body: any = { name: this.newMenuName.trim() };
    if (this.newMenuCode.trim()) body.code = this.newMenuCode.trim();
    this.api.post<Menu>('/api/catalog/menus', body).subscribe({
      next: (m) => { this.newMenuName = this.newMenuCode = ''; this.loadMenus(m?.id); },
      error: (e) => this.fail(e, 'No se pudo crear el menú.', 'menu'),
    });
  }
  addCat() {
    this.clearError();
    if (this.newCatName.trim().length < 2) { this.fail(null, 'Escribí el nombre de la categoría (al menos 2 letras).', 'cat'); return; }
    const body: any = { menuId: this.selMenu()!.id, name: this.newCatName.trim() };
    if (this.newCatCode.trim()) body.code = this.newCatCode.trim();
    this.api.post<Category>('/api/catalog/categories', body).subscribe({
      // Queda elegida la categoría NUEVA (antes volvía a la primera y parecía tener sus productos).
      next: (c) => { this.newCatName = this.newCatCode = ''; this.pickMenu(this.selMenu()!, c?.id); },
      error: (e) => this.fail(e, 'No se pudo crear la categoría.', 'cat'),
    });
  }
  onCreated(e: { product: Product; photoError: string | null }) {
    this.creating.set(false);
    this.clearError();
    const cat = this.categories().find((c) => c.id === e.product.category_id) ?? this.selCat()!;
    this.pickCat(cat);
    if (e.photoError) this.fail(null, `"${e.product.name}" se creó, pero la foto no se pudo subir (${e.photoError}). Probá de nuevo desde editar.`, 'prod');
    else this.notice.set(`✓ "${e.product.name}" agregado.`);
  }

}
