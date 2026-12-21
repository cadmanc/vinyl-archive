import { Release } from '../../shared/models/release.model';
import { CollectionComponent, formatPacificDateTime } from './collection.component';
import { HiddenAlbumsService } from './hidden-albums.service';
import { artistCreditKey } from './missing-albums.service';
import {
  artistHeadingParts,
  artistSection,
  groupCollection,
  normalizeArtistSortKey,
  sortCollection,
} from './collection.utils';

describe('formatPacificDateTime', () => {
  it('formats the long date and time in Pacific time', () => {
    expect(formatPacificDateTime(new Date('2026-11-18T21:25:00Z'))).toBe(
      'Wednesday, November 18, 2026 · 1:25 PM PST',
    );
  });

  it('labels daylight saving time as PDT', () => {
    expect(formatPacificDateTime(new Date('2026-07-04T19:05:00Z'))).toBe(
      'Saturday, July 4, 2026 · 12:05 PM PDT',
    );
  });
});

describe('sortCollection', () => {
  const release = (
    id: number,
    artist: string,
    title: string,
    year?: number,
    originalYear?: number,
  ): Release => ({
    id,
    instanceId: id,
    basicInfo: { artists: [artist], title, year, originalYear, formats: [] },
    playCount: 0,
    dateAdded: new Date('2026-01-01'),
  });

  it('sorts artists, then original year, with pressing year fallback and title tie-break', () => {
    const releases = [
      release(1, 'B Artist', 'Later', 1990, 1980),
      release(2, 'A Artist', 'Zulu', 1995, 1970),
      release(3, 'A Artist', 'Alpha', 1985, 1970),
      release(4, 'A Artist', 'Fallback', 1980),
    ];

    expect(sortCollection(releases).map(({ id }) => id)).toEqual([3, 2, 4, 1]);
  });

  it('ignores leading articles when sorting and navigating artists', () => {
    expect(normalizeArtistSortKey('  The Beach Boys')).toBe('beach boys');
    expect(normalizeArtistSortKey('"The Rocky Horror Picture Show" Original Cast')).toBe(
      'rocky horror picture show" original cast',
    );
    expect(normalizeArtistSortKey('“The Rocky Horror Picture Show” Original Cast')).toBe(
      'rocky horror picture show” original cast',
    );
    expect(normalizeArtistSortKey("'The Example'")).toBe("example'");
    expect(artistSection('"The Rocky Horror Picture Show" Original Cast')).toBe('R');
    expect(artistSection('“The Rocky Horror Picture Show” Original Cast')).toBe('R');
    expect(artistSection("'The Example'")).toBe('E');
    expect(artistSection('Radiohead')).toBe('R');
    expect(
      sortCollection([release(1, 'The Beach Boys', 'A'), release(2, 'The Beatles', 'B')]).map(
        (item) => item.id,
      ),
    ).toEqual([1, 2]);
    expect(artistSection('The Beach Boys')).toBe('B');
    expect(artistSection('123 Records')).toBe('#');
    expect(artistSection('!Bang')).toBe('#');
  });

  it('groups artists while preserving separate pressings and chronological order', () => {
    const groups = groupCollection([
      release(1, 'The Beach Boys', 'Later Album', 2015, 1970),
      release(2, 'The Beach Boys', 'Earlier Album', 2010, 1965),
      release(3, 'The Beach Boys', 'Earlier Album', 2015, 1965),
      release(4, '9 Club', 'Numbered Album', 2020, 1980),
    ]);

    expect(groups.map((group) => group.heading)).toEqual(['9 Club', 'The Beach Boys']);
    expect(groups[1].releases.map((item) => item.id)).toEqual([2, 3, 1]);
    expect(groups[1].releases).toHaveLength(3);
    expect(artistSection(groups[0].heading)).toBe('#');
  });

  it('lists joint credits under a first artist who also has solo records', () => {
    const joint = (id: number, artists: string[], title: string, originalYear: number) => ({
      ...release(id, artists[0], title, originalYear, originalYear),
      basicInfo: { artists, title, year: originalYear, originalYear, formats: [] },
    });
    const groups = groupCollection([
      release(1, 'Janis Joplin', 'Pearl', 2012, 1971),
      joint(2, ['Janis Joplin', 'Big Brother & The Holding Company'], 'Live At Winterland', 1998),
      joint(3, ['Labrinth', 'Sia', 'Diplo', 'LSD (53)'], 'LSD', 2019),
    ]);

    expect(groups.map((group) => group.heading)).toEqual([
      'Janis Joplin',
      'Labrinth, Sia, Diplo, LSD',
    ]);
    expect(groups[0].releases.map((item) => item.id)).toEqual([1, 2]);
  });

  it('folds "And The …" band credits under the solo artist when both are owned', () => {
    const groups = groupCollection([
      release(1, 'Tom Petty', 'Full Moon Fever', 2017, 1989),
      release(2, 'Tom Petty And The Heartbreakers', 'Damn The Torpedoes', 2017, 1979),
      release(3, 'Tom Petty And The Heartbreakers', 'Southern Accents', 2011, 1985),
      release(4, 'Siouxsie And The Banshees', 'Juju', 2018, 1981),
    ]);

    expect(groups.map((group) => group.heading)).toEqual([
      'Siouxsie And The Banshees',
      'Tom Petty',
    ]);
    expect(
      groups.find((group) => group.heading === 'Tom Petty')?.releases.map((r) => r.id),
    ).toEqual([2, 3, 1]);
  });

  it('files No Artist releases under their label', () => {
    const control: Release = {
      ...release(1, 'No Artist', 'Shepard Fairey Obey Giant Control', 2012),
      basicInfo: {
        artists: ['No Artist'],
        artistCredits: [{ name: 'No Artist', id: 355 }],
        title: 'Shepard Fairey Obey Giant Control',
        year: 2012,
        formats: [],
        label: 'Serato Pressings',
        catalogNumber: 'SCV-AS003',
      },
    };
    const [group] = groupCollection([control]);
    expect(group.heading).toBe('Serato Pressings');
    expect(artistHeadingParts(group)).toEqual([{ name: 'Serato Pressings' }]);
  });

  it('links an owned artist from the exact Discogs credit', () => {
    const older = release(1, 'Bad Brains', 'Bad Brains', 1982);
    const newer = release(2, 'Bad Brains', 'I Against I', 1986);
    newer.basicInfo.artistCredits = [{ name: 'Bad Brains', id: 251561 }];

    expect(artistHeadingParts(groupCollection([older, newer])[0])).toEqual([
      { name: 'Bad Brains', url: 'https://www.discogs.com/artist/251561' },
    ]);
  });

  it('links each artist separately for a joint heading and preserves the solo link when folded', () => {
    const solo = release(1, 'Janis Joplin', 'Pearl', 1971);
    const joint = release(2, 'Janis Joplin', 'Live At Winterland', 1998);
    const credits = [
      { name: 'Janis Joplin', id: 268775 },
      { name: 'Big Brother & The Holding Company', id: 137360 },
    ];
    solo.basicInfo.artistCredits = credits.slice(0, 1);
    joint.basicInfo.artists = credits.map(({ name }) => name);
    joint.basicInfo.artistCredits = credits;

    expect(artistHeadingParts(groupCollection([joint])[0])).toEqual([
      { name: 'Janis Joplin', url: 'https://www.discogs.com/artist/268775' },
      { name: 'Big Brother & The Holding Company', url: 'https://www.discogs.com/artist/137360' },
    ]);
    expect(artistHeadingParts(groupCollection([joint, solo])[0])).toEqual([
      { name: 'Janis Joplin', url: 'https://www.discogs.com/artist/268775' },
    ]);
  });

  it('links a planned artist even with no owned records', () => {
    expect(
      artistHeadingParts({ key: 'artist', heading: 'Artist', releases: [], plannedArtistId: 42 }),
    ).toEqual([{ name: 'Artist', url: 'https://www.discogs.com/artist/42' }]);
  });

  it('leaves legacy or ambiguous credits as text without guessing artist IDs', () => {
    const first = release(1, 'Artist', 'First', 1980);
    const second = release(2, 'Artist (2)', 'Second', 1982);
    expect(artistHeadingParts(groupCollection([first])[0])).toEqual([{ name: 'Artist' }]);

    first.basicInfo.artistCredits = [{ name: 'Artist', id: 10 }];
    second.basicInfo.artistCredits = [{ name: 'Artist (2)', id: 20 }];
    expect(artistHeadingParts(groupCollection([first, second])[0])).toEqual([{ name: 'Artist' }]);
  });
});

describe('CollectionComponent original year display', () => {
  it('distinguishes fetching and completed unknown states', () => {
    const component = new CollectionComponent({} as any, {} as any);
    const item: Release = {
      id: 1,
      instanceId: 1,
      basicInfo: { title: 'Album', artists: ['Artist'], formats: [] },
      playCount: 0,
      dateAdded: new Date(),
    };

    component.resolutionStates.set({ 1: 'fetching' });
    expect(component.originalYear(item)).toBe('Fetching...');
    component.resolutionStates.set({ 1: 'unknown' });
    expect(component.originalYear(item)).toBe('Unknown');
  });

  it('toggles an expanded tracklist without changing the record', () => {
    const component = new CollectionComponent({} as any, {} as any);

    expect(component.isExpanded(7)).toBe(false);
    component.toggleExpanded(7);
    expect(component.isExpanded(7)).toBe(true);
    component.toggleExpanded(7);
    expect(component.isExpanded(7)).toBe(false);
  });

  it('formats runtime and label/catalog metadata compactly', () => {
    const component = new CollectionComponent({} as any, {} as any);
    const item: Release = {
      id: 7,
      instanceId: 7,
      basicInfo: {
        title: 'Album',
        artists: ['Artist'],
        formats: [],
        totalRuntimeSeconds: 245,
        label: 'Atlantic',
        catalogNumber: 'SD 16018',
        format: 'LP, Reissue',
        detailsFetched: true,
      },
      playCount: 0,
      dateAdded: new Date(),
    };

    expect(component.runtimeLabel(item)).toBe('4:05');
    expect(component.labelAndCatalog(item)).toBe('Atlantic · SD 16018');
    expect(component.formatLabel(item)).toBe('LP, Reissue');
  });

  it('shows Fetching before detail completion and Unknown after a completed empty result', () => {
    const component = new CollectionComponent({} as any, {} as any);
    const pending: Release = {
      id: 8,
      instanceId: 8,
      basicInfo: { title: 'Pending', artists: ['Artist'], formats: [] },
      playCount: 0,
      dateAdded: new Date(),
    };
    const completed = {
      ...pending,
      basicInfo: { ...pending.basicInfo, detailsFetched: true, tracklist: [], trackCount: 0 },
    };

    expect(component.trackCountLabel(pending)).toBe('Fetching...');
    expect(component.trackCountLabel(completed)).toBe(0);
    expect(component.labelAndCatalog(completed)).toBe('Unknown');
  });
});

describe('CollectionComponent hidden missing albums', () => {
  afterEach(() => localStorage.clear());

  const emptyWantlist = {
    isWantedMaster: () => false,
    isWanted: () => false,
  } as any;

  const filterStub = (wantedOnly = false) =>
    ({
      filters: () => ({ wantedOnly }),
      hasActiveFilters: () => wantedOnly,
    }) as any;

  it('stops counting hidden albums as missing and lists them for unhiding', () => {
    const hidden = new HiddenAlbumsService();
    const component = new CollectionComponent(
      {} as any,
      {} as any,
      {} as any,
      filterStub(),
      {} as any,
      emptyWantlist,
      hidden,
    );
    const release: Release = {
      id: 1,
      instanceId: 1,
      basicInfo: { title: 'Owned', artists: ['Artist'], formats: [] },
      playCount: 0,
      dateAdded: new Date(),
    };
    const [group] = groupCollection([release]);
    component.artistAlbums.set({
      [artistCreditKey(['Artist'])]: {
        status: 'ready',
        value: [
          { masterId: 10, title: 'Studio Album', year: 2001 },
          { masterId: 11, title: 'Compilation', year: 2005 },
        ],
      },
    } as any);

    hidden.hidden.set(new Set([11]));

    expect(component.missingAlbums(group).map((album) => album.masterId)).toEqual([10]);
    expect(component.hiddenMissingAlbums(group).map((album) => album.masterId)).toEqual([11]);
    expect(component.missingSummary(group)).toBe('1 Album, 1 missing');

    hidden.hidden.set(new Set());
    expect(component.missingAlbums(group)).toHaveLength(2);
  });

  it('includes wanted missing albums in the artist summary', () => {
    const wantlist = {
      isWantedMaster: (masterId: number) => masterId === 10 || masterId === 12,
      isWanted: () => false,
    } as any;
    const component = new CollectionComponent(
      {} as any,
      {} as any,
      {} as any,
      filterStub(),
      {} as any,
      wantlist,
      new HiddenAlbumsService(),
    );
    const release: Release = {
      id: 1,
      instanceId: 1,
      basicInfo: { title: 'Owned', artists: ['Slightly Stoopid'], formats: [] },
      playCount: 0,
      dateAdded: new Date(),
    };
    const [group] = groupCollection([release, { ...release, id: 2, instanceId: 2 }]);
    component.artistAlbums.set({
      [artistCreditKey(['Slightly Stoopid'])]: {
        status: 'ready',
        value: [
          { masterId: 10, title: 'A', year: 1996 },
          { masterId: 11, title: 'B', year: 1998 },
          { masterId: 12, title: 'C', year: 2005 },
        ],
      },
    } as any);

    expect(component.missingSummary(group)).toBe('2 Albums, 3 missing, 2 wanted');
  });

  it("combines the missing albums of an artist's solo and joint credits", () => {
    const component = new CollectionComponent(
      {} as any,
      {} as any,
      {} as any,
      filterStub(),
      {} as any,
      emptyWantlist,
      new HiddenAlbumsService(),
    );
    const owned = (id: number, artists: string[]): Release => ({
      id,
      instanceId: id,
      basicInfo: { title: `Owned ${id}`, artists, formats: [] },
      playCount: 0,
      dateAdded: new Date(),
    });
    const solo = ['Janis Joplin'];
    const joint = ['Janis Joplin', 'Big Brother & The Holding Company'];
    const [group] = groupCollection([owned(1, solo), owned(2, joint)]);
    const shared = { masterId: 20, title: 'Big Brother & The Holding Company', year: 1971 };

    component.artistAlbums.set({
      [artistCreditKey(solo)]: { status: 'ready', value: [shared] },
    } as any);
    expect(component.artistAlbumsState(group)).toEqual({ status: 'loading' });

    component.artistAlbums.set({
      [artistCreditKey(solo)]: { status: 'ready', value: [shared] },
      [artistCreditKey(joint)]: {
        status: 'ready',
        value: [{ masterId: 21, title: 'Cheap Thrills', year: 1968 }, shared],
      },
    } as any);
    expect(component.missingAlbums(group).map((album) => album.masterId)).toEqual([21, 20]);
    expect(component.missingSummary(group)).toBe('2 Albums, 2 missing');
  });
});
