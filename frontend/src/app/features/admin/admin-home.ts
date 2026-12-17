import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CurrentUserService } from '../../core/current-user';
import { ScreenHelp } from '../../core/help/screen-help';

@Component({
  selector: 'app-admin-home',
  imports: [ScreenHelp, RouterLink],
  template: `
    <div class="page-head"><h1>Inicio</h1><app-screen-help id="admin-inicio" /></div>
    <div class="card">
      <p>Hola, <strong>{{ profile()?.displayName || profile()?.email }}</strong>.</p>

      @if (profile()?.isSuperadmin) {
        <p class="muted">Operás como superadmin de la plataforma.</p>
        @if (selectedTenant(); as t) {
          <p class="muted">Empresa activa: <strong>{{ t.name }}</strong>. <a class="link" routerLink="/admin/empresas">Cambiar</a></p>
        } @else {
          <p class="warn">Todavía no elegiste una empresa — <a class="link" routerLink="/admin/empresas">elegí una acá</a> para poder ver o editar sus datos.</p>
        }
      } @else if (profile()?.tenantName; as tn) {
        <p class="welcome">Bienvenido/a a <strong>{{ tn }}</strong></p>
        <p class="muted">{{ profile()?.permissions?.length }} permisos habilitados en tu cuenta.</p>
      } @else {
        <p class="muted">{{ profile()?.permissions?.length }} permisos habilitados en tu cuenta.</p>
      }
    </div>

    @if (shortcuts().length) {
      <div class="quick">
        @for (q of shortcuts(); track q.link) {
          <a class="qcard" [routerLink]="q.link"><span>{{ q.icon }}</span>{{ q.label }}</a>
        }
      </div>
    }
  `,
  styles: [`
    .warn { color: var(--warning); }
    .welcome { font-size: 1.05rem; margin: 0 0 4px; }
    .welcome strong { color: var(--primary-hover); }
    .quick { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: var(--space-3); margin-top: var(--space-4); }
    .qcard {
      display: flex; flex-direction: column; align-items: center; gap: 6px;
      padding: var(--space-4) var(--space-2); background: var(--surface); border: 1px solid var(--border);
      border-radius: var(--radius); text-decoration: none; color: var(--text); font-weight: 600; font-size: .88rem;
      box-shadow: var(--shadow-1); transition: transform .1s ease, box-shadow .15s ease;
    }
    .qcard:hover { box-shadow: var(--shadow-2); transform: translateY(-1px); }
    .qcard span { font-size: 1.6rem; }
  `],
})
export class AdminHome {
  private readonly currentUser = inject(CurrentUserService);
  readonly profile = this.currentUser.profile;
  readonly selectedTenant = this.currentUser.selectedTenant;

  // Accesos rápidos: sólo lo que esta persona puede abrir (auditoría A4).
  private static readonly SHORTCUTS = [
    { icon: '📋', label: 'Pedidos', link: '/admin/pedidos', permission: 'orders:view' },
    { icon: '🪑', label: 'Salón', link: '/staff/mesas', permission: 'tables:view' },
    { icon: '🧾', label: 'Mostrador', link: '/staff/mostrador', permission: 'orders:create' },
    { icon: '🍳', label: 'Cocina', link: '/staff/cocina', permission: 'kitchen:view' },
    { icon: '💳', label: 'Caja', link: '/admin/caja', permission: 'payments:view' },
    { icon: '📋', label: 'Menú', link: '/admin/menu', permission: 'catalog:manage' },
    { icon: '📊', label: 'Analítica', link: '/admin/analitica', permission: 'reports:view_sales' },
    { icon: '👥', label: 'Clientes', link: '/admin/clientes', permission: 'crm:view' },
  ];
  readonly shortcuts = computed(() => {
    this.profile(); // se recalcula al cargar el perfil
    return AdminHome.SHORTCUTS.filter((q) => this.currentUser.hasPermission(q.permission));
  });
}
