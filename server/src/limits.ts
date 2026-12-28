/** Limits on how often one visitor can ask, so that nobody can use up the free sources or run up a bill for everyone else. */
import type { NextFunction, Request, Response } from 'express';

const MINUTE = 60_000;

/** Requests allowed for one address in a time, for each kind of work. */
export const LIMITS = {
  plan: { most: 30, windowMs: 10 * MINUTE },
  /** One comparison of days uses up to six. */
  day: { most: 60, windowMs: 10 * MINUTE },
  price: { most: 40, windowMs: 10 * MINUTE },
  /** Works through a few hundred routes on this server, without asking anyone else. */
  reach: { most: 30, windowMs: 10 * MINUTE },
  /** Suggestions while typing come quickly. */
  address: { most: 150, windowMs: MINUTE },
  /** Signing in and up, and codes. Each try at a password also takes the server some work. */
  account: { most: 20, windowMs: 10 * MINUTE },
  assistant: { most: 20, windowMs: 10 * MINUTE },
  any: { most: 600, windowMs: MINUTE },
} as const;
export type LimitName = keyof typeof LIMITS;

/** Counts in fixed windows. It lives in memory, so each server process counts for itself. */
export class Counter {
  private readonly most: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private counts = new Map<string, { until: number; used: number }>();

  constructor(most: number, windowMs: number, now: () => number = Date.now) {
    this.most = most;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Zero when this one is allowed. Otherwise the milliseconds to wait. */
  take(key = ''): number {
    const now = this.now();
    let entry = this.counts.get(key);
    if (!entry || entry.until <= now) {
      if (this.counts.size > 10_000) for (const [old, { until }] of this.counts) if (until <= now) this.counts.delete(old);
      entry = { until: now + this.windowMs, used: 0 };
      this.counts.set(key, entry);
    }
    if (entry.used >= this.most) return entry.until - now;
    entry.used++;
    return 0;
  }
}

/** One home or phone usually has a whole /64 of IPv6 addresses, so those count as one visitor. */
export function visitor(ip = ''): string {
  if (!ip.includes(':') || ip.startsWith('::ffff:')) return ip;
  const [head = '', tail] = ip.split('::') as [string, string?];
  const start = head.split(':').filter(Boolean);
  const end = tail?.split(':').filter(Boolean) ?? [];
  return [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end].slice(0, 4).join(':');
}

/** Makes the check for each kind of work. With `on` false nothing is counted. */
export function limiter(on: boolean) {
  return (name: LimitName) => {
    const counter = new Counter(LIMITS[name].most, LIMITS[name].windowMs);
    return (req: Request, res: Response, next: NextFunction): void => {
      const wait = on ? counter.take(visitor(req.ip)) : 0;
      if (!wait) return next();
      const seconds = Math.ceil(wait / 1000);
      res.set('Retry-After', String(seconds)).status(429).json({ error: {
        code: 'TOO_MANY', message: `That is a lot of requests in a short time. Try again in ${seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`}.`,
      } });
    };
  };
}
