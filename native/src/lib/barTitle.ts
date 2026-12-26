/**
 * How far a tab page scrolls (TabScroll's `scrolledFromRest`) while iOS 26
 * folds the large title away: the bar is 106 pt with its large title and 54
 * pt collapsed. Until then the page's top edge rides with the bar's lower
 * edge; after it, a point on the page meets that edge once the page has
 * scrolled this much plus the point's own distance from the top of the page.
 * Only the collapsed bar's height counts, and it doesn't grow with the text,
 * so this holds at every text size, however tall the large title gets.
 */
export const LARGE_TITLE_FOLD = 52;

/** A heading's top and bottom on its page, measured from the top of the scroll content. */
export type HeadingSpan = { top: number; bottom: number };
