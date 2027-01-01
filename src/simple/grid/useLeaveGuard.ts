import { useEffect, useRef, useState } from 'react';
import { usePreventRemove } from 'expo-router';

/**
 * The picker's unsaved-picks guard. Leaving with unsaved picks opens the save summary instead of dropping
 * them: the owner picked four drivers, could not save, and left with nothing kept. `usePreventRemove`
 * catches every way off the screen (CANCEL, the hardware back, the iOS swipe, a programmatic pop) and
 * hands us `repeat`, which replays it once the player chooses LEAVE WITHOUT SAVING.
 *
 * `armed` is off while a save is applying (its own `router.back()` must go through). `saved` turns the
 * guard off and then goes back. Both pops run from an effect, after the render that disarms the guard.
 */
export function useLeaveGuard({ armed, saved, onBlocked, back }: {
  armed: boolean;
  saved: boolean;
  onBlocked: () => void;
  back: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const blockedPop = useRef<(() => void) | null>(null);
  usePreventRemove(armed && !discarding && !saved, ({ repeat }) => {
    blockedPop.current = repeat;
    setLeaving(true);
    onBlocked();
  });
  // `back` is a new function each render; only the flags may fire these
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (saved) back(); }, [saved]);
  useEffect(() => {
    if (!discarding) return;
    const repeat = blockedPop.current;
    blockedPop.current = null;
    if (repeat) repeat(); else back();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discarding]);
  return {
    /** a way off the screen was blocked and the player has not answered yet */
    leaving,
    /** KEEP EDITING, or the summary opened for another reason: the next way off is blocked again */
    clearLeaving: () => setLeaving(false),
    discard: () => { setLeaving(false); setDiscarding(true); },
  };
}
