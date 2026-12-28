// Rebuilds server/src/data/places.json: the cities and towns suggested while an address is typed.
//
// Source: GeoNames (CC BY 4.0), through two npm packages that repackage it.
//
//   npm install --no-save all-the-cities cities.json
//   node scripts/build-places.mjs
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MIN_POPULATION = 5000;

const regionNames = new Map(require('cities.json/admin1.json').map((r) => [r.code, r.name]));
const regions = [''];
const regionIndex = new Map([['', 0]]);
const places = require('all-the-cities')
  .filter((c) => c.population >= MIN_POPULATION)
  .sort((a, b) => b.population - a.population)
  .map((c) => {
    const region = regionNames.get(`${c.country}.${c.adminCode}`) ?? '';
    if (!regionIndex.has(region)) regionIndex.set(region, regions.push(region) - 1);
    const [lon, lat] = c.loc.coordinates;
    return [c.name, regionIndex.get(region), c.country, Number(lat.toFixed(4)), Number(lon.toFixed(4)), c.population];
  });

const json = JSON.stringify({ regions, places });
writeFileSync(new URL('../server/src/data/places.json', import.meta.url), json);
console.log(`places.json: ${places.length} places, ${(json.length / 1024 / 1024).toFixed(1)} MB`);
