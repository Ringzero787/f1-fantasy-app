/**
 * The League page's own chunk (F-191). F-220: the tab asks for it as the pointer or focus arrives, so it is
 * usually there by the click. Not earlier: a browser can remember a failed import, and a blip during an
 * unasked-for load would then break the tab for a reader who had not opened it.
 */
export const loadLeague = () => import('./League');
