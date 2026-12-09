import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';
import { EsPipe, FechaPipe } from '../../core/labels';

interface Branch { id: number; name: string; }
interface Ingredient { id: number; code: string; name: string; unit: string; is_tracked: boolean; }
interface StockRow { ingredient_id: number; code: string; name: string; unit: string; qty_on_hand: string; qty_reserved: string; qty_available: string; reorder_point: string | null; }
interface ProductStock { id: number; name: string; stock_qty: number | null; stock_min: number | null; is_active: boolean; category_name: string; }
interface Movement { ingredient_name: string; type: string; qty: string; reason: string | null; created_at: string; }

@Component({
  selector: 'app-stock-page',
  imports: [EsPipe, FechaPipe, ScreenHelp, FormsModule],
  template: `
    <div class="page-head"><h1>Stock</h1><app-screen-help id="admin-stock" /></div>
    @if (error() && !errWhere()) { <p class="err">{{ error() }}</p> }

    <!-- Productos con "Controlar stock" (Menú → editar). Es de toda la empresa, no por sucursal. -->
    <div class="card">
      <h3>Productos</h3>
      @if (products().length) {
        <ul class="plist">
          @for (p of products(); track p.id) {
            <li class="prow">
              <div class="pinfo">
                <strong>{{ p.name }}</strong>
                <span class="muted small">{{ p.category_name }}</span>
                @if ((p.stock_qty ?? 0) <= 0) { <span class="badge badge-danger">Agotado</span> }
                @else if (p.stock_min != null && (p.stock_qty ?? 0) <= p.stock_min) { <span class="badge badge-warning">Queda poco</span> }
              </div>
              <div class="pqty">Quedan <strong class="big">{{ p.stock_qty ?? 0 }}</strong></div>
              @if (canAdjust()) {
                <div class="pset">
                  <label class="small">Cantidad nueva
                    <input type="number" min="0" step="1" inputmode="numeric" [(ngModel)]="drafts[p.id]" [attr.aria-label]="'Cantidad nueva de ' + p.name" />
                  </label>
                  <button class="primary" [disabled]="savingId() === p.id" (click)="saveProduct(p)">{{ savedId() === p.id ? '✓ Guardado' : 'Guardar' }}</button>
                </div>
                @if (errWhere() === 'p' + p.id) { <p class="err">{{ error() }}</p> }
              }
            </li>
          }
        </ul>
      } @else {
        <p class="muted">Ningún producto controla stock. Para controlarlo (por ejemplo, 20 medialunas por día), andá a <strong>Menú</strong>, tocá el producto y marcá <strong>Controlar stock</strong>.</p>
      }
    </div>

    @if (branches().length > 1) {
      <div class="card">
        <label>Sucursal</label>
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </div>
    }

    <div class="card">
      <h3>Ingredientes: existencias</h3>
      <table style="width:100%; border-collapse:collapse;">
        <thead><tr><th>Ingrediente</th><th>En stock</th><th>Reservado</th><th>Disponible</th><th>Punto de repo.</th></tr></thead>
        <tbody>
          @for (s of stock(); track s.ingredient_id) {
            <tr [class.low]="lowStock(s)">
              <td>{{ s.name }} <span class="muted">({{ s.unit | es:'unit' }})</span></td>
              <td>{{ s.qty_on_hand }}</td><td>{{ s.qty_reserved }}</td>
              <td><strong>{{ s.qty_available }}</strong></td>
              <td>{{ s.reorder_point ?? '—' }}</td>
            </tr>
          } @empty { <tr><td colspan="5" class="muted">Sin ingredientes con stock.</td></tr> }
        </tbody>
      </table>

      @if (canAdjust()) {
        <div class="row">
          <select [(ngModel)]="adjCode">
            @for (i of ingredients(); track i.id) { <option [value]="i.code">{{ i.name }}</option> }
          </select>
          <input type="number" placeholder="nuevo total" [(ngModel)]="adjValue" style="max-width:120px" />
          <input placeholder="motivo" [(ngModel)]="adjReason" />
          <label class="chk"><input type="checkbox" [(ngModel)]="adjWaste" /> merma</label>
          <button class="primary" (click)="adjust()">Ajustar</button>
        </div>
        @if (errWhere() === 'adj') { <p class="err">{{ error() }}</p> }
      }
    </div>

    <div class="card">
      <h3>Ingredientes</h3>
      <ul class="muted">
        @for (i of ingredients(); track i.id) { <li>{{ i.name }} ({{ i.unit | es:'unit' }}){{ i.is_tracked ? '' : ' · sin seguimiento' }}</li> }
      </ul>
      @if (canManageRecipes()) {
        <div class="row">
          <input placeholder="Nombre del ingrediente" [(ngModel)]="niName" />
          <select [(ngModel)]="niUnit" aria-label="Unidad">
            @for (u of units; track u) { <option [value]="u">{{ u | es:'unit' }}</option> }
          </select>
          <button class="primary" (click)="addIngredient()">Agregar</button>
        </div>
        <details class="more">
          <summary>Más opciones</summary>
          <input placeholder="Código (opcional)" [(ngModel)]="niCode" autocapitalize="off" autocomplete="off" />
        </details>
        @if (errWhere() === 'ing') { <p class="err">{{ error() }}</p> }
      }
    </div>

    <div class="card">
      <h3>Últimos movimientos</h3>
      <table style="width:100%; border-collapse:collapse;">
        <thead><tr><th>Fecha</th><th>Ingrediente</th><th>Tipo</th><th>Cant.</th><th>Motivo</th></tr></thead>
        <tbody>
          @for (m of movements(); track $index) {
            <tr><td>{{ m.created_at | fecha }}</td><td>{{ m.ingredient_name }}</td><td>{{ m.type | es:'stockMove' }}</td><td>{{ m.qty }}</td><td>{{ m.reason ?? '—' }}</td></tr>
          } @empty { <tr><td colspan="5" class="muted">Sin movimientos.</td></tr> }
        </tbody>
      </table>
    </div>
  `,
  styles: [`
    .card { margin-bottom: 16px; }
    .row { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; align-items:center; }
    .row input, .row select { max-width: 160px; }
    .chk { display:flex; gap:4px; align-items:center; width:auto; }
    .chk input { width:auto; }
    tr.low td { color: var(--danger); }
    .err { color: var(--danger); font-weight: 600; margin: 8px 0 0; }
    .small { font-size: .85rem; }
    .more { margin-top: 8px; }
    .more summary { cursor: pointer; color: var(--muted); min-height: 32px; }
    .more input { max-width: 200px; margin-top: 6px; }
    .plist { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
    .prow { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--border); }
    .pinfo { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; flex: 1 1 200px; }
    .pqty .big { font-size: 1.4rem; }
    .pset { display: flex; gap: 8px; align-items: flex-end; }
    .pset label { display: flex; flex-direction: column; gap: 2px; }
    .pset input { width: 110px; min-height: 44px; font-size: 1.1rem; }
    .pset button { min-height: 44px; }
  `],
})
export class StockPage implements OnInit {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly ingredients = signal<Ingredient[]>([]);
  readonly stock = signal<StockRow[]>([]);
  readonly movements = signal<Movement[]>([]);
  readonly error = signal('');
  // Dónde mostrar el error: '' arriba, 'adj' ajuste, 'ing' ingrediente, 'p<id>' en el producto.
  readonly errWhere = signal('');
  readonly products = signal<ProductStock[]>([]);
  readonly savingId = signal<number | null>(null);
  readonly savedId = signal<number | null>(null);
  drafts: Record<number, number | null> = {};
  readonly units = ['unit', 'g', 'kg', 'ml', 'l'];

  adjCode = ''; adjValue: number | null = null; adjReason = ''; adjWaste = false;
  niName = ''; niCode = ''; niUnit = 'unit';

  canAdjust() { return this.currentUser.hasPermission('inventory:adjust'); }
  canManageRecipes() { return this.currentUser.hasPermission('inventory:manage_recipes'); }

  lowStock(s: StockRow) {
    return s.reorder_point != null && Number(s.qty_available) <= Number(s.reorder_point);
  }

  ngOnInit() {
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.currentUser); if (id) this.pickBranch(id); },
      error: (e) => this.fail(e, 'No se pudieron cargar las sucursales.'),
    });
    this.loadIngredients();
    this.loadProducts();
  }
  // Con error de validación muestra qué corregir (details del servidor).
  private fail = (e: any, m: string, where = '') => {
    const details: { message: string }[] | undefined = e?.error?.details;
    this.error.set(details?.length ? details.map((d) => d.message).join(' ') : (e?.error?.error ?? m));
    this.errWhere.set(where);
  };
  private clearError() { this.error.set(''); this.errWhere.set(''); }

  loadProducts() {
    this.api.get<{ data: ProductStock[] }>('/api/inventory/products-stock').subscribe({
      next: (r) => { this.products.set(r.data); this.drafts = Object.fromEntries(r.data.map((p) => [p.id, p.stock_qty ?? 0])); },
      error: () => {},
    });
  }
  saveProduct(p: ProductStock) {
    this.clearError();
    const qty = this.drafts[p.id];
    if (qty == null || !Number.isInteger(Number(qty)) || Number(qty) < 0) {
      this.fail(null, 'Poné una cantidad entera, 0 o más.', 'p' + p.id); return;
    }
    this.savingId.set(p.id);
    this.api.put<ProductStock>(`/api/inventory/products-stock/${p.id}`, { qty: Number(qty) }).subscribe({
      next: (r) => {
        this.savingId.set(null);
        this.products.update((list) => list.map((x) => (x.id === p.id ? { ...x, stock_qty: r.stock_qty } : x)));
        this.savedId.set(p.id);
        setTimeout(() => { if (this.savedId() === p.id) this.savedId.set(null); }, 2500);
      },
      error: (e) => { this.savingId.set(null); this.fail(e, 'No se pudo guardar.', 'p' + p.id); },
    });
  }

  loadIngredients() {
    this.api.get<{ data: Ingredient[] }>('/api/inventory/ingredients').subscribe({ next: (r) => this.ingredients.set(r.data), error: () => {} });
  }
  pickBranch(id: number) {
    rememberBranch(this.currentUser, id);
    this.branchId.set(id);
    this.api.get<{ data: StockRow[] }>(`/api/inventory/stock?branchId=${id}`).subscribe({ next: (r) => this.stock.set(r.data), error: (e) => this.fail(e, 'No se pudo cargar el stock.') });
    this.api.get<{ data: Movement[] }>(`/api/inventory/movements?branchId=${id}`).subscribe({ next: (r) => this.movements.set(r.data), error: () => {} });
  }
  adjust() {
    this.clearError();
    this.api.post(`/api/inventory/stock/adjust?branchId=${this.branchId()}`, {
      ingredientCode: this.adjCode, newOnHand: this.adjValue, reason: this.adjReason || undefined, waste: this.adjWaste,
    }).subscribe({
      next: () => { this.adjValue = null; this.adjReason = ''; this.adjWaste = false; this.pickBranch(this.branchId()!); },
      error: (e) => this.fail(e, 'No se pudo ajustar.', 'adj'),
    });
  }
  addIngredient() {
    this.clearError();
    if (this.niName.trim().length < 2) { this.fail(null, 'Escribí el nombre del ingrediente (al menos 2 letras).', 'ing'); return; }
    const body: any = { name: this.niName.trim(), unit: this.niUnit };
    if (this.niCode.trim()) body.code = this.niCode.trim();
    this.api.post('/api/inventory/ingredients', body).subscribe({
      next: () => { this.niName = this.niCode = ''; this.loadIngredients(); },
      error: (e) => this.fail(e, 'No se pudo crear el ingrediente.', 'ing'),
    });
  }
}
