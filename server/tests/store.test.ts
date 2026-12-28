import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Store } from '../src/booking/store.ts';

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'bookings-')); });
afterEach(() => {
  rmSync(folder, { recursive: true });
  vi.restoreAllMocks();
});

it('starts without a damaged bookings file, and keeps a copy of it', () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  writeFileSync(join(folder, 'bookings.json'), '[{"id":');
  expect(new Store(join(folder, 'bookings.json')).booking('any')).toBeUndefined();
  const copy = readdirSync(folder).find((name) => name.includes('.damaged-'))!;
  expect(readFileSync(join(folder, copy), 'utf8')).toBe('[{"id":');
  expect(said).toHaveBeenCalledOnce();
});
