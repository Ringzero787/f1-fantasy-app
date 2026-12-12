import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from './CopyButton';

/** a stand-in document for the textarea fallback (vitest runs in node) */
function fakeDocument(execResult: boolean | 'throw') {
  const ta = { value: '', style: {} as Record<string, string>, setAttribute: vi.fn(), select: vi.fn(), remove: vi.fn() };
  const doc = {
    createElement: vi.fn(() => ta),
    body: { appendChild: vi.fn() },
    execCommand: vi.fn(() => { if (execResult === 'throw') throw new Error('no'); return execResult; }),
  };
  return { doc, ta };
}

afterEach(() => vi.unstubAllGlobals());

describe('copyText', () => {
  it('uses the async clipboard when it is there', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { doc } = fakeDocument(true);
    vi.stubGlobal('document', doc);
    expect(await copyText('hi')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hi');
    expect(doc.execCommand).not.toHaveBeenCalled();
  });

  it('falls back to a hidden textarea when the clipboard refuses, and removes it', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => { throw new Error('denied'); }) } });
    const { doc, ta } = fakeDocument(true);
    vi.stubGlobal('document', doc);
    expect(await copyText('hi')).toBe(true);
    expect(ta.value).toBe('hi');
    expect(doc.execCommand).toHaveBeenCalledWith('copy');
    expect(ta.remove).toHaveBeenCalled();
  });

  it('falls back when there is no async clipboard, and reports a failed copy', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', fakeDocument(false).doc);
    expect(await copyText('hi')).toBe(false);
    const thrown = fakeDocument('throw');
    vi.stubGlobal('document', thrown.doc);
    expect(await copyText('hi')).toBe(false);
    expect(thrown.ta.remove).toHaveBeenCalled();
  });
});
