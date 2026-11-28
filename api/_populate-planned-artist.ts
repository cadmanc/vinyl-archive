/**
 * Checks one planned artist's Discogs discography and publishes it to missing-albums-data
 * so the site can show "0 Albums, N missing" without waiting for the daily job.
 */
import {
  autoHideSecondaryAlbums,
  updateOwnerFile,
  type HiddenAlbumsFile,
  type PlannedArtist,
} from './_owner-data.js';
import { readDataFile, updateDataFile } from './_data-branch.js';
import {
  creditsAllArtists,
  discogsGet,
  DiscogsNotFoundError,
  vinylReleaseKind,
  type DiscogsArtistReleasesPage,
  type DiscogsMasterVersionsPage,
  type VinylKind,
} from './missing-albums.js';

const ALBUM_RULES = 3;
const MIN_REQUEST_GAP_MS = 1_250;
const MUSICBRAINZ_GAP_MS = 1_100;
const MUSICBRAINZ_URL = 'https://musicbrainz.org/ws/2/';
const USER_AGENT = 'VinylArchive/1.0 (https://records.psamera.com)';
const DISCOGS_MASTER = /discogs\.com\/master\/(\d+)/;
const COMPILATION_SECONDARIES = new Set(['Compilation', 'Live']);

type AlbumKind = VinylKind;

interface ArtistMaster {
  masterId: number;
  title: string;
  year?: number;
  kind?: AlbumKind;
}

interface TypedAlbum {
  title: string;
  year?: number;
  masterIds: number[];
  kind: AlbumKind;
}

interface ArtistDocument {
  cachedAt: string;
  artists: Array<{ id: number; name: string }>;
  masters: ArtistMaster[];
  pagesFetched: number;
  totalPages?: number;
  checked: number;
  albums: ArtistMaster[];
  nonAlbums: number[];
  complete: boolean;
  fullCheckAt: string;
  rules: number;
}

interface SummaryFile {
  artists: Record<
    string,
    {
      cachedAt: string;
      complete: boolean;
      albums: ArtistMaster[] | null;
      checked?: number;
      total?: number;
    }
  >;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function albumKindFromTypes(
  primaryType: string | undefined,
  secondaryTypes: string[] = [],
): AlbumKind | null {
  const primary = primaryType || 'Album';
  if (primary === 'EP') return 'ep';
  if (primary !== 'Album') return null;
  if (secondaryTypes.length === 0) return 'album';
  if (secondaryTypes.length === 1 && secondaryTypes[0] === 'Live') return 'album';
  if (
    secondaryTypes.includes('Remix') &&
    secondaryTypes.every((type) => type === 'Remix' || type === 'Compilation')
  ) {
    return 'album';
  }
  if (
    secondaryTypes.includes('Compilation') &&
    secondaryTypes.every((type) => COMPILATION_SECONDARIES.has(type))
  ) {
    return 'compilation';
  }
  return null;
}

function normalizeMatchText(value: string): string {
  return value
    .toLocaleLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sameTitle(left: string, right: string): boolean {
  const [a, b] = [normalizeMatchText(left), normalizeMatchText(right)];
  return !!a && !!b && (a === b || a.endsWith(` ${b}`) || b.endsWith(` ${a}`));
}

function matchingTypedAlbum(master: ArtistMaster, albums: TypedAlbum[]): TypedAlbum | undefined {
  return albums.find(
    (album) =>
      album.masterIds.includes(master.masterId) ||
      (album.masterIds.length === 0 &&
        album.year === master.year &&
        sameTitle(album.title, master.title)),
  );
}

class Pace {
  private lastDiscogs = 0;
  private lastMusicBrainz = 0;

  constructor(
    private readonly token: string,
    private readonly deadline: number,
  ) {}

  timeLeft(): boolean {
    return Date.now() < this.deadline;
  }

  async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const wait = MIN_REQUEST_GAP_MS - (Date.now() - this.lastDiscogs);
    if (wait > 0) await sleep(wait);
    this.lastDiscogs = Date.now();
    return discogsGet<T>(path, this.token, params, this.deadline + 8_000);
  }

  async musicBrainz<T>(pathname: string, params: Record<string, string>): Promise<T | null> {
    const wait = MUSICBRAINZ_GAP_MS - (Date.now() - this.lastMusicBrainz);
    if (wait > 0) await sleep(wait);
    this.lastMusicBrainz = Date.now();
    const url = new URL(pathname, MUSICBRAINZ_URL);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('fmt', 'json');
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`MusicBrainz ${pathname} failed with ${response.status}`);
    return (await response.json()) as T;
  }
}

async function typedAlbumsFor(artist: PlannedArtist, pace: Pace): Promise<TypedAlbum[] | null> {
  const url = await pace.musicBrainz<{ relations?: Array<{ artist?: { id: string } }> }>('url', {
    resource: `https://www.discogs.com/artist/${artist.id}`,
    inc: 'artist-rels',
  });
  const ids = [
    ...new Set(url?.relations?.map((relation) => relation.artist?.id).filter(Boolean) as string[]),
  ];
  if (!ids.length) return null;
  const albums: TypedAlbum[] = [];
  for (const id of ids) {
    for (const type of ['album', 'ep'] as const) {
      for (let offset = 0; pace.timeLeft(); offset += 100) {
        const page = await pace.musicBrainz<{
          'release-group-count': number;
          'release-groups': Array<{
            title: string;
            'first-release-date'?: string;
            'primary-type'?: string;
            'secondary-types'?: string[];
            relations?: Array<{ url?: { resource?: string } }>;
          }>;
        }>('release-group', {
          artist: id,
          type,
          'release-group-status': 'website-default',
          inc: 'url-rels',
          limit: '100',
          offset: String(offset),
        });
        const groups = page?.['release-groups'] ?? [];
        for (const group of groups) {
          const kind = albumKindFromTypes(
            group['primary-type'] ?? (type === 'ep' ? 'EP' : 'Album'),
            group['secondary-types'],
          );
          if (!kind) continue;
          const year = Number(group['first-release-date']?.slice(0, 4));
          const masterIds = (group.relations ?? [])
            .map((relation) => relation.url?.resource?.match(DISCOGS_MASTER)?.[1])
            .filter((value): value is string => !!value)
            .map(Number);
          albums.push({
            title: group.title,
            ...(year ? { year } : {}),
            masterIds,
            kind,
          });
        }
        if (groups.length < 100 || offset + 100 >= (page?.['release-group-count'] ?? 0)) break;
      }
    }
  }
  return albums;
}

function artistFileName(artist: PlannedArtist): string {
  return `artists/artist-${artist.id}.json`;
}

/**
 * Lists the artist's masters, classifies vinyl albums/EPs/compilations, publishes summary
 * progress, and auto-hides new EPs/compilations. Safe to call after the HTTP response via
 * waitUntil; resumes on the next add or daily job if time runs out.
 */
export async function populatePlannedArtist(
  artist: PlannedArtist,
  discogsToken: string,
  githubToken: string,
  budgetMs = 55_000,
): Promise<{ complete: boolean }> {
  const pace = new Pace(discogsToken, Date.now() + budgetMs);
  const existing = await readDataFile<ArtistDocument>(artistFileName(artist), githubToken);
  const document: ArtistDocument =
    existing && !existing.complete && existing.rules === ALBUM_RULES
      ? existing
      : {
          cachedAt: new Date().toISOString(),
          artists: [{ id: artist.id, name: artist.name }],
          masters: existing?.masters ?? [],
          pagesFetched: existing?.pagesFetched ?? 0,
          totalPages: existing?.totalPages,
          checked: existing?.checked ?? 0,
          albums: existing?.albums ?? [],
          nonAlbums: existing?.nonAlbums ?? [],
          complete: false,
          fullCheckAt: new Date().toISOString(),
          rules: ALBUM_RULES,
        };

  try {
    while (
      (document.totalPages === undefined || document.pagesFetched < document.totalPages) &&
      pace.timeLeft()
    ) {
      const data = await pace.get<DiscogsArtistReleasesPage>(`/artists/${artist.id}/releases`, {
        sort: 'year',
        sort_order: 'asc',
        per_page: '100',
        page: String(document.pagesFetched + 1),
      });
      document.totalPages = data.pagination.pages;
      document.masters.push(
        ...data.releases
          .filter(
            (item) =>
              item.type === 'master' && item.role === 'Main' && creditsAllArtists(item.artist, []),
          )
          .map((item) => ({
            masterId: item.id,
            title: item.title,
            ...(item.year ? { year: item.year } : {}),
          })),
      );
      document.pagesFetched++;
    }

    const listed =
      document.totalPages !== undefined && document.pagesFetched >= document.totalPages;
    let typed: TypedAlbum[] | null = null;
    if (listed && pace.timeLeft()) {
      typed = await typedAlbumsFor(artist, pace);
    }

    while (listed && document.checked < document.masters.length && pace.timeLeft()) {
      const master = document.masters[document.checked];
      if (typed && !matchingTypedAlbum(master, typed)) {
        document.checked++;
        continue;
      }
      try {
        const data = await pace.get<DiscogsMasterVersionsPage>(
          `/masters/${master.masterId}/versions`,
          {
            format: 'Vinyl',
            per_page: '100',
          },
        );
        let kind = vinylReleaseKind(data.versions);
        const matched = typed ? matchingTypedAlbum(master, typed) : undefined;
        if (kind && matched?.kind) kind = matched.kind;
        if (kind) document.albums.push({ ...master, kind });
        else document.nonAlbums.push(master.masterId);
      } catch (error) {
        if (!(error instanceof DiscogsNotFoundError)) throw error;
      }
      document.checked++;
    }

    document.complete = listed && document.checked >= document.masters.length;
    document.cachedAt = new Date().toISOString();
  } catch (error) {
    console.warn(`Planned artist ${artist.name} check stopped:`, error);
  }

  await updateDataFile(
    artistFileName(artist),
    githubToken,
    () => document,
    `Check planned artist ${artist.name}`,
  );

  const summaryEntry = {
    cachedAt: document.cachedAt,
    complete: document.complete,
    albums: document.complete ? document.albums : document.albums.length ? document.albums : null,
    ...(!document.complete
      ? { checked: document.checked, total: document.masters.length || undefined }
      : {}),
  };

  await updateDataFile<SummaryFile>(
    'summary.json',
    githubToken,
    (current) => {
      const artists = { ...(current?.artists ?? {}) };
      artists[artist.name] = summaryEntry;
      return { artists };
    },
    `Summary for planned artist ${artist.name}`,
  );

  const secondary = document.albums
    .filter((album) => album.kind === 'ep' || album.kind === 'compilation')
    .map((album) => album.masterId);
  if (secondary.length) {
    try {
      await updateOwnerFile<HiddenAlbumsFile>(
        'hidden-albums.json',
        githubToken,
        (current) => autoHideSecondaryAlbums(current, secondary),
        `Hide EPs/compilations for ${artist.name}`,
      );
    } catch (error) {
      console.warn('Could not auto-hide secondary albums for planned artist:', error);
    }
  }

  return { complete: document.complete, name: artist.name, summary: summaryEntry };
}
