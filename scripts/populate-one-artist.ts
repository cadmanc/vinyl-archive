/**
 * Finishes (or resumes) one planned artist's Discogs check outside Vercel's 60s limit.
 * Usage: npx tsx --env-file=/tmp/va-prod.env scripts/populate-one-artist.ts 29262 "George Clinton"
 */
import { populatePlannedArtist } from '../api/_populate-planned-artist.js';

async function main(): Promise<void> {
  const id = Number(process.argv[2]);
  const name = process.argv[3];
  if (!Number.isInteger(id) || id <= 0 || !name) {
    throw new Error('Usage: populate-one-artist.ts <artistId> "<name>"');
  }
  const token = process.env['DISCOGS_TOKEN']?.trim();
  const github = process.env['GITHUB_DATA_TOKEN']?.trim();
  if (!token || !github) throw new Error('DISCOGS_TOKEN and GITHUB_DATA_TOKEN are required');

  let round = 0;
  for (;;) {
    round++;
    const result = await populatePlannedArtist({ id, name }, token, github, 10 * 60_000);
    console.log(`round ${round}`, result);
    if (result.complete) break;
    if (round >= 5) throw new Error(`Still incomplete after ${round} rounds`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
