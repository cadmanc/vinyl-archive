import { Release } from '../../shared/models/release.model';

export const COLLECTION_LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

export interface CollectionGroup {
  key: string;
  heading: string;
  releases: Release[];
  /** Discogs credit keys for missing-albums lookup when this group has no owned releases. */
  creditKeys?: string[];
  /** Artist added to plan collecting before any owned record. */
  planned?: boolean;
  plannedArtistId?: number;
}

export interface ArtistHeadingPart {
  name: string;
  url?: string;
}

/** Match the heading's actual credit, not a band folded under a solo artist or a record label. */
export function artistHeadingParts(group: CollectionGroup): ArtistHeadingPart[] {
  const urlFor = (id: number) => `https://www.discogs.com/artist/${id}`;
  if (group.plannedArtistId) {
    return [{ name: group.heading, url: urlFor(group.plannedArtistId) }];
  }

  const matching = group.releases.filter(
    (release) =>
      displayArtist(release) === group.heading && !isNoArtist(release.basicInfo.artists[0]),
  );
  const names = matching[0]?.basicInfo.artists;
  if (!names?.length) return [{ name: group.heading }];

  return names.map((rawName, index) => {
    const name = stripDiscogsNumber(rawName);
    const creditedNames = new Set(matching.map((release) => release.basicInfo.artists[index]));
    const ids = new Set(
      matching.flatMap(
        ({ basicInfo }) =>
          basicInfo.artistCredits
            ?.filter(
              (credit) =>
                credit.name === rawName && Number.isSafeInteger(credit.id) && credit.id > 0,
            )
            .map((credit) => credit.id) ?? [],
      ),
    );
    // Disambiguation suffixes are hidden in headings; avoid guessing between two artists.
    const [id] = ids;
    return creditedNames.size === 1 && ids.size === 1 ? { name, url: urlFor(id) } : { name };
  });
}

export function displayArtist(release: Release): string {
  return release.basicInfo.artists.map(stripDiscogsNumber).join(', ');
}

export function normalizeArtistSortKey(artist: string): string {
  const normalized = artist
    .trim()
    .replace(/^["'“”‘’]+/, '')
    .trim()
    .toLocaleLowerCase();
  return normalized.replace(/^(the|an|a)\s+/, '');
}

export function artistSection(artist: string): string {
  const firstCharacter = normalizeArtistSortKey(artist).charAt(0).toUpperCase();
  return /^[A-Z]$/.test(firstCharacter) ? firstCharacter : '#';
}

export function collectionSortYear(release: Release): number {
  return release.basicInfo.originalYear ?? release.basicInfo.year ?? Number.POSITIVE_INFINITY;
}

export function sortCollection(releases: Release[]): Release[] {
  return [...releases].sort((left, right) => {
    const artistComparison = normalizeArtistSortKey(displayArtist(left)).localeCompare(
      normalizeArtistSortKey(displayArtist(right)),
      undefined,
      { sensitivity: 'base' },
    );
    if (artistComparison !== 0) return artistComparison;

    const yearComparison = collectionSortYear(left) - collectionSortYear(right);
    if (yearComparison !== 0) return yearComparison;

    const titleComparison = left.basicInfo.title.localeCompare(right.basicInfo.title, undefined, {
      sensitivity: 'base',
    });
    if (titleComparison !== 0) return titleComparison;

    return left.id - right.id;
  });
}

function stripDiscogsNumber(artist: string): string {
  return artist.replace(/\s+\(\d+\)$/, '');
}

/**
 * A joint credit such as "Janis Joplin, Big Brother & The Holding Company" is listed under
 * its first artist when that artist also has solo records in the collection.
 *
 * A band credit like "Tom Petty And The Heartbreakers" folds under the lead name when that
 * person also has solo records here (Discogs keeps them as separate artists).
 */
function groupHeading(release: Release, soloArtists: Set<string>): string {
  const [first, ...others] = release.basicInfo.artists;
  if (isNoArtist(first) && others.length === 0) {
    const label = (release.basicInfo.label || release.basicInfo.labels?.[0] || '').trim();
    if (label) return stripDiscogsNumber(label);
  }
  if (others.length > 0 && soloArtists.has(first)) return stripDiscogsNumber(first);
  if (others.length === 0) {
    const folded = foldBandUnderSolo(first, soloArtists);
    if (folded) return folded;
  }
  return displayArtist(release);
}

function isNoArtist(artist: string | undefined): boolean {
  return (
    artist !== undefined &&
    stripDiscogsNumber(artist).localeCompare('No Artist', undefined, { sensitivity: 'base' }) === 0
  );
}

/** "Name And/& The …" → "Name" when that solo artist is also in the collection. */
function foldBandUnderSolo(artist: string, soloArtists: Set<string>): string | null {
  const name = stripDiscogsNumber(artist);
  const match = name.match(/^(.+?)\s+(?:And|&)\s+The\s+.+$/i);
  if (!match) return null;
  const lead = match[1];
  for (const solo of soloArtists) {
    const soloName = stripDiscogsNumber(solo);
    if (soloName.localeCompare(lead, undefined, { sensitivity: 'base' }) === 0) return soloName;
  }
  return null;
}

export function groupCollection(releases: Release[]): CollectionGroup[] {
  const groups = new Map<string, CollectionGroup>();
  const soloArtists = new Set(
    releases
      .filter((release) => release.basicInfo.artists.length === 1)
      .map((release) => release.basicInfo.artists[0]),
  );

  for (const release of sortCollection(releases)) {
    const heading = groupHeading(release, soloArtists);
    const key = normalizeArtistSortKey(heading);
    const existing = groups.get(key);
    if (existing) {
      existing.releases.push(release);
    } else {
      groups.set(key, { key, heading, releases: [release] });
    }
  }

  for (const group of groups.values()) {
    group.releases.sort(
      (left, right) =>
        collectionSortYear(left) - collectionSortYear(right) ||
        left.basicInfo.title.localeCompare(right.basicInfo.title, undefined, {
          sensitivity: 'base',
        }) ||
        left.id - right.id,
    );
  }

  return [...groups.values()].sort((left, right) => {
    const sectionComparison = sectionRank(left.heading) - sectionRank(right.heading);
    if (sectionComparison !== 0) return sectionComparison;
    return normalizeArtistSortKey(left.heading).localeCompare(
      normalizeArtistSortKey(right.heading),
      undefined,
      { sensitivity: 'base' },
    );
  });
}

function sectionRank(artist: string): number {
  const section = artistSection(artist);
  return section === '#' ? 0 : section.charCodeAt(0) - 64;
}
