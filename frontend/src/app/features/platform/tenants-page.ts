import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { ScreenHelp } from '../../core/help/screen-help';
import { EsPipe } from '../../core/labels';

interface Tenant {
  id: number;
  name: string;
  slug: string;
  status: string;
  branch_count: number;
  user_count: number;
  online_payments?: boolean;
}

// Sólo el operador de la plataforma. Acá elige con qué empresa operar —
// ver auth-interceptor.ts: una vez elegida, todas las páginas de negocio
// (menú, stock, caja, etc.) le suman automáticamente ?tenantId= a cada
// pedido. Sin elegir una, esas páginas van a fallar con "indicá la empresa".
@Component({
  selector: 'app-tenants-page',
  imports: [EsPipe, ScreenHelp, FormsModule],
  template: `
    <div class="page-head"><h1>Empresas</h1><app-screen-help id="platform-empresas" /></div>
    <p class="muted">Sólo el operador de la plataforma. Elegí una empresa para poder ver/editar sus datos en el resto del panel.</p>

    @if (selected(); as t) {
      <div class="card current">
        <p class="muted small">Operando como</p>
        <p class="current-name">{{ t.name }}</p>
        <button (click)="clear()">Dejar de operar como esta empresa</button>
      </div>
    }

    @if (loading()) {
      <p class="muted">Cargando…</p>
    } @else {
      <div class="card">
        <table>
          <thead><tr><th>Nombre</th><th>Slug</th><th>Estado</th><th>Sucursales</th><th>Usuarios</th><th>Cobro online</th><th></th></tr></thead>
          <tbody>
            @for (t of tenants(); track t.id) {
              <tr [class.active-row]="selected()?.id === t.id">
                <td>{{ t.name }}</td><td>{{ t.slug }}</td><td>{{ t.status | es:'status' }}</td><td>{{ t.branch_count }}</td><td>{{ t.user_count }}</td>
                <td>
                  @if (t.online_payments === undefined) { — } @else {
                    {{ t.online_payments ? '✅ Sí' : 'No' }}
                    <button class="link" [disabled]="saving()" (click)="toggleOnline(t)">{{ t.online_payments ? 'Apagar' : 'Habilitar' }}</button>
                  }
                </td>
                <td>
                  @if (selected()?.id === t.id) {
                    <span class="badge badge-primary">activa</span>
                  } @else {
                    <button class="link" (click)="operate(t)">Operar como esta</button>
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="7" class="muted">Sin empresas.</td></tr>
            }
          </tbody>
        </table>
      </div>

      <div class="card new-form">
        <div class="field"><label>Nombre de la empresa</label><input [(ngModel)]="newName" /></div>
        <button class="primary" [disabled]="saving()" (click)="create()">Crear empresa</button>
      </div>
    }
    @if (error()) { <p class="err">{{ error() }}</p> }
  `,
  styles: [`
    .current { background: var(--primary-soft); border-color: transparent; margin-bottom: var(--space-4); }
    .current .small { margin: 0; }
    .current-name { font-family: var(--font-display); font-size: 1.2rem; font-weight: 600; color: var(--primary-hover); margin: 2px 0 var(--space-3); }
    .active-row { background: var(--primary-soft); }
    .new-form { margin-top: var(--space-4); display: flex; gap: var(--space-3); align-items: flex-end; flex-wrap: wrap; }
    .field { flex: 1; min-width: 200px; }
    .field label { margin-top: 0; }
    .err { color: var(--danger); }
  `],
})
export class TenantsPage implements OnInit {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);
  private readonly router = inject(Router);

  readonly tenants = signal<Tenant[]>([]);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly selected = this.currentUser.selectedTenant;
  newName = '';

  ngOnInit() {
    this.load();
  }

  private load() {
    this.loading.set(true);
    this.api.get<{ data: Tenant[] }>('/api/platform/tenants').subscribe({
      next: (r) => {
        this.tenants.set(r.data);
        this.loading.set(false);
      },
      error: (e) => {
        this.error.set(e?.error?.error ?? 'No se pudieron cargar las empresas.');
        this.loading.set(false);
      },
    });
  }

  operate(t: Tenant) {
    this.currentUser.setSelectedTenant({ id: t.id, name: t.name });
    this.currentUser.reload(); // zona horaria y datos de esa empresa
    this.router.navigateByUrl('/admin/inicio');
  }
  // Hay una sola cuenta de Mercado Pago para todo el sistema: habilitar acá
  // hace que lo que cobre esa empresa entre en esa cuenta.
  toggleOnline(t: Tenant) {
    const on = !t.online_payments;
    if (!confirm(on
      ? `Lo que ${t.name} cobre con Mercado Pago va a entrar en TU cuenta, no en la de ellos.\n\n¿Habilitar igual?`
      : `Los clientes de ${t.name} ya no van a poder pagar desde el celular. Los pagos ya empezados se acreditan igual.\n\n¿Apagar el cobro online?`)) return;
    this.error.set('');
    this.saving.set(true);
    this.api.put(`/api/platform/tenants/${t.id}/online-payments`, { enabled: on }).subscribe({
      next: () => { this.saving.set(false); this.load(); if (this.selected()?.id === t.id) this.currentUser.reload(); },
      error: (e) => { this.saving.set(false); this.error.set(e?.error?.error ?? 'No se pudo cambiar el cobro online.'); },
    });
  }
  clear() {
    this.currentUser.setSelectedTenant(null);
  }

  create() {
    this.error.set('');
    this.saving.set(true);
    this.api.post<Tenant>('/api/platform/tenants', { name: this.newName.trim() }).subscribe({
      next: () => {
        this.newName = '';
        this.saving.set(false);
        this.load();
      },
      error: (e) => {
        this.error.set(e?.error?.error ?? 'No se pudo crear la empresa.');
        this.saving.set(false);
      },
    });
  }
}
