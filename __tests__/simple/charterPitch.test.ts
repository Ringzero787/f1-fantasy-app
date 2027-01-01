import { NUDGE_REST_MS, charterCover, charterPitchMode, charterReasons, nudgeResting, perPlayerLine } from '../../src/simple/grid/charterPitch';

const owner = { isOwner: true, pending: false, chartered: false, demo: false, amazon: false, offerVisible: true, os: 'ios', admin: false, players: 10, cover: 22 };

describe('who sees the nudge', () => {
  it('the owner, once the store can sell it', () => {
    expect(charterPitchMode(owner)).toBe('buy');
    for (const over of [{ isOwner: false }, { pending: true }, { chartered: true }, { demo: true }, { amazon: true }]) {
      expect(charterPitchMode({ ...owner, admin: true, os: 'android', ...over })).toBe('hidden');
    }
  });
  it('before the sale only an admin on Android, who cannot buy; never on iOS', () => {
    const closed = { ...owner, offerVisible: false };
    expect(charterPitchMode({ ...closed, os: 'android', admin: true })).toBe('preview');
    expect(charterPitchMode({ ...closed, os: 'ios', admin: true })).toBe('hidden');
    expect(charterPitchMode({ ...closed, os: 'android' })).toBe('hidden');
  });
});

it('a league larger than a Charter covers cannot pay for one: the server would refuse it after the charge', () => {
  expect(charterCover(undefined)).toBe(22);
  expect(charterCover(3)).toBe(25);
  expect(charterPitchMode({ ...owner, players: 22 })).toBe('buy');
  expect(charterPitchMode({ ...owner, players: 23 })).toBe('tooLarge');
  expect(charterPitchMode({ ...owner, players: 23, cover: charterCover(3) })).toBe('buy');
});

it('NOT NOW rests the nudge for a week, and a wrong clock cannot hide it for good', () => {
  const now = 1_800_000_000_000;
  expect(nudgeResting(undefined, now)).toBe(false);
  expect(nudgeResting(now + NUDGE_REST_MS, now)).toBe(true);
  expect(nudgeResting(now, now)).toBe(false);
  expect(nudgeResting(now + NUDGE_REST_MS * 50, now)).toBe(false);
});

describe('the price a player', () => {
  it('compares with a pass each, only where it is less', () => {
    expect(perPlayerLine(10, '$39.99', '$14.99')?.text).toBe('For your 10 players that is $4.00 each. A pass is $14.99 each.');
    expect(perPlayerLine(3, '$39.99', '$14.99')?.text).toBe('For your 3 players that is $13.33 each. A pass is $14.99 each.');
    for (const n of [0, 1, 2]) expect(perPlayerLine(n, '$39.99', '$14.99')).toEqual({ title: 'Cheaper from 3 players', text: 'With 3 or more it costs less than a $14.99 pass each.' });
  });
  it('says nothing without two plain dollar prices', () => {
    for (const [a, b] of [['39,99 €', '14,99 €'], ['$39.99', undefined], [undefined, '$14.99'], ['CA$54.99', '$14.99'], ['$1,039.99', '$14.99']] as const) {
      expect(perPlayerLine(10, a, b)).toBeNull();
    }
  });
});

it('the reasons: sums only when the prices are known, and the public listing is said plainly', () => {
  const bare = charterReasons({ players: 10 });
  expect(bare.map((r) => r.title)).not.toContain('Cheaper than a pass each');
  expect(bare.map((r) => r.title)).not.toContain('Cheaper extra places');
  expect(bare.find((r) => r.title === 'Top of league search')?.text).toMatch(/becomes public/);
  const full = charterReasons({ players: 10, charterPrice: '$39.99', passPrice: '$14.99', slotPrice: '$4.99', charterSlotPrice: '$3.99' });
  expect(full).toHaveLength(bare.length + 2);
  expect(full.find((r) => r.title === 'Cheaper extra places')?.text).toContain('$3.99 instead of $4.99');
  expect(charterReasons({ players: 10, slotPrice: '$3.99', charterSlotPrice: '$3.99' })).toHaveLength(bare.length);
});
