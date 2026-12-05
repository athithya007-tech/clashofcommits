/**
 * Hit-testing for game buttons and deploy field (PRD §6.5).
 * Local copy of button rects until shared/game-contract.ts is merged from Track 1.
 */
import type { BaseScreenId, ButtonId, OverlayId, TargetId } from './state';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ButtonDef {
  id: TargetId;
  screens: readonly (BaseScreenId | OverlayId)[];
  rect: Rect;
}

export const BUTTON_RECTS: Record<TargetId, ButtonDef> = {
  HOME_ATTACK: { id: 'HOME_ATTACK', screens: ['HOME'], rect: { x: 20, y: 450, w: 120, h: 60 } },
  HOME_ARMY: { id: 'HOME_ARMY', screens: ['HOME'], rect: { x: 180, y: 450, w: 120, h: 60 } },
  HOME_WALL: { id: 'HOME_WALL', screens: ['HOME'], rect: { x: 820, y: 450, w: 120, h: 60 } },
  ARMY_TRAIN: { id: 'ARMY_TRAIN', screens: ['ARMY'], rect: { x: 640, y: 400, w: 200, h: 60 } },
  ARMY_CLOSE: { id: 'ARMY_CLOSE', screens: ['ARMY'], rect: { x: 840, y: 70, w: 30, h: 30 } },
  MATCH_NEXT: { id: 'MATCH_NEXT', screens: ['MATCH_FOUND'], rect: { x: 800, y: 380, w: 140, h: 70 } },
  MATCH_END: { id: 'MATCH_END', screens: ['MATCH_FOUND'], rect: { x: 20, y: 460, w: 140, h: 60 } },
  BATTLE_SURRENDER: { id: 'BATTLE_SURRENDER', screens: ['IN_BATTLE'], rect: { x: 20, y: 460, w: 140, h: 60 } },
  END_RETURN_HOME: { id: 'END_RETURN_HOME', screens: ['BATTLE_END'], rect: { x: 390, y: 440, w: 180, h: 60 } },
  POPUP_RELOAD: { id: 'POPUP_RELOAD', screens: ['CONNECTION_LOST', 'RELOAD_POPUP'], rect: { x: 400, y: 300, w: 160, h: 50 } },
  GEM_CONFIRM: { id: 'GEM_CONFIRM', screens: ['GEM_CONFIRM'], rect: { x: 300, y: 300, w: 160, h: 50 } },
  GEM_CANCEL: { id: 'GEM_CANCEL', screens: ['GEM_CONFIRM'], rect: { x: 500, y: 300, w: 160, h: 50 } },
  FIELD: { id: 'FIELD', screens: ['MATCH_FOUND'], rect: { x: 300, y: 100, w: 480, h: 400 } },
};

const SINGLE_TAP_BUTTONS: readonly ButtonId[] = [
  'HOME_ATTACK',
  'HOME_ARMY',
  'HOME_WALL',
  'ARMY_TRAIN',
  'ARMY_CLOSE',
  'MATCH_NEXT',
  'MATCH_END',
  'BATTLE_SURRENDER',
  'END_RETURN_HOME',
  'POPUP_RELOAD',
  'GEM_CONFIRM',
  'GEM_CANCEL',
];

export function inRect(x: number, y: number, r: Rect): boolean {
  return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}

export function isPointInField(x: number, y: number): boolean {
  return inRect(x, y, BUTTON_RECTS.FIELD.rect);
}

/**
 * Hit-test a single tap against the currently live screen or overlay.
 * If an overlay is shown, ONLY the overlay's buttons are live (PRD §6.5).
 */
export function hitTestSingleTap(screen: BaseScreenId, overlay: OverlayId | null, x: number, y: number): ButtonId | null {
  const activeScreen: BaseScreenId | OverlayId = overlay ?? screen;
  for (const id of SINGLE_TAP_BUTTONS) {
    const def = BUTTON_RECTS[id];
    if (def.screens.includes(activeScreen) && inRect(x, y, def.rect)) {
      return id;
    }
  }
  return null;
}

export function buttonCenter(id: TargetId): { x: number; y: number } {
  const r = BUTTON_RECTS[id].rect;
  return { x: r.x + Math.floor(r.w / 2), y: r.y + Math.floor(r.h / 2) };
}
