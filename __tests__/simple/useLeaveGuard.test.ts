/**
 * @jest-environment jsdom
 *
 * F-161: the picker's unsaved-picks guard, run as the real hook against a stand-in navigator that
 * behaves as expo-router does: a pop is refused while prevention is on, and prevention follows the
 * rendered value from a layout effect.
 */
import { act, createElement, useLayoutEffect, type ReactElement } from 'react';

type Repeat = { repeat: () => void };
let prevented = false;
let onPrevented: ((e: Repeat) => void) | null = null;
const popped: string[] = [];
/** any way off the screen, named so a test can tell the blocked action from a plain back */
const pop = (how: string) => {
  if (prevented) onPrevented!({ repeat: () => { prevented = false; popped.push(how); } });
  else popped.push(how);
};
jest.mock('expo-router', () => ({
  usePreventRemove: (on: boolean, cb: (e: Repeat) => void) => {
    useLayoutEffect(() => { prevented = on; return () => { prevented = false; }; }, [on]);
    onPrevented = on ? cb : null;
  },
}));

import { useLeaveGuard } from '../../src/simple/grid/useLeaveGuard';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// react-dom ships no types and the app needs none
type Root = { render: (el: ReactElement) => void; unmount: () => void };
const { createRoot } = jest.requireActual<{ createRoot: (el: unknown) => Root }>('react-dom/client');

const onBlocked = jest.fn();
let guard: ReturnType<typeof useLeaveGuard>;
let root: Root;
const Screen = (p: { armed: boolean; saved: boolean }) => {
  guard = useLeaveGuard({ ...p, onBlocked, back: () => pop('back') });
  return null;
};
const render = (armed: boolean, saved = false) => act(async () => root.render(createElement(Screen, { armed, saved })));
const go = (fn: () => void) => act(async () => fn());

beforeEach(() => {
  prevented = false; onPrevented = null; popped.length = 0; onBlocked.mockClear();
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(async () => root.unmount()));

it('nothing unsaved: leaving just leaves', async () => {
  await render(false);
  await go(() => pop('swipe'));
  expect(popped).toEqual(['swipe']);
  expect(onBlocked).not.toHaveBeenCalled();
});

it('block, keep editing, block again, leave: the last blocked action is replayed once', async () => {
  await render(true);
  await go(() => pop('swipe'));
  expect(popped).toEqual([]);
  expect(guard.leaving).toBe(true);
  expect(onBlocked).toHaveBeenCalledTimes(1);

  await go(() => guard.clearLeaving());
  expect(guard.leaving).toBe(false);
  expect(popped).toEqual([]);

  await go(() => pop('hardware back'));
  expect(popped).toEqual([]);
  expect(guard.leaving).toBe(true);
  expect(onBlocked).toHaveBeenCalledTimes(2);

  await go(() => guard.discard());
  expect(popped).toEqual(['hardware back']);
  expect(guard.leaving).toBe(false);
});

it('block, save: the guard is off before the screen pops, and it pops once', async () => {
  await render(true);
  await go(() => pop('swipe'));
  await render(true, true); // the picks still differ from the server while the save is on its way
  expect(popped).toEqual(['back']);
  expect(onBlocked).toHaveBeenCalledTimes(1);
  await render(true, true);
  expect(popped).toEqual(['back']);
});

it('block, save fails: the guard is back on', async () => {
  await render(true);
  await go(() => pop('swipe'));
  await render(false); // applying
  await go(() => guard.clearLeaving());
  await render(true);
  await go(() => pop('swipe'));
  expect(popped).toEqual([]);
  expect(onBlocked).toHaveBeenCalledTimes(2);
});
