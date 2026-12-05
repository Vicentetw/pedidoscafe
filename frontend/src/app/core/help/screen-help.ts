import { Component, Input, OnInit, signal } from '@angular/core';
import { TUTORIALS, Tutorial } from './tutorials';

// Tutorial de la pantalla. La primera vez que alguien entra se muestra
// abierto; con "Entendido" se pliega y queda como "❓ ¿Cómo se usa…?" para
// volver a verlo cuando haga falta. Se recuerda por navegador.
@Component({
  selector: 'app-screen-help',
  template: `
    @if (t; as t) {
      <details class="help" [open]="open()" (toggle)="onToggle($event)">
        <summary>❓ {{ t.title }}</summary>
        <ol>
          @for (s of t.steps; track $index) { <li [innerHTML]="s"></li> }
        </ol>
        @if (t.tip) { <p class="tip">💡 <span [innerHTML]="t.tip"></span></p> }
        <button type="button" class="ok" (click)="dismiss()">Entendido</button>
      </details>
    }
  `,
  styles: [`
    .help { margin: 0 0 var(--space-4, 16px); font-size: .95rem; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 8px 12px; }
    .help:not([open]) { background: none; border-color: transparent; padding: 0; }
    summary { cursor: pointer; color: var(--primary); font-weight: 600; min-height: 44px; display: flex; align-items: center; }
    ol { margin: 4px 0 0; padding-left: 1.3rem; display: flex; flex-direction: column; gap: 6px; line-height: 1.45; }
    .tip { margin: 10px 0 0; color: var(--muted); }
    .ok { margin-top: 10px; min-height: 44px; padding: 0 18px; }
  `],
})
export class ScreenHelp implements OnInit {
  /** Clave en TUTORIALS (core/help/tutorials.ts). */
  @Input({ required: true }) id!: string;
  t: Tutorial | null = null;
  readonly open = signal(false);

  private get key() { return `help-seen:${this.id}`; }

  ngOnInit() {
    this.t = TUTORIALS[this.id] ?? null;
    let seen = true;
    try { seen = localStorage.getItem(this.key) === '1'; } catch { /* sin storage: queda plegado */ }
    this.open.set(!seen);
  }
  onToggle(e: Event) { this.open.set((e.target as HTMLDetailsElement).open); }
  dismiss() {
    try { localStorage.setItem(this.key, '1'); } catch { /* noop */ }
    this.open.set(false);
  }
}
