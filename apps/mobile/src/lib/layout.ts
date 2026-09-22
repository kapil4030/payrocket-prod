import { useWindowDimensions } from 'react-native';

/**
 * The one place the app decides how much horizontal room it has — ported from
 * the prototype's hooks/useLayout so both codebases break at the same widths:
 *  - compact (< 768):   phone — bottom tabs, single column (unchanged).
 *  - regular (768–1199): tablet / small web — left sidebar instead of tabs.
 *  - wide    (>= 1200):  desktop web — sidebar; screens may add a 2nd column.
 * Mobile-first: nothing forks a screen; wider tiers only add the sidebar.
 */
export type LayoutSize = 'compact' | 'regular' | 'wide';

const SIDEBAR_MIN = 768;
const TWO_COLUMN_MIN = 1200;

export interface Layout {
  size: LayoutSize;
  isCompact: boolean;
  hasSidebar: boolean;
  isWide: boolean;
  width: number;
}

export function useLayout(): Layout {
  const { width } = useWindowDimensions();
  const size: LayoutSize = width >= TWO_COLUMN_MIN ? 'wide' : width >= SIDEBAR_MIN ? 'regular' : 'compact';
  return {
    size,
    isCompact: size === 'compact',
    hasSidebar: width >= SIDEBAR_MIN,
    isWide: width >= TWO_COLUMN_MIN,
    width,
  };
}
