/**
 * A Copy chip (F-192): writes `text()` to the clipboard and says so for two seconds. Falls back to
 * a hidden textarea and execCommand where the async clipboard is missing or refused (an older
 * browser, a page not focused); if both fail it says the copy did not work rather than pretending.
 */
import { useEffect, useState } from 'react';

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* refused: try the old way */ }
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta?.remove();
  }
}

export function CopyButton({ text, label = 'Copy', title }: { text: () => string; label?: string; title?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = window.setTimeout(() => setState('idle'), 2000);
    return () => window.clearTimeout(t);
  }, [state]);
  return (
    <>
      <button type="button" className="chip" title={title} onClick={() => { void copyText(text()).then((ok) => setState(ok ? 'done' : 'failed')); }}>
        {state === 'done' ? 'Copied ✓' : state === 'failed' ? 'Copy failed' : label}
      </button>
      <span className="visually-hidden" role="status" aria-live="polite">{state === 'done' ? 'Copied to the clipboard' : state === 'failed' ? 'Copy did not work' : ''}</span>
    </>
  );
}
