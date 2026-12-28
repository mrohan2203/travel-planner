/** How the pages move. Everything here falls back to a plain change where the browser cannot animate it, or the traveller asked for less motion. */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/** Forward goes to the next step, back returns to an earlier one, and same loads something in place. */
export type Way = 'forward' | 'back' | 'same';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Changes the page and lets the old view glide into the new one. Resolves once the new one is there. `after` runs before it is painted. */
export async function glide(change: () => void, way: Way = 'same', after?: () => void): Promise<void> {
  const update = () => {
    flushSync(change);
    after?.();
  };
  // A hidden tab never gets to the change.
  if (!document.startViewTransition || calm() || document.hidden) return update();
  document.documentElement.dataset.way = way;
  const transition = document.startViewTransition(update);
  // A newer transition cuts an older one short, which is fine.
  transition.ready.catch(() => {});
  transition.finished.catch(() => {});
  await transition.updateCallbackDone;
}

/** Waits until a dialog that was closed has slid away. */
export const afterClosing = (dialog: HTMLDialogElement) => Promise.allSettled(dialog.getAnimations().map((a) => a.finished));

/** Closes every open dialog and waits for it to slide away. */
export async function closeDialogs(): Promise<void> {
  await Promise.all([...document.querySelectorAll('dialog')].map((dialog) => {
    if (dialog.open) dialog.close();
    return afterClosing(dialog);
  }));
}

const MOVE_MS = 320;
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

/** Rows slide to their new places when the list is sorted, filtered or gets longer. Each row needs a `data-row` that stays its own. */
export function useSlidingRows(list: RefObject<HTMLElement | null>, order: string): void {
  const before = useRef(new Map<string, number>());
  const rows = () => [...(list.current?.children ?? [])] as HTMLElement[];
  useLayoutEffect(() => {
    const old = before.current;
    before.current = new Map(rows().map((row) => [row.dataset.row!, row.offsetTop]));
    if (!old.size || calm()) return;
    for (const row of rows()) {
      const was = old.get(row.dataset.row!);
      const by = was === undefined ? 0 : was - row.offsetTop;
      if (was === undefined) row.animate({ opacity: [0, 1] }, { duration: MOVE_MS, easing: 'ease-out' });
      // Rows from far away would race across the screen, so they come from nearby.
      else if (by) row.animate({ transform: [`translateY(${Math.max(-innerHeight, Math.min(innerHeight, by))}px)`, 'none'] }, { duration: MOVE_MS, easing: EASE });
    }
  }, [order]);
}
