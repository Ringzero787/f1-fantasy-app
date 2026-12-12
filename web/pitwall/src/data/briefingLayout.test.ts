import { describe, expect, it } from 'vitest';
import { orderRivals, seatLayout, type RivalMove } from './logic';

const mv = (name: string, tag: RivalMove['tag'], likely: number) => ({ name, tag, likely } as RivalMove);

describe('orderRivals (F-194)', () => {
  it('puts threats first, then the likeliest movers', () => {
    const out = orderRivals([mv('a', 'LOW RISK', 20), mv('b', 'COPIES YOU', 85), mv('c', 'THREAT', 45), mv('d', 'THREAT', 70)]);
    expect(out.map((r) => r.name)).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe('seatLayout (F-194)', () => {
  it('a full lineup is just its picks and the constructor', () => {
    expect(seatLayout(['a', 'b', 'c', 'd', 'e'], 'mer')).toEqual({ openSeats: 0, ids: ['a', 'b', 'c', 'd', 'e', 'mer'] });
  });
  it('a single open seat keeps its own tile', () => {
    expect(seatLayout(['a', '', 'c', 'd', 'e'], 'mer')).toEqual({ openSeats: 0, ids: ['a', '', 'c', 'd', 'e', 'mer'] });
  });
  it('two or more open seats become one tile', () => {
    expect(seatLayout(['a', '', '', '', ''], null)).toEqual({ openSeats: 4, ids: ['a'] });
  });
});
