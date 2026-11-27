/**
 * The frame ratio (width / height) a carousel gives an image: the image's own ratio, held between a very tall
 * (9:16) and a very wide (1.91:1) limit so a panorama or a long screenshot cannot make the post absurdly flat or
 * tall. The image itself is never cropped: inside the frame it is shown whole (object-contain).
 */
export const CAROUSEL_MIN_RATIO = 9 / 16;
export const CAROUSEL_MAX_RATIO = 1.91;

export function carouselRatio(width: number, height: number) {
  if (!(width > 0) || !(height > 0)) return 1;
  return Math.min(CAROUSEL_MAX_RATIO, Math.max(CAROUSEL_MIN_RATIO, width / height));
}

/**
 * Whether the image at `position` should have its picture loaded. `low` and `high` are the first and last image that have
 * been showing so far, and `ahead` is how many pictures beyond them are loaded as well (the feed uses 1, so a post of ten
 * photos does not download all ten for someone who only scrolls past); `Infinity` loads them all. A picture that has been
 * loaded stays loaded when the carousel moves on, because the range only grows.
 */
export function shouldLoadImage(position: number, range: { low: number; high: number }, ahead: number) {
  return position >= range.low - ahead && position <= range.high + ahead;
}

/** The range of images shown so far, widened to take in `index`. Returns the same object when nothing changes. */
export function widenRange(range: { low: number; high: number }, index: number) {
  return index >= range.low && index <= range.high ? range : { low: Math.min(range.low, index), high: Math.max(range.high, index) };
}

/** The image a "?i=" address asks for, as a 0-based position inside `count` images (0 when absent or invalid). */
export function imageFromParam(value: string | null | undefined, count: number) {
  if (!value || !/^\d{1,3}$/.test(value)) return 0;
  return Math.min(Math.max(0, count - 1), Number(value));
}
