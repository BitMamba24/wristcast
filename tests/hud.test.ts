import { describe, expect, it } from 'vitest';
import { CooldownRings, hudBlocksGame, hudReduce, initialHud } from '../src/hudState';

describe('thin HUD state', () => {
  it('spells the controls out on the first visit only', () => {
    expect(initialHud(false).firstRun).toBe(true);
    expect(initialHud(true).firstRun).toBe(false);
    expect(hudReduce(initialHud(false), 'enter').firstRun).toBe(false);
  });

  it('starts with nothing open and the webcam preview on', () => {
    const s = initialHud(true);
    expect(s).toMatchObject({ help: false, settings: false, preview: true });
    expect(hudBlocksGame(s)).toBe(false);
  });

  it('opens and closes the help sheet, which takes the keys from the game', () => {
    let s = hudReduce(initialHud(true), 'toggleHelp');
    expect(s.help).toBe(true);
    expect(hudBlocksGame(s)).toBe(true);
    s = hudReduce(s, 'toggleHelp');
    expect(s.help).toBe(false);
  });

  it('shows one popover at a time', () => {
    let s = hudReduce(initialHud(true), 'toggleSettings');
    expect(s.settings).toBe(true);
    expect(hudBlocksGame(s)).toBe(false);
    s = hudReduce(s, 'toggleHelp');
    expect(s).toMatchObject({ help: true, settings: false });
    s = hudReduce(s, 'toggleSettings');
    expect(s).toMatchObject({ help: false, settings: true });
    expect(hudReduce(s, 'close')).toMatchObject({ help: false, settings: false });
  });

  it('hides and shows the preview without touching the popovers', () => {
    let s = hudReduce(hudReduce(initialHud(true), 'toggleSettings'), 'togglePreview');
    expect(s).toMatchObject({ preview: false, settings: true });
    s = hudReduce(s, 'togglePreview');
    expect(s.preview).toBe(true);
  });

  it('entering the game closes whatever was open', () => {
    const s = hudReduce(hudReduce(initialHud(false), 'toggleHelp'), 'enter');
    expect(s).toMatchObject({ help: false, settings: false, firstRun: false });
  });
});

describe('cooldown rings', () => {
  it('empties from full as the rest runs down, whatever its length', () => {
    const r = new CooldownRings();
    expect(r.update('star', 14)).toBe(1);
    expect(r.update('star', 7)).toBeCloseTo(0.5);
    expect(r.update('star', 1.4)).toBeCloseTo(0.1);
    expect(r.update('star', 0)).toBe(0);
  });

  it('starts over on the next cast and keeps spells apart', () => {
    const r = new CooldownRings();
    r.update('star', 14);
    r.update('star', 0);
    expect(r.update('star', 2)).toBe(1);
    expect(r.update('sunlance', 1)).toBe(1);
    expect(r.update('star', 1)).toBeCloseTo(0.5);
  });

  it('is empty for a spell that never rests', () => {
    expect(new CooldownRings().update('fireball', 0)).toBe(0);
  });
});
