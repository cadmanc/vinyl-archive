import { hasOwnerKey } from './_owner-auth.js';
import {
  updateOwnerFile,
  withPlannedArtist,
  withoutPlannedArtist,
  type PlannedArtist,
  type PlannedArtistsFile,
} from './_owner-data.js';
import { populatePlannedArtist } from './_populate-planned-artist.js';

const DISCOGS_API_URL = 'https://api.discogs.com';
const DISCOGS_USER_AGENT = 'VinylArchive/1.0';

type VercelRequest = {
  method?: string;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
};

type VercelResponse = {
  status: (statusCode: number) => VercelResponse;
  setHeader: (name: string, value: string) => VercelResponse;
  json: (body: unknown) => VercelResponse;
};

function positiveInteger(value: string | string[] | undefined): number | null {
  const parsed = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function queryString(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

async function discogsGet<T>(
  path: string,
  token: string,
  params: Record<string, string>,
): Promise<T> {
  const url = new URL(path, DISCOGS_API_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': DISCOGS_USER_AGENT,
      Authorization: `Discogs token=${token}`,
    },
  });
  if (!response.ok) throw new Error(`Discogs ${path} failed with ${response.status}`);
  return (await response.json()) as T;
}

/** When the Vercel minute isn't enough, the free GitHub job finishes the artist overnight. */
async function requestMissingAlbumsRefresh(githubToken: string): Promise<void> {
  const response = await fetch(
    'https://api.github.com/repos/cadmanc/vinyl-archive/actions/workflows/missing-albums-refresh.yml/dispatches',
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${githubToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main' }),
    },
  );
  if (!response.ok) {
    console.warn(`Could not start missing-albums refresh: ${response.status}`);
  }
}

/**
 * Owner-only: search Discogs artists (GET ?q=), add one to the plan (PUT ?artistId=),
 * or remove one (DELETE ?artistId=). Adding one checks only that artist on Discogs and saves the result.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  const ownerKey = process.env.WANTLIST_OWNER_KEY?.trim();
  const discogsToken = process.env.DISCOGS_TOKEN?.trim();
  const githubToken = process.env.GITHUB_DATA_TOKEN?.trim();
  if (!ownerKey || !discogsToken || !githubToken) {
    res.status(503).json({ error: 'Planned artists storage is unavailable' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');

  if (!hasOwnerKey(req, ownerKey)) {
    res.status(401).json({ error: 'Only the owner can manage planned artists' });
    return;
  }

  if (req.method === 'GET') {
    const q = queryString(req.query.q);
    if (q.length < 2) {
      res.status(400).json({ error: 'A search of at least 2 characters is required' });
      return;
    }
    try {
      const data = await discogsGet<{
        results: Array<{ id: number; title: string; thumb?: string }>;
      }>('/database/search', discogsToken, { q, type: 'artist', per_page: '10' });
      res.status(200).json({
        results: data.results.map((result) => ({
          id: result.id,
          name: result.title,
          thumb: result.thumb || undefined,
        })),
      });
    } catch {
      res.status(502).json({ error: 'Discogs artist search failed' });
    }
    return;
  }

  if (req.method !== 'PUT' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'GET, PUT, DELETE').status(405).json({ error: 'Method not allowed' });
    return;
  }

  const artistId = positiveInteger(req.query.artistId);
  if (!artistId) {
    res.status(400).json({ error: 'An artistId is required' });
    return;
  }

  try {
    if (req.method === 'DELETE') {
      const saved = await updateOwnerFile<PlannedArtistsFile>(
        'planned-artists.json',
        githubToken,
        (current) => withoutPlannedArtist(current, artistId),
        `Remove planned artist ${artistId}`,
      );
      res.status(200).json(saved);
      return;
    }

    const artist = await discogsGet<{ id: number; name: string }>(
      `/artists/${artistId}`,
      discogsToken,
      {},
    );
    const entry: PlannedArtist = { id: artist.id, name: artist.name };
    const saved = await updateOwnerFile<PlannedArtistsFile>(
      'planned-artists.json',
      githubToken,
      (current) => withPlannedArtist(current, entry),
      `Plan artist ${artist.name}`,
    );
    // Only this artist — not the whole library. Partial progress is saved if time runs out.
    let check: Awaited<ReturnType<typeof populatePlannedArtist>> | undefined;
    try {
      check = await populatePlannedArtist(entry, discogsToken, githubToken);
    } catch (error) {
      console.error(`Could not populate planned artist ${entry.name}:`, error);
    }
    if (check && !check.complete) {
      try {
        await requestMissingAlbumsRefresh(githubToken);
      } catch (error) {
        console.warn('Could not start missing-albums refresh:', error);
      }
    }
    res.status(200).json({ ...saved, ...(check ? { check } : {}) });
  } catch (error) {
    console.error('Planned artists could not be saved:', error);
    res.status(502).json({ error: 'Planned artists could not be saved' });
  }
}
