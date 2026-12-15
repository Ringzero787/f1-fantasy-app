/**
 * F-198: the app's ace line comes from config/gameRules, with the bundled number as the fallback.
 */
import * as fs from 'fs';
import * as path from 'path';
import { PRICING_CONFIG } from '../../src/config/pricing.config';

const state: { config: any } = { config: {} };
jest.mock('../../src/store/remoteConfig.store', () => {
  const store: any = (sel: (s: unknown) => unknown) => sel(state);
  store.getState = () => state;
  return { useRemoteConfigStore: store };
});

import { aceMaxPrice, toAceLine, useAceMaxPrice } from '../../src/utils/aceLine';
import { GLOSSARY } from '../../src/config/glossary';

describe('the ace line (F-198)', () => {
  afterEach(() => { state.config = {}; });

  it('is the server value when that is a whole positive number, else the bundled fallback', () => {
    expect(toAceLine(149)).toBe(149);
    expect(toAceLine(200)).toBe(200);
    for (const junk of [undefined, null, 0, -1, 149.5, NaN, Infinity, '149', {}, []]) expect(toAceLine(junk)).toBe(PRICING_CONFIG.ACE_MAX_PRICE);
  });

  it('follows the loaded config, for callers and for components', () => {
    expect(aceMaxPrice()).toBe(PRICING_CONFIG.ACE_MAX_PRICE);
    state.config = { aceMaxPrice: 175 };
    expect(aceMaxPrice()).toBe(175);
    expect(useAceMaxPrice()).toBe(175);
    state.config = undefined;
    expect(aceMaxPrice()).toBe(PRICING_CONFIG.ACE_MAX_PRICE);
  });

  it('bundles the line the server enforces from 2027', () => {
    const core = fs.readFileSync(path.join(__dirname, '../../functions/src/scoring/scoringCore.ts'), 'utf8');
    const server = /export const ACE_MAX_PRICE_2027 = (\d+);/.exec(core);
    expect(server && Number(server[1])).toBe(PRICING_CONFIG.ACE_MAX_PRICE);
  });

  it('is what the written copy quotes, read when shown', () => {
    state.config = { aceMaxPrice: 175 };
    expect(GLOSSARY.ace).toContain('$175 or less');
    state.config = {};
    expect(GLOSSARY.ace).toContain(`$${PRICING_CONFIG.ACE_MAX_PRICE} or less`);
  });

  it('leaves no screen on the bundled constant', () => {
    const root = path.join(__dirname, '../..');
    const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);
    const allowed = new Set(['src/utils/aceLine.ts', 'src/config/pricing.config.ts', 'src/services/remoteConfig.service.ts']);
    const hits = [...walk('src'), ...walk('app')].filter((f) => !allowed.has(f) && /ACE_MAX_PRICE/.test(fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));
    expect(hits).toEqual([]);
    // nor on a bare number: the old line written out beside an ace check (how DriverCard held it)
    const bare = [...walk('src'), ...walk('app')].filter((f) =>
      /(canBeAce|\bace)[^\n]*\b200\b/i.test(fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));
    expect(bare).toEqual([]);
  });
});
