import { Component, Input, OnInit, signal } from '@angular/core';
import { TUTORIALS, Tutorial } from './tutorials';

// Tutorial de la pantalla: un ícono redondo "?" (va al lado del título)
// que abre los pasos en un panel por encima, con letra grande. No ocupa
// lugar en la pantalla (pedido del dueño 2026-12-05: "un botón o ícono de
// ayuda, pero aprovechen el espacio para el menú"; 2026-12-06: "los
// tutoriales en íconos, que no ocupen lugar" → sólo el ícono, sin texto).
@Component({
  selector: 'app-screen-help',
  template: `
    @if (t; as t) {
      <button type="button" class="help-btn" (click)="open.set(true)" [attr.aria-label]="'Ayuda: ' + t.title" [title]="t.title">
        <span class="q" aria-hidden="true">?</span>
      </button>
      @if (open()) {
        <div class="help-backdrop" (click)="open.set(false)"></div>
        <div class="help-sheet" role="dialog" aria-modal="true" [attr.aria-label]="t.title">
          <div class="help-top">
            <h2>{{ t.title }}</h2>
            <button type="button" class="help-x" (click)="open.set(false)" aria-label="Cerrar">✕</button>
          </div>
          <ol>
            @for (s of t.steps; track $index) { <li [innerHTML]="s"></li> }
          </ol>
          @if (t.tip) { <p class="tip">💡 <span [innerHTML]="t.tip"></span></p> }
          <button type="button" class="primary ok" (click)="open.set(false)">Entendido</button>
        </div>
      }
    }
  `,
  styles: [`
    :host { display: inline-flex; flex-shrink: 0; }
    /* 44 px de área táctil, pero se ve sólo el círculo del "?" */
    .help-btn {
      display: inline-grid; place-items: center; width: 44px; height: 44px; min-height: 44px; padding: 0;
      border-radius: 50%; background: transparent; border: none; box-shadow: none;
    }
    .q {
      display: inline-grid; place-items: center; width: 30px; height: 30px; border-radius: 50%;
      background: var(--primary); color: var(--primary-contrast); font-weight: 700; font-size: 1.1rem;
    }
    .help-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 100; }
    .help-sheet {
      position: fixed; left: 50%; transform: translateX(-50%); bottom: 0; z-index: 101;
      width: min(560px, 100%); max-height: 85dvh; overflow-y: auto;
      background: var(--surface); color: var(--text); border-radius: 18px 18px 0 0;
      padding: 18px 20px calc(18px + env(safe-area-inset-bottom)); box-shadow: 0 -6px 24px rgba(0,0,0,.25);
      font-size: 1.1rem; line-height: 1.55;
    }
    .help-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .help-top h2 { margin: 4px 0 8px; font-size: 1.3rem; }
    .help-x { width: 44px; height: 44px; min-height: 44px; padding: 0; border-radius: 50%; flex-shrink: 0; font-size: 1.1rem; }
    ol { margin: 0; padding-left: 1.4rem; display: flex; flex-direction: column; gap: 10px; }
    .tip { margin: 14px 0 0; color: var(--muted); }
    .ok { width: 100%; margin-top: 16px; min-height: 52px; font-size: 1.1rem; }
  `],
})
export class ScreenHelp implements OnInit {
  /** Clave en TUTORIALS (core/help/tutorials.ts). */
  @Input({ required: true }) id!: string;
  t: Tutorial | null = null;
  readonly open = signal(false);

  ngOnInit() { this.t = TUTORIALS[this.id] ?? null; }
}
