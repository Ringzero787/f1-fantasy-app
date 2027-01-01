/** The launch-time update prompt's decision, with the device's own system taken into account (F-161). */
import { updateGate } from '../../src/utils/updateGate';

const config = { minVersion: '2.13.0' as string | null, latestVersion: '2.14.0' as string | null, updateMessage: null as string | null, minOs: { ios: '17.0', android: 26 } as unknown };
const mode = (current: string | null, over: Partial<typeof config> = {}, os = 'ios', osVersion: string | number | undefined = '18.1') =>
  updateGate(current, { ...config, ...over }, os, osVersion).mode;

it('blocks below the floor, suggests below the latest, and is silent when up to date', () => {
  expect(mode('2.9.0')).toBe('force');
  expect(mode('2.13.0')).toBe('soft');
  expect(mode('2.14.0')).toBe('none');
  expect(updateGate('2.9.0', { ...config, updateMessage: 'Hi' }, 'ios', '18.1').message).toBe('Hi');
});

it('a device too old for the update is neither blocked nor nagged', () => {
  for (const v of ['15.1', '16.3.1', '16.7']) expect(mode('2.9.0', {}, 'ios', v)).toBe('none');
  expect(mode('2.13.0', {}, 'ios', '16.7')).toBe('none');
  expect(mode('2.9.0', {}, 'ios', '17.0')).toBe('force');
  expect(mode('2.9.0', {}, 'android', 25)).toBe('none');
  expect(mode('2.9.0', {}, 'android', 26)).toBe('force');
});

it('without a readable OS minimum the version rules stand', () => {
  for (const minOs of [undefined, null, '17.0', {}, { ios: null }, { ios: 'new' }, { android: 99 }]) {
    expect(mode('2.9.0', { minOs }, 'ios', '15.1')).toBe('force');
  }
  expect(mode('2.9.0', {}, 'ios', undefined)).toBe('force');
});

it('fails open on missing or unreadable versions', () => {
  expect(mode(null)).toBe('none');
  expect(mode('2.9.0', { minVersion: null, latestVersion: null })).toBe('none');
  expect(mode('2.9.0', { minVersion: 'x', latestVersion: 'y' })).toBe('none');
});
