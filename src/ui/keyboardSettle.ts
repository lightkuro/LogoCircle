/**
 * Phones: typing into a box opens the keyboard, and iOS slides the page up to keep the box in
 * view. The app is fixed to the screen, so when the keyboard goes the page has to slide back,
 * or the bars stay off the top and bottom of the screen. Put it back once nothing is being typed.
 */
const typing = (el: Element | null): boolean => !!el && (el.matches('input, textarea, select') || (el as HTMLElement).isContentEditable);

export function settleAfterKeyboard(): void {
  if (typeof window === 'undefined') return;
  let timer = 0;
  const settle = (): void => {
    window.clearTimeout(timer);
    // Moving from one box to the next keeps the keyboard up: only settle once focus has gone.
    timer = window.setTimeout(() => {
      if (typing(document.activeElement)) return;
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
      const root = document.scrollingElement;
      if (root && (root.scrollTop || root.scrollLeft)) root.scrollTop = root.scrollLeft = 0;
    }, 60);
  };
  document.addEventListener('focusout', settle);
  window.visualViewport?.addEventListener('resize', settle);
}
