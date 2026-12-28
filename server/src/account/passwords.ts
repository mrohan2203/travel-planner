/** Passwords are kept only as scrypt hashes, which are slow to guess and cannot be turned back. */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/** 32 MB and roughly a tenth of a second for each try, as OWASP suggests for scrypt. */
const COST = { N: 2 ** 15, r: 8, p: 3 };
const HASH_BYTES = 32;

const derive = (password: string, salt: Buffer, { N, r, p }: Required<Pick<ScryptOptions, 'N' | 'r' | 'p'>>) =>
  new Promise<Buffer>((resolve, reject) => {
    // The same letters can be typed as different bytes on a Mac and on Windows.
    scrypt(password.normalize('NFKC'), salt, HASH_BYTES, { N, r, p, maxmem: 256 * N * r }, (error, key) => (error ? reject(error) : resolve(key)));
  });

/** Holds its own settings, so they can be raised later without breaking older hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, COST);
  return [COST.N, COST.r, COST.p, salt.toString('base64'), hash.toString('base64')].join(':');
}

/** Compared when there is no such account, so that the answer takes just as long. */
const NOBODY = hashPassword(randomBytes(16).toString('hex'));

export async function passwordMatches(password: string, stored: string | undefined): Promise<boolean> {
  const [N, r, p, salt, hash] = (stored ?? await NOBODY).split(':') as [string, string, string, string, string];
  const wanted = Buffer.from(hash, 'base64');
  const given = await derive(password, Buffer.from(salt, 'base64'), { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(given, wanted) && stored !== undefined;
}
