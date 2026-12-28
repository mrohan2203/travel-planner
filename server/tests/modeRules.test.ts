import { describe, expect, it } from 'vitest';
import type { Mode } from '../../shared/types.ts';
import { chooseModes, type Availability, type LegScope } from '../src/rules/modeRules.ts';
import { DEFAULT_MODE_THRESHOLDS as T, envName, loadModeThresholds, loadTimingBuffers } from '../src/rules/thresholds.ts';

function availability(...missing: Mode[]): Availability {
  const entry = (mode: Mode) => (missing.includes(mode) ? { available: false, reason: `no ${mode}` } : { available: true });
  return { walk: entry('walk'), cab: entry('cab'), transit: entry('transit'), train: entry('train'), flight: entry('flight') };
}

const modes = (distanceKm: number, missing: Mode[] = [], scope: LegScope = 'door-to-door', t = T) =>
  chooseModes({ distanceKm, scope, availability: availability(...missing) }, t).ranked.map((r) => r.mode);

describe('distance bands', () => {
  it.each<[number, Mode]>([
    [0.3, 'walk'], [1.2, 'walk'],
    [1.21, 'cab'], [5, 'cab'],
    [5.01, 'transit'], [60, 'transit'],
    [60.1, 'train'], [500, 'train'],
    [500.1, 'flight'], [15_000, 'flight'],
  ])('%s km chooses %s when everything is available', (km, expected) => {
    expect(modes(km)[0]).toBe(expected);
  });
});

describe('availability', () => {
  it('falls back to a cab when there is no transit nearby', () => {
    expect(modes(20, ['transit'])[0]).toBe('cab');
  });

  it('uses transit, then a cab, when a medium leg has no train', () => {
    expect(modes(200, ['train'])[0]).toBe('transit');
    expect(modes(200, ['train', 'transit'])[0]).toBe('cab');
  });

  it('flies a medium distance only when no ground mode works, such as between islands', () => {
    expect(modes(150)).toEqual(['train', 'transit', 'cab', 'flight']);
    expect(modes(150, ['train', 'transit', 'cab'])).toEqual(['flight']);
  });

  it('takes the train on a long leg with no airport', () => {
    expect(modes(900, ['flight'])).toEqual(['train']);
  });

  it('returns nothing, with a reason for every mode, when a long leg has no airport or train', () => {
    const { ranked, rejected } = chooseModes(
      { distanceKm: 5000, scope: 'door-to-door', availability: availability('flight', 'train') }, T,
    );
    expect(ranked).toEqual([]);
    expect(rejected.map((r) => r.mode)).toEqual(['flight', 'train', 'transit', 'cab']);
    expect(rejected[0]!.reason).toBe('no flight');
  });

  it('says what was ruled out', () => {
    const { ranked } = chooseModes({ distanceKm: 20, scope: 'door-to-door', availability: availability('transit') }, T);
    expect(ranked[0]).toMatchObject({ ruleId: 'local/cab' });
    expect(ranked[0]!.reason).toContain('no transit');
  });
});

describe('hard limits', () => {
  it('never walks far, even with nothing else available', () => {
    expect(modes(3, ['cab', 'transit'])).toEqual(['walk']);
    expect(modes(4.5, ['cab', 'transit'])).toEqual([]);
  });

  it('never takes a cab past its limit', () => {
    expect(modes(351, ['train', 'transit', 'flight'])).toEqual([]);
  });
});

describe('connector legs to airports and stations', () => {
  it('never uses a train or a flight', () => {
    expect(modes(100, [], 'connector')).toEqual(['transit', 'cab']);
  });

  it('walks a shorter distance than on a door-to-door leg', () => {
    expect(modes(1)[0]).toBe('walk');
    expect(modes(1, [], 'connector')[0]).toBe('cab');
  });
});

describe('configuration', () => {
  it('follows changed thresholds', () => {
    expect(modes(400, [], 'door-to-door', { ...T, mediumMaxKm: 300 })[0]).toBe('flight');
  });

  it('reads overrides from the environment', () => {
    expect(envName('walkMaxKm')).toBe('RULE_WALK_MAX_KM');
    expect(loadModeThresholds({ RULE_WALK_MAX_KM: '2' })).toEqual({ ...T, walkMaxKm: 2 });
    expect(loadTimingBuffers({ RULE_INTERNATIONAL_CHECK_IN_MIN: '180' }).internationalCheckInMin).toBe(180);
  });

  it('refuses values that make no sense', () => {
    expect(() => loadModeThresholds({ RULE_WALK_MAX_KM: 'far' })).toThrow('RULE_WALK_MAX_KM');
    expect(() => loadModeThresholds({ RULE_LOCAL_MAX_KM: '900' })).toThrow('must not decrease');
  });
});
