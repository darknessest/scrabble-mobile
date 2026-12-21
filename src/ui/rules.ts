// The rules line: a row of 44 px chips, each a label with an invisible native <select> on top. Used on Home (prefs), in the Ready
// gate and on the game-over stage (host or solo edits, guest reads), and read-only in the Menu.

import type { DictState, SessionSettings } from '../app/types';
import { h } from './dom';

export interface RulesOptions {
  /** 'home': timer, min word, RU words (Home's EN/RU tiles pick the tile set). 'session': merged tile set, timer, min word. */
  layout: 'home' | 'session';
  tone: 'felt' | 'paper';
  onChange(patch: Partial<SessionSettings>): void;
}

export interface RulesUpdate {
  /** Chips are pickers; false draws plain read-only chips. */
  edit: boolean;
  /** Editable chips shown but disabled (the countdown is running). */
  locked?: boolean;
  /** The session dictionary, shown as a bar (downloading) or a red ring (error) under the tile-set chip. */
  dict?: { state: DictState; progress?: number };
}

export interface RulesView {
  el: HTMLElement;
  update(settings: SessionSettings, opts: RulesUpdate): void;
}

export function createRules(o: RulesOptions): RulesView {
  const el = h('div', { class: `rules ${o.tone}`, role: 'group', 'aria-label': 'Rules' });
  return {
    el,
    update(settings, opts) {
      void settings;
      void opts;
    }
  };
}
