/**
 * Runs in the page. Returns the colour iOS should take from the bar at the top edge, or the
 * reason it would blur the top instead. Follows WebKit's rules as described in
 * https://github.com/rexdotsh/ios-pwa-top-blur; only a real iPhone shows the blur itself.
 */
export const topEdge = () => {
  let el = document.elementFromPoint(innerWidth / 2, 4);
  while (el && !['fixed', 'sticky'].includes(getComputedStyle(el).position)) el = el.parentElement;
  if (!el) return 'blurred: nothing is fixed at the top';
  const box = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const name = el.className || el.id;
  if (box.width < innerWidth * 0.9 || box.height <= 10 || box.height > innerHeight / 2) return `blurred: ${name} has the wrong size`;
  if (!style.backgroundColor.startsWith('rgb(') || style.opacity !== '1' || (style.backdropFilter || 'none') !== 'none') return `blurred: ${name} is not solid`;
  return style.backgroundColor;
};
