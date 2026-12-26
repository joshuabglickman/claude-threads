/**
 * IntelliJ 2026.3 runs its browser in a separate process and copies over only the parts of each frame that changed.
 * Some of those updates get lost, leaving pieces of older content on screen (half a permission card, black blocks).
 * So shortly after the panel changes, `redraw` asks IntelliJ to have the whole frame painted again: at most every
 * quarter second while it keeps changing, and once more after it settles.
 */
export function redrawAfterChanges(root: HTMLElement, redraw: () => void): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let again = false;
  const fire = () => {
    redraw();
    if (again) {
      again = false;
      timer = setTimeout(fire, 250);
    } else {
      timer = null;
    }
  };
  const changed = () => {
    if (timer) again = true;
    else timer = setTimeout(fire, 150);
  };
  new MutationObserver(changed).observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  root.addEventListener('scroll', changed, { capture: true, passive: true }); // scroll events don't bubble
  window.addEventListener('resize', changed);
}
