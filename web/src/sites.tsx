/** Opening booking sites, and remembering which ones were opened. */
import type { ReactNode } from 'react';
import type { BookingLink, Mode } from '../../shared/types.ts';
import { MODE_LABEL } from './format.ts';

/** A phone can open the site's app. A computer has only the website. */
const onPhone = () => matchMedia('(hover: none) and (pointer: coarse)').matches;

/** Such as "Book cab on Uber". Transit sites often sell nothing in advance, so those are only opened. */
export const bookLabel = (mode: Mode, site: string) =>
  mode === 'transit' ? `Open ${site} for transit` : `Book ${MODE_LABEL[mode].toLowerCase()} on ${site}`;

/**
 * A real link, because browsers block a tab that a script opens. `onOpen` waits
 * until the browser has followed the link, since it can change where the link goes.
 */
export function SiteLink({ link, className, onOpen, blocked, children }: {
  link: BookingLink; className?: string; onOpen?: () => void;
  /** Returns true to ignore a click, such as the second half of a double click. */
  blocked?: () => boolean;
  children: ReactNode;
}) {
  return (
    <a
      className={className} href={link.appUrl && onPhone() ? link.appUrl : link.url} target="_blank" rel="noreferrer"
      onClick={(e) => {
        if (blocked?.()) e.preventDefault();
        else if (onOpen) setTimeout(onOpen);
      }}
    >
      {children}<span className="sr-only"> (opens a new tab)</span>
    </a>
  );
}

const key = (bookingId: string) => `opened:${bookingId}`;

/** Kept for this tab, so a reload does not forget that a site is already open. */
export function openedSteps(bookingId: string): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(key(bookingId)) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export function rememberOpened(bookingId: string, segmentId: string): string[] {
  const steps = [...new Set([...openedSteps(bookingId), segmentId])];
  try {
    sessionStorage.setItem(key(bookingId), JSON.stringify(steps));
  } catch {
    // Storage can be switched off. Only a reload notices.
  }
  return steps;
}
