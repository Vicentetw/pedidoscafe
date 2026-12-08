import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { ScreenHelp } from '../../core/help/screen-help';

interface UserRole { roleId: number; code: string; name: string; branchId: number | null; }
interface UserRow {
  id: number;
  email: string;
  display_name: string | null;
  status: string;
  is_superadmin?: number | boolean;
  default_branch_id: number | null;
  roles: UserRole[];
}
interface Role { id: number; code: string; name: string; description: string | null; scope: string; permissions: string[]; }
interface Branch { id: number; name: string; }

// Personal de la empresa: invitar, cambiar roles, dar de baja/reactivar.
// El backend valida todo (falla de seguridad 2026-12-03: nadie da permisos
// que no tiene, nadie se cambia a sí mismo); acá sólo se ofrece lo que se
// puede, para no mostrar opciones que después fallan.
@Component({
  selector: 'app-users-page',
  imports: [ScreenHelp, FormsModule],
  template: `
    <div class="page-head"><h1>Personal</h1><app-screen-help id="admin-personal" /></div>

    @if (canManage()) {
      <div class="card invite">
        <h3>Invitar a una persona</h3>
        <p class="muted small">Le creamos la cuenta y te damos un link para que elija su contraseña. Mandáselo por WhatsApp.</p>
        <div class="grid">
          <div><label for="inv-email">Email</label><input id="inv-email" type="email" [(ngModel)]="invEmail" placeholder="nombre@gmail.com" /></div>
          <div><label for="inv-name">Nombre</label><input id="inv-name" [(ngModel)]="invName" placeholder="Cómo se llama" /></div>
          <div>
            <label for="inv-role">Rol</label>
            <select id="inv-role" [(ngModel)]="invRoleId">
              <option [ngValue]="null" disabled>Elegí un rol…</option>
              @for (r of assignableRoles(); track r.id) { <option [ngValue]="r.id">{{ r.name }}</option> }
            </select>
          </div>
          <div>
            <label for="inv-branch">Sucursal</label>
            <select id="inv-branch" [(ngModel)]="invBranchId">
              <option [ngValue]="null">Todas</option>
              @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
            </select>
          </div>
        </div>
        @if (roleDescription(invRoleId); as d) { <p class="muted small">{{ d }}</p> }
        <button class="primary" [disabled]="inviting() || !invEmail.trim() || invRoleId == null" (click)="invite()">
          {{ inviting() ? 'Invitando…' : 'Invitar' }}
        </button>
        @if (inviteError()) { <p class="err">{{ inviteError() }}</p> }

        @if (invited(); as inv) {
          <div class="done">
            <p><strong>Listo: {{ inv.email }} ya tiene cuenta.</strong></p>
            @if (inv.link) {
              <p class="muted small">Mandale este link para que elija su contraseña (vence en unas horas; si vence, entra en "Olvidé mi contraseña" del login):</p>
              <div class="row">
                <button (click)="copy(inv.link)">{{ copied() ? '¡Copiado!' : 'Copiar link' }}</button>
                <a class="btn" [href]="whatsapp(inv.link)" target="_blank" rel="noopener">Enviar por WhatsApp</a>
              </div>
            } @else {
              <p class="muted small">No se pudo generar el link: que entre al login y toque "Olvidé mi contraseña" con ese email.</p>
            }
          </div>
        }
      </div>
    }

    @if (loading()) {
      <p class="muted">Cargando…</p>
    } @else {
      <div class="list">
        @for (u of users(); track u.id) {
          <div class="card person" [class.off]="u.status !== 'active'">
            <div class="head">
              <div class="who">
                <strong>{{ u.display_name || u.email }}</strong>
                @if (u.display_name) { <span class="muted small">{{ u.email }}</span> }
              </div>
              @if (isMe(u)) { <span class="badge badge-primary">vos</span> }
              @if (u.status !== 'active') { <span class="badge badge-danger">De baja</span> }
            </div>
            <p class="small roles">{{ u.roles.length ? rolesLabel(u) : 'Sin rol: no puede entrar a nada' }}</p>

            <!-- "Cambiar nombre" (2026-12-07): el nombre es el que sale en "Cobró" (Caja) y "Mozo" (Mesas). -->
            @if (canRename(u)) {
              @if (renamingId() === u.id) {
                <div class="editor">
                  <label [for]="'nm-' + u.id">Nombre</label>
                  <input [id]="'nm-' + u.id" [(ngModel)]="draftName" maxlength="160" placeholder="Cómo se llama" (keyup.enter)="saveName(u)" />
                  <div class="row">
                    <button class="primary" [disabled]="saving()" (click)="saveName(u)">Guardar</button>
                    <button [disabled]="saving()" (click)="renamingId.set(null)">Cancelar</button>
                  </div>
                </div>
              } @else {
                <div class="row"><button (click)="startRename(u)">Cambiar nombre</button></div>
              }
            }

            @if (canEdit(u)) {
              @if (editingId() === u.id) {
                <div class="editor">
                  @for (a of draftRoles(); track $index) {
                    <div class="row">
                      <span class="chip">{{ roleName(a.roleId) }} · {{ branchName(a.branchId) }}</span>
                      <button class="link" (click)="removeDraft($index)">quitar</button>
                    </div>
                  }
                  <div class="row">
                    <select [(ngModel)]="addRoleId">
                      <option [ngValue]="null" disabled>Agregar rol…</option>
                      @for (r of assignableRoles(); track r.id) { <option [ngValue]="r.id">{{ r.name }}</option> }
                    </select>
                    <select [(ngModel)]="addBranchId">
                      <option [ngValue]="null">Todas</option>
                      @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
                    </select>
                    <button [disabled]="addRoleId == null" (click)="addDraft()">Agregar</button>
                  </div>
                  <div class="row">
                    <button class="primary" [disabled]="saving()" (click)="saveRoles(u)">Guardar</button>
                    <button [disabled]="saving()" (click)="editingId.set(null)">Cancelar</button>
                  </div>
                </div>
              } @else {
                @if (hasForeignRole(u)) {
                  <p class="muted small">Tiene permisos que vos no tenés: sólo la puede modificar alguien con más permisos.</p>
                } @else {
                  <div class="row">
                    <button (click)="startEdit(u)">Cambiar rol</button>
                    @if (u.status === 'active') {
                      <button class="danger-link" [disabled]="saving()" (click)="setStatus(u, 'disabled')">Dar de baja</button>
                    } @else {
                      <button [disabled]="saving()" (click)="setStatus(u, 'active')">Reactivar</button>
                    }
                  </div>
                }
              }
            }
            @if (rowError()?.id === u.id) { <p class="err">{{ rowError()?.msg }}</p> }
          </div>
        } @empty {
          <p class="muted">Todavía no hay personal cargado.</p>
        }
      </div>
    }
    @if (error()) { <p class="err">{{ error() }}</p> }
  `,
  styles: [`
    .invite { display: flex; flex-direction: column; gap: 8px; margin-bottom: 16px; }
    .invite h3 { margin: 0; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; }
    .small { font-size: .85rem; margin: 0; }
    .err { color: var(--danger); font-size: .9rem; margin: 4px 0 0; }
    .done { background: var(--success-soft); border-radius: var(--radius-sm); padding: 10px; display: flex; flex-direction: column; gap: 6px; }
    .done p { margin: 0; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .btn { display: inline-flex; align-items: center; padding: 0.5rem 0.9rem; border-radius: var(--radius-sm); border: 1px solid var(--border); text-decoration: none; color: inherit; }
    .list { display: flex; flex-direction: column; gap: 10px; }
    .person { display: flex; flex-direction: column; gap: 6px; }
    .person.off { opacity: .65; }
    .head { display: flex; align-items: center; gap: 8px; }
    .who { display: flex; flex-direction: column; flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .roles { color: var(--muted); }
    .editor { display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--border); padding-top: 8px; }
    .chip { font-size: .85rem; padding: 0.3rem 0.7rem; border-radius: var(--radius-pill); background: var(--primary-soft); }
    .danger-link { color: var(--danger); }
    select { min-width: 140px; }
  `],
})
export class UsersPage implements OnInit {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly users = signal<UserRow[]>([]);
  readonly roles = signal<Role[]>([]);
  readonly branches = signal<Branch[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly inviting = signal(false);
  readonly inviteError = signal('');
  readonly invited = signal<{ email: string; link: string | null } | null>(null);
  readonly copied = signal(false);
  readonly editingId = signal<number | null>(null);
  readonly draftRoles = signal<{ roleId: number; branchId: number | null }[]>([]);
  readonly saving = signal(false);
  readonly renamingId = signal<number | null>(null);
  draftName = '';
  readonly rowError = signal<{ id: number; msg: string } | null>(null);

  invEmail = '';
  invName = '';
  invRoleId: number | null = null;
  invBranchId: number | null = null;
  addRoleId: number | null = null;
  addBranchId: number | null = null;

  // Roles que YO puedo dar: los que no tienen permisos que me falten, y
  // nunca el del operador de la plataforma (mismas reglas que el backend).
  readonly assignableRoles = computed(() =>
    this.roles().filter((r) => r.code !== 'platform_superadmin' && this.canGrant(r))
  );

  canManage() { return this.currentUser.hasPermission('staff:manage'); }
  isMe(u: UserRow) { return u.id === this.currentUser.profile()?.id; }
  /** El nombre propio, siempre; el de otro, si no tiene permisos que uno no tiene (igual que el servidor). */
  canRename(u: UserRow) { return this.canManage() && !u.is_superadmin && (this.isMe(u) || !this.hasForeignRole(u)); }
  startRename(u: UserRow) { this.draftName = u.display_name ?? ''; this.renamingId.set(u.id); }
  saveName(u: UserRow) { this.patch(u, { displayName: this.draftName.trim() }, () => this.renamingId.set(null)); }
  canEdit(u: UserRow) { return this.canManage() && !this.isMe(u) && !u.is_superadmin; }

  private canGrant(r: Role) {
    if (this.currentUser.profile()?.isSuperadmin) return true;
    return r.permissions.every((p) => this.currentUser.hasPermission(p));
  }
  hasForeignRole(u: UserRow) {
    return u.roles.some((a) => {
      const r = this.roles().find((x) => x.id === a.roleId);
      return !r || !this.assignableRoles().includes(r);
    });
  }

  roleName(id: number) { return this.roles().find((r) => r.id === id)?.name ?? `Rol ${id}`; }
  branchName(id: number | null) { return id == null ? 'todas las sucursales' : this.branches().find((b) => b.id === id)?.name ?? `sucursal ${id}`; }
  roleDescription(id: number | null) { return id == null ? null : this.roles().find((r) => r.id === id)?.description ?? null; }
  rolesLabel(u: UserRow) {
    return u.roles.map((r) => (r.branchId == null ? r.name : `${r.name} (${this.branchName(r.branchId)})`)).join(', ');
  }

  ngOnInit() {
    this.load();
    this.api.get<{ data: Role[] }>('/api/platform/roles').subscribe({ next: (r) => this.roles.set(r.data), error: () => {} });
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({ next: (r) => this.branches.set(r.data), error: () => {} });
  }

  private load() {
    this.api.get<{ data: UserRow[] }>('/api/platform/users').subscribe({
      next: (r) => { this.users.set(r.data); this.loading.set(false); },
      error: (e) => { this.error.set(e?.error?.error ?? 'No se pudo cargar el personal.'); this.loading.set(false); },
    });
  }

  invite() {
    this.inviteError.set('');
    this.invited.set(null);
    this.inviting.set(true);
    const email = this.invEmail.trim();
    this.api.post<{ resetLink: string | null }>('/api/platform/users', {
      email,
      displayName: this.invName.trim() || undefined,
      defaultBranchId: this.invBranchId,
      roles: [{ roleId: this.invRoleId, branchId: this.invBranchId }],
    }).subscribe({
      next: (r) => {
        this.invited.set({ email, link: r.resetLink ?? null });
        this.invEmail = ''; this.invName = ''; this.invRoleId = null; this.invBranchId = null;
        this.inviting.set(false);
        this.load();
      },
      error: (e) => { this.inviteError.set(e?.error?.error ?? 'No se pudo invitar.'); this.inviting.set(false); },
    });
  }

  async copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2500);
    } catch { /* sin permiso de portapapeles: queda el botón de WhatsApp */ }
  }
  whatsapp(link: string) {
    return 'https://wa.me/?text=' + encodeURIComponent(`Te di acceso al sistema del local. Elegí tu contraseña acá: ${link}`);
  }

  startEdit(u: UserRow) {
    this.rowError.set(null);
    this.draftRoles.set(u.roles.map((r) => ({ roleId: r.roleId, branchId: r.branchId })));
    this.addRoleId = null; this.addBranchId = null;
    this.editingId.set(u.id);
  }
  addDraft() {
    if (this.addRoleId == null) return;
    const exists = this.draftRoles().some((a) => a.roleId === this.addRoleId && a.branchId === this.addBranchId);
    if (!exists) this.draftRoles.update((l) => [...l, { roleId: this.addRoleId!, branchId: this.addBranchId }]);
    this.addRoleId = null;
  }
  removeDraft(i: number) { this.draftRoles.update((l) => l.filter((_, j) => j !== i)); }

  saveRoles(u: UserRow) {
    if (!this.draftRoles().length && !confirm(`${u.display_name || u.email} va a quedar sin rol y no va a poder entrar a nada. ¿Seguro?`)) return;
    this.patch(u, { roles: this.draftRoles() }, () => this.editingId.set(null));
  }
  setStatus(u: UserRow, status: 'active' | 'disabled') {
    const who = u.display_name || u.email;
    if (status === 'disabled' && !confirm(`¿Dar de baja a ${who}? No va a poder iniciar sesión hasta que lo reactives.`)) return;
    this.patch(u, { status });
  }
  private patch(u: UserRow, body: unknown, done?: () => void) {
    this.rowError.set(null);
    this.saving.set(true);
    this.api.patch(`/api/platform/users/${u.id}`, body).subscribe({
      next: () => { this.saving.set(false); done?.(); this.load(); },
      error: (e) => { this.rowError.set({ id: u.id, msg: e?.error?.error ?? 'No se pudo guardar.' }); this.saving.set(false); },
    });
  }
}
