/** Gives each step its own place in the browser's history, so that Back goes to the step before and does not leave the site. */
import { useEffect, useLayoutEffect, useRef } from 'react';

interface Page<T> {
  /** When it was opened. Later pages have higher numbers. */
  n: number;
  key: string;
  state: T;
  /** How far down the traveller was. */
  y: number;
}

export function usePages<T>({ ready, name, url, state, replaces, onReturn }: {
  /** False until the page in the address bar has been opened. */
  ready: boolean;
  /** Tells one page from another. */
  name: string;
  url: string;
  /** What it takes to show this page again. */
  state: T;
  /** True when Back should skip the page that is being left. */
  replaces: (left: string) => boolean;
  /** Shows an earlier page again. Answers with the name of the page shown when that is another one. `animated` is true when the browser has already animated the change. */
  onReturn: (state: T, y: number, back: boolean, animated: boolean) => string | undefined;
}): { forget: () => void } {
  const pages = useRef(new Map<string, Page<T>>());
  const here = useRef<string>(undefined);
  const count = useRef(0);
  const current = () => (here.current === undefined ? undefined : pages.current.get(here.current));

  useLayoutEffect(() => {
    if (!ready) return;
    const page = current();
    if (page?.key === name) return;
    const id = Math.random().toString(36).slice(2);
    if (!page || replaces(page.key)) history.replaceState({ page: id }, '', url);
    else history.pushState({ page: id }, '', url);
    here.current = id;
    pages.current.set(id, { n: ++count.current, key: name, state, y: scrollY });
  }, [ready, name]);
  useLayoutEffect(() => {
    const page = current();
    // While an earlier page is on its way, the screen still shows the one being left.
    if (page?.key === name) page.state = state;
  });

  const latest = useRef(onReturn);
  latest.current = onReturn;
  useEffect(() => {
    history.scrollRestoration = 'manual';
    const scrolled = () => { const page = current(); if (page) page.y = scrollY; };
    const popped = (e: PopStateEvent) => {
      const id = (e.state as { page?: string } | null)?.page;
      const page = id === undefined ? undefined : pages.current.get(id);
      // Opened before a reload, or typed into the address bar. The address says what to show.
      if (!page) return location.reload();
      const back = page.n < (current()?.n ?? Infinity);
      here.current = id;
      page.key = latest.current(page.state, page.y, back, (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition ?? false) ?? page.key;
    };
    addEventListener('scroll', scrolled, { passive: true });
    addEventListener('popstate', popped);
    return () => { removeEventListener('scroll', scrolled); removeEventListener('popstate', popped); };
  }, []);

  return { forget: () => pages.current.clear() };
}
