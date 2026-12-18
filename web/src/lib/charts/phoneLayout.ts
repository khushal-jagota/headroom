import { useSyncExternalStore } from 'react';
import { COMPACT_LAYOUT_MEDIA_QUERY } from '../compactLayout';

const phone = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY) : null;

/** The app's phone layout, as a React value. On a phone a chart's range switch sits under the
 *  chart, in reach of the thumb while the chart stays in view. */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(
    change => { const media = phone(); media?.addEventListener('change', change); return () => media?.removeEventListener('change', change); },
    () => phone()?.matches ?? false,
    () => false,
  );
}
