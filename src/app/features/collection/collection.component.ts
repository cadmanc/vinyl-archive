import { Component, computed, OnDestroy, OnInit, signal, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';
import { DatabaseService } from '../../core/database.service';
import { Release } from '../../shared/models/release.model';
import { ReleaseCoverDirective } from '../../shared/directives/release-cover.directive';
import { MasterReleaseService } from '../discogs/master-release.service';
import { FilterService } from '../../shared/services/filter.service';
import {
  artistCreditKey,
  MissingAlbum,
  missingAlbumLabel,
  MissingAlbumsService,
  pressingLabel,
  pressingSummary,
  VinylPressing,
} from './missing-albums.service';
import { WantlistService } from './wantlist.service';
import { HiddenAlbumsService } from './hidden-albums.service';
import { PlannedArtistsService } from './planned-artists.service';
import { CollectionValueService } from './collection-value.service';
import { MenuDrawerComponent } from '../../layout/menu-drawer/menu-drawer.component';
import { SearchSheetComponent } from '../player/search-sheet/search-sheet.component';
import { PlayHistorySheetComponent } from '../player/play-history-sheet/play-history-sheet.component';
import { StatsSheetComponent } from '../stats/stats-sheet/stats-sheet.component';
import { AchievementsSheetComponent } from '../achievements/achievements-sheet/achievements-sheet.component';
import { ChangelogSheetComponent } from '../changelog/changelog-sheet/changelog-sheet.component';
import { NavigationControlsComponent } from '../../layout/navigation-controls/navigation-controls.component';
import {
  artistHeadingParts,
  artistSection,
  COLLECTION_LETTERS,
  CollectionGroup,
  groupCollection,
  normalizeArtistSortKey,
  sortCollection,
} from './collection.utils';

export { sortCollection } from './collection.utils';

type ResolutionState = 'fetching' | 'unknown';

const PACIFIC_DATE = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'full',
  timeZone: 'America/Los_Angeles',
});
const PACIFIC_TIME = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'America/Los_Angeles',
  timeZoneName: 'short',
});

export function formatPacificDateTime(date: Date): string {
  return `${PACIFIC_DATE.format(date)} · ${PACIFIC_TIME.format(date)}`;
}

// "Various" credits hundreds of thousands of releases, so it has no meaningful discography.
const MISSING_ALBUMS_EXCLUDED_ARTISTS = new Set(['various']);

type LoadState<T> =
  | { status: 'loading'; checked?: number; total?: number }
  | { status: 'ready'; value: T }
  | { status: 'error' };

/** Every artist credit in a group; a group can hold an artist's solo and joint credits. */
function albumsKeys(group: CollectionGroup): string[] {
  if (group.releases.length > 0) {
    return [
      ...new Set(group.releases.map((release) => artistCreditKey(release.basicInfo.artists))),
    ];
  }
  return group.creditKeys ?? [];
}

function toggled<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) {
    next.delete(value);
  } else {
    next.add(value);
  }
  return next;
}

function countCopies(releases: Release[]): number {
  return releases.reduce((total, release) => total + (release.copies ?? 1), 0);
}

@Component({
  selector: 'app-collection',
  standalone: true,
  imports: [
    CommonModule,
    ReleaseCoverDirective,
    NavigationControlsComponent,
    MenuDrawerComponent,
    SearchSheetComponent,
    PlayHistorySheetComponent,
    StatsSheetComponent,
    AchievementsSheetComponent,
    ChangelogSheetComponent,
  ],
  templateUrl: './collection.component.html',
  styleUrls: ['./collection.component.scss'],
})
export class CollectionComponent implements OnInit, OnDestroy {
  @ViewChild(PlayHistorySheetComponent) historySheet?: PlayHistorySheetComponent;

  readonly letters = COLLECTION_LETTERS;
  releases = signal<Release[]>([]);
  currentTime = signal(formatPacificDateTime(new Date()));
  private clockTimer = setInterval(
    () => this.currentTime.set(formatPacificDateTime(new Date())),
    1000,
  );
  isLoading = signal(true);
  resolutionStates = signal<Record<number, ResolutionState>>({});
  expandedReleases = signal<Set<number>>(new Set());
  menuOpen = signal(false);
  searchOpen = signal(false);
  historyOpen = signal(false);
  statsOpen = signal(false);
  achievementsOpen = signal(false);
  changelogOpen = signal(false);

  filteredReleases = computed(() => {
    this.filterService.filters();
    return this.releases().filter((release) => this.filterService.matchesFilters(release));
  });
  wantedOnly = computed(() => this.filterService.filters().wantedOnly);
  groups = computed(() => {
    this.plannedArtists.artists();
    this.wantlist.wantedMasters();
    this.hiddenAlbums.hidden();
    this.artistAlbums();
    const wantedOnly = this.wantedOnly();
    const includePlanned = wantedOnly || !this.hasActiveFilters();
    const base = includePlanned
      ? this.withPlannedArtists(groupCollection(this.filteredReleases()))
      : groupCollection(this.filteredReleases());
    const visible = wantedOnly
      ? base.filter((group) => this.wantedMissingAlbums(group).length > 0)
      : base;
    return visible.map((group) => ({ ...group, headingParts: artistHeadingParts(group) }));
  });
  /** Totals across the whole collection, shown once the missing albums summary has loaded. */
  overview = computed(() => {
    if (this.summaryStatus() !== 'ready') return null;
    this.plannedArtists.artists();
    this.wantlist.wantedMasters();
    this.hiddenAlbums.hidden();
    const artists = this.withPlannedArtists(groupCollection(this.releases())).filter((group) =>
      this.supportsMissingAlbums(group),
    );
    let missing = 0;
    let wanted = 0;
    for (const group of artists) {
      const albums = this.missingAlbums(group);
      missing += albums.length;
      wanted += albums.filter((album) => this.hasWantedPressing(album.masterId)).length;
    }
    return { artists: artists.length, missing, wanted };
  });
  totalCopies = computed(() => countCopies(this.releases()));
  filteredCopies = computed(() => countCopies(this.filteredReleases()));
  hasActiveFilters = computed(() => this.filterService.hasActiveFilters());
  availableSections = computed(
    () => new Set(this.groups().map((group) => artistSection(group.heading))),
  );
  ownedMasterIds = computed(
    () =>
      new Set(
        this.releases()
          .map((release) => release.basicInfo.masterId)
          .filter((id): id is number => id !== undefined),
      ),
  );
  artistAlbums = signal<Record<string, LoadState<MissingAlbum[]>>>({});
  /** Server-side check progress for artists whose albums aren't saved yet. */
  serverProgress = signal<Record<string, { checked: number; total?: number }>>({});
  summaryStatus = signal<'loading' | 'ready' | 'error'>('loading');
  expandedArtists = signal<Set<string>>(new Set());
  albumPressings = signal<Record<number, LoadState<VinylPressing[]>>>({});
  expandedAlbums = signal<Set<number>>(new Set());
  openHiddenLists = signal<Set<string>>(new Set());
  readonly pressingSummary = pressingSummary;
  readonly pressingLabel = pressingLabel;
  readonly missingAlbumLabel = missingAlbumLabel;
  get detailProgress() {
    return (
      this.masterReleaseService.releaseDetailProgress?.() ?? {
        total: 0,
        completed: 0,
        inProgress: false,
      }
    );
  }

  constructor(
    private db: DatabaseService,
    private masterReleaseService: MasterReleaseService,
    private router: Router,
    private filterService: FilterService,
    private missingAlbumsService: MissingAlbumsService,
    readonly wantlist: WantlistService,
    readonly hiddenAlbums: HiddenAlbumsService,
    readonly collectionValue: CollectionValueService,
    readonly plannedArtists: PlannedArtistsService,
  ) {
    this.masterReleaseService.releaseDetailUpdated?.pipe(takeUntil(this.destroy$)).subscribe(() => {
      void this.refreshReleases();
    });
    this.db.collectionChanged?.pipe(takeUntil(this.destroy$)).subscribe(() => {
      void this.refreshReleases();
    });
  }

  private destroy$ = new Subject<void>();

  ngOnDestroy(): void {
    clearInterval(this.clockTimer);
    if (this.planSearchTimer) clearTimeout(this.planSearchTimer);
    this.destroy$.next();
    this.destroy$.complete();
  }

  async ngOnInit(): Promise<void> {
    // These filters no longer have controls; clear any value saved before they were removed.
    if (this.filterService.filters().excludeBoxSets) this.filterService.setExcludeBoxSets(false);
    if (this.filterService.filters().notPlayedIn6Months) {
      this.filterService.setNotPlayedIn6Months(false);
    }
    void this.loadMissingAlbumsSummary();
    void this.wantlist.load();
    void this.plannedArtists.load();
    void this.collectionValue.load();
    try {
      const releases = await this.db.getAllReleases();
      this.releases.set(sortCollection(releases));
      this.markUnresolvedReleasesAsFetching(releases);
      void this.masterReleaseService.startReleaseDetailEnrichment();
      void Promise.all(releases.map((release) => this.resolveIfNeeded(release))).catch((error) => {
        console.error('Failed to resolve collection release years:', error);
      });
    } catch (error) {
      console.error('Failed to load collection:', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  originalYear(release: Release): string | number {
    if (release.basicInfo.originalYear != null) return release.basicInfo.originalYear;
    return this.resolutionStates()[release.id] === 'fetching' ? 'Fetching...' : 'Unknown';
  }

  scrollToSection(letter: string): void {
    document.getElementById(`collection-section-${letter}`)?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  }

  sectionKey(heading: string): string {
    return artistSection(heading);
  }

  toggleExpanded(releaseId: number): void {
    this.expandedReleases.update((expanded) => {
      const next = new Set(expanded);
      if (next.has(releaseId)) next.delete(releaseId);
      else next.add(releaseId);
      return next;
    });
  }

  isExpanded(releaseId: number): boolean {
    return this.expandedReleases().has(releaseId);
  }

  toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  closeMenu(): void {
    this.menuOpen.set(false);
  }

  clearFilters(): void {
    this.filterService.resetFilters();
    this.filterService.setExcludeBoxSets(false);
  }

  planArtistOpen = signal(false);
  planArtistQuery = signal('');
  private planSearchTimer: ReturnType<typeof setTimeout> | null = null;

  private withPlannedArtists(groups: CollectionGroup[]): CollectionGroup[] {
    const keys = new Set(groups.map((group) => group.key));
    const planned: CollectionGroup[] = [];
    for (const artist of this.plannedArtists.artists()) {
      const heading = artist.name.replace(/\s+\(\d+\)$/, '');
      const key = normalizeArtistSortKey(heading);
      if (keys.has(key)) continue;
      planned.push({
        key,
        heading,
        releases: [],
        creditKeys: [artist.name],
        planned: true,
        plannedArtistId: artist.id,
      });
      keys.add(key);
    }
    return [...groups, ...planned].sort((left, right) =>
      left.key.localeCompare(right.key, undefined, { sensitivity: 'base' }),
    );
  }

  togglePlanArtist(): void {
    this.planArtistOpen.update((open) => !open);
    if (!this.planArtistOpen()) {
      this.planArtistQuery.set('');
      this.plannedArtists.clearSearch();
    }
  }

  onPlanArtistQuery(value: string): void {
    this.planArtistQuery.set(value);
    if (this.planSearchTimer) clearTimeout(this.planSearchTimer);
    this.planSearchTimer = setTimeout(() => {
      void this.plannedArtists.search(value);
    }, 300);
  }

  async addPlannedArtist(artistId: number): Promise<void> {
    const added = await this.plannedArtists.add(artistId);
    if (!added) return;
    this.planArtistQuery.set('');
    this.planArtistOpen.set(false);
    this.expandedArtists.update((current) =>
      new Set(current).add(normalizeArtistSortKey(added.artist.name.replace(/\s+\(\d+\)$/, ''))),
    );
    if (added.check?.summary.albums) {
      this.setArtistAlbums(added.check.name, {
        status: 'ready',
        value: added.check.summary.albums,
      });
    } else if (added.check) {
      this.serverProgress.update((current) => ({
        ...current,
        [added.check!.name]: {
          checked: added.check!.summary.checked ?? 0,
          total: added.check!.summary.total,
        },
      }));
    }
    // One quiet refresh for auto-hidden EPs/comps — no polling loop.
    void this.loadMissingAlbumsSummary(true);
  }

  async removePlannedArtist(group: CollectionGroup): Promise<void> {
    if (!group.plannedArtistId) return;
    await this.plannedArtists.remove(group.plannedArtistId);
  }

  /** True when this planned artist still needs more Discogs work (or none has landed yet). */
  needsDiscogsCheck(group: CollectionGroup): boolean {
    if (!group.plannedArtistId || !this.plannedArtists.canEdit()) return false;
    if (this.artistAlbumsState(group)?.status === 'ready') return false;
    return true;
  }

  async checkPlannedArtist(group: CollectionGroup): Promise<void> {
    if (!group.plannedArtistId || this.plannedArtists.pending()) return;
    await this.addPlannedArtist(group.plannedArtistId);
  }

  supportsMissingAlbums(group: CollectionGroup): boolean {
    return !MISSING_ALBUMS_EXCLUDED_ARTISTS.has(group.key);
  }

  isArtistExpanded(key: string): boolean {
    return this.wantedOnly() || this.expandedArtists().has(key);
  }

  missingAlbums(group: CollectionGroup): MissingAlbum[] {
    return this.unownedAlbums(group).filter((album) => !this.hiddenAlbums.isHidden(album.masterId));
  }

  /** Missing albums with at least one pressing on the wantlist. */
  wantedMissingAlbums(group: CollectionGroup): MissingAlbum[] {
    return this.missingAlbums(group).filter((album) => this.hasWantedPressing(album.masterId));
  }

  /** Albums listed under an artist — all missing, or only wanted when that filter is on. */
  visibleMissingAlbums(group: CollectionGroup): MissingAlbum[] {
    return this.wantedOnly() ? this.wantedMissingAlbums(group) : this.missingAlbums(group);
  }

  hiddenMissingAlbums(group: CollectionGroup): MissingAlbum[] {
    if (this.wantedOnly()) return [];
    return this.unownedAlbums(group).filter((album) => this.hiddenAlbums.isHidden(album.masterId));
  }

  private unownedAlbums(group: CollectionGroup): MissingAlbum[] {
    const state = this.artistAlbumsState(group);
    if (state?.status !== 'ready') return [];
    const owned = this.ownedMasterIds();
    return state.value.filter((album) => !owned.has(album.masterId));
  }

  isHiddenListOpen(group: CollectionGroup): boolean {
    return this.openHiddenLists().has(group.key);
  }

  toggleHiddenList(group: CollectionGroup): void {
    this.openHiddenLists.update((current) => toggled(current, group.key));
  }

  async hideAlbum(masterId: number): Promise<void> {
    await this.hiddenAlbums.hide(masterId);
    if (!this.hiddenAlbums.isHidden(masterId)) return;
    this.expandedAlbums.update((current) => {
      const next = new Set(current);
      next.delete(masterId);
      return next;
    });
  }

  /** The group's credits combined: ready once every credit is, with shared albums listed once. */
  artistAlbumsState(group: CollectionGroup): LoadState<MissingAlbum[]> | undefined {
    const states = albumsKeys(group).map((key) => this.artistAlbums()[key]);
    if (states.length === 1) return states[0];
    if (states.some((state) => state?.status === 'error')) return { status: 'error' };
    const ready = states.filter(
      (state): state is { status: 'ready'; value: MissingAlbum[] } => state?.status === 'ready',
    );
    if (ready.length < states.length) {
      return states.some((state) => state) ? { status: 'loading' } : undefined;
    }
    const albums = new Map<number, MissingAlbum>();
    for (const album of ready.flatMap((state) => state.value)) albums.set(album.masterId, album);
    const value = [...albums.values()].sort(
      (left, right) =>
        (left.year ?? Number.POSITIVE_INFINITY) - (right.year ?? Number.POSITIVE_INFINITY) ||
        left.title.localeCompare(right.title),
    );
    return { status: 'ready', value };
  }

  private groupProgress(group: CollectionGroup): { checked: number; total?: number } | undefined {
    return albumsKeys(group)
      .map((key) => this.serverProgress()[key])
      .find((progress) => progress);
  }

  checkingMessage(group: CollectionGroup): string {
    const progress = this.groupProgress(group);
    const counted = progress?.total
      ? ` (${progress.checked} of ${progress.total} titles so far)`
      : '';
    return `Still being checked on Discogs${counted}. Use Check to continue, or wait for the daily job.`;
  }

  missingSummary(group: CollectionGroup): string {
    const state = this.artistAlbumsState(group);
    if (state?.status === 'ready') {
      const wanted = this.wantedMissingAlbums(group).length;
      if (this.wantedOnly()) return `${wanted} wanted`;
      const owned = group.releases.length;
      const missing = this.missingAlbums(group).length;
      const wantedPart = wanted > 0 ? `, ${wanted} wanted` : '';
      return `${owned} ${owned === 1 ? 'Album' : 'Albums'}, ${missing} missing${wantedPart}`;
    }
    if (this.summaryStatus() !== 'ready') return 'Missing albums';
    const progress = this.groupProgress(group);
    if (progress?.total) return `Checking ${progress.checked} of ${progress.total}`;
    return 'Checking Discogs…';
  }

  toggleArtistMissing(group: CollectionGroup): void {
    this.expandedArtists.update((current) => toggled(current, group.key));
  }

  isAlbumExpanded(masterId: number): boolean {
    return this.expandedAlbums().has(masterId);
  }

  pressingsState(masterId: number): LoadState<VinylPressing[]> | undefined {
    return this.albumPressings()[masterId];
  }

  readyPressings(masterId: number): VinylPressing[] {
    const state = this.albumPressings()[masterId];
    return state?.status === 'ready' ? state.value : [];
  }

  /** True when this missing album has at least one pressing on the wantlist. */
  hasWantedPressing(masterId: number): boolean {
    if (this.wantlist.isWantedMaster(masterId)) return true;
    return this.readyPressings(masterId).some((pressing) =>
      this.wantlist.isWanted(pressing.releaseId),
    );
  }

  toggleAlbum(masterId: number): void {
    this.expandedAlbums.update((current) => toggled(current, masterId));
    if (this.isAlbumExpanded(masterId)) void this.wantlist.load(true);
    const state = this.albumPressings()[masterId];
    if (this.isAlbumExpanded(masterId) && (!state || state.status === 'error')) {
      void this.loadPressings(masterId);
    }
  }

  reloadSummary(): void {
    void this.loadMissingAlbumsSummary();
  }

  retryPressings(masterId: number): void {
    void this.loadPressings(masterId);
  }

  private async loadMissingAlbumsSummary(quiet = false): Promise<void> {
    if (!quiet) this.summaryStatus.set('loading');
    try {
      // Counts leave out hidden albums, so both arrive before anything is shown.
      const [summary] = await Promise.all([
        this.missingAlbumsService.loadSummary(),
        this.hiddenAlbums.load(true),
      ]);
      this.artistAlbums.update((current) => {
        const next = { ...current };
        for (const [key, entry] of Object.entries(summary.artists)) {
          if (entry.albums && next[key]?.status !== 'ready') {
            next[key] = { status: 'ready', value: entry.albums };
          }
        }
        return next;
      });
      const progress: Record<string, { checked: number; total?: number }> = {};
      for (const [key, entry] of Object.entries(summary.artists)) {
        if (!entry.albums) progress[key] = { checked: entry.checked ?? 0, total: entry.total };
      }
      this.serverProgress.set(progress);
      this.summaryStatus.set('ready');
    } catch (error) {
      console.error('Failed to load missing albums summary:', error);
      if (!quiet) this.summaryStatus.set('error');
    }
  }

  private async loadPressings(masterId: number): Promise<void> {
    this.albumPressings.update((current) => ({ ...current, [masterId]: { status: 'loading' } }));
    try {
      const pressings = await this.missingAlbumsService.loadPressings(masterId);
      this.albumPressings.update((current) => ({
        ...current,
        [masterId]: { status: 'ready', value: pressings },
      }));
    } catch (error) {
      console.error('Failed to load vinyl pressings:', error);
      this.albumPressings.update((current) => ({ ...current, [masterId]: { status: 'error' } }));
    }
  }

  private setArtistAlbums(key: string, state: LoadState<MissingAlbum[]>): void {
    this.artistAlbums.update((current) => ({ ...current, [key]: state }));
  }

  toggleSearch(): void {
    this.searchOpen.update((open) => !open);
  }

  closeSearch(): void {
    this.searchOpen.set(false);
  }

  toggleHistory(): void {
    this.historyOpen.update((open) => !open);
    if (this.historyOpen()) this.historySheet?.refreshHistory();
  }

  closeHistory(): void {
    this.historyOpen.set(false);
  }

  toggleStats(): void {
    this.statsOpen.update((open) => !open);
  }

  closeStats(): void {
    this.statsOpen.set(false);
  }

  toggleAchievements(): void {
    this.achievementsOpen.update((open) => !open);
  }

  closeAchievements(): void {
    this.achievementsOpen.set(false);
  }

  openChangelog(): void {
    this.changelogOpen.set(true);
  }

  closeChangelog(): void {
    this.changelogOpen.set(false);
  }

  onDataCleared(): void {
    this.router.navigate(['/sync']);
  }

  onReleaseSelected(): void {
    this.router.navigate(['/player']);
  }

  labelAndCatalog(release: Release): string {
    if (this.isMetadataFetching(release)) return 'Fetching...';
    return (
      [release.basicInfo.label, release.basicInfo.catalogNumber].filter(Boolean).join(' · ') ||
      'Unknown'
    );
  }

  formatLabel(release: Release): string {
    if (this.isMetadataFetching(release)) return 'Fetching...';
    return release.basicInfo.format || 'Unknown';
  }

  runtimeLabel(release: Release): string {
    if (this.isMetadataFetching(release)) return 'Fetching...';
    const seconds = release.basicInfo.totalRuntimeSeconds;
    if (seconds == null) return 'Unknown';
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
  }

  trackCountLabel(release: Release): string | number {
    if (this.isMetadataFetching(release)) return 'Fetching...';
    return release.basicInfo.trackCount ?? 'Unknown';
  }

  private isMetadataFetching(release: Release): boolean {
    return release.basicInfo.detailsFetched !== true;
  }

  private markUnresolvedReleasesAsFetching(releases: Release[]): void {
    const states: Record<number, ResolutionState> = {};
    for (const release of releases) {
      if (release.basicInfo.originalYear != null) continue;
      states[release.id] = release.basicInfo.originalYearUnknown ? 'unknown' : 'fetching';
    }
    this.resolutionStates.set(states);
  }

  private async resolveIfNeeded(release: Release): Promise<void> {
    if (release.basicInfo.originalYear != null || release.basicInfo.originalYearUnknown) return;

    const result = await this.masterReleaseService.resolveOriginalYear(release);
    const updated = await this.db.getRelease(release.id);
    if (updated) {
      this.releases.update((current) =>
        sortCollection(current.map((item) => (item.id === updated.id ? updated : item))),
      );
    }
    this.resolutionStates.update((states) => {
      const next = { ...states };
      delete next[release.id];
      if (result === 'unknown') next[release.id] = 'unknown';
      return next;
    });
  }

  private async refreshReleases(): Promise<void> {
    const releases = await this.db.getAllReleases();
    this.releases.set(sortCollection(releases));
  }
}
