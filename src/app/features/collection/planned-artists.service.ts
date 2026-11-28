import { Injectable, signal } from '@angular/core';
import { forgetOwnerKey, readOwnerKey } from '../../core/owner-key';
import {
  OWNER_DATA_URL,
  fetchSaved,
  recentOwnerChange,
  rememberOwnerChange,
} from '../../core/saved-data';

const SAVED_PLANNED = 'planned-artists';

export interface PlannedArtist {
  id: number;
  name: string;
}

export interface ArtistSearchResult {
  id: number;
  name: string;
  thumb?: string;
}

export interface PlannedArtistCheck {
  complete: boolean;
  name: string;
  summary: {
    complete: boolean;
    albums:
      | {
          masterId: number;
          title: string;
          year?: number;
          kind?: 'album' | 'ep' | 'compilation';
        }[]
      | null;
    checked?: number;
    total?: number;
  };
}

/**
 * Artists the owner wants on the archive before owning a record by them. Saved on GitHub;
 * the daily job checks their discographies like collection artists.
 */
@Injectable({ providedIn: 'root' })
export class PlannedArtistsService {
  readonly artists = signal<PlannedArtist[]>([]);
  readonly pending = signal(false);
  readonly searching = signal(false);
  readonly searchResults = signal<ArtistSearchResult[]>([]);
  private ownerKey = readOwnerKey();
  readonly canEdit = signal(this.ownerKey !== null);
  private loading: Promise<void> | null = null;

  load(): Promise<void> {
    this.loading ??= this.fetchPlanned();
    return this.loading;
  }

  isPlanned(artistId: number): boolean {
    return this.artists().some((artist) => artist.id === artistId);
  }

  async search(query: string): Promise<void> {
    if (!this.canEdit() || query.trim().length < 2) {
      this.searchResults.set([]);
      return;
    }
    this.searching.set(true);
    try {
      const response = await fetch(`/api/planned-artists?q=${encodeURIComponent(query.trim())}`, {
        headers: { 'X-Owner-Key': this.ownerKey ?? '' },
      });
      if (response.status === 401) this.lock();
      if (!response.ok) throw new Error(`Artist search failed with ${response.status}`);
      const body = (await response.json()) as { results: ArtistSearchResult[] };
      this.searchResults.set(body.results ?? []);
    } catch (error) {
      console.error('Failed to search artists:', error);
      this.searchResults.set([]);
    } finally {
      this.searching.set(false);
    }
  }

  clearSearch(): void {
    this.searchResults.set([]);
  }

  async add(
    artistId: number,
  ): Promise<{ artist: PlannedArtist; check?: PlannedArtistCheck } | null> {
    if (!this.canEdit() || this.pending()) return null;
    this.pending.set(true);
    try {
      const response = await fetch(`/api/planned-artists?artistId=${artistId}`, {
        method: 'PUT',
        headers: { 'X-Owner-Key': this.ownerKey ?? '' },
      });
      if (response.status === 401) this.lock();
      if (!response.ok) throw new Error(`Adding a planned artist failed with ${response.status}`);
      const body = (await response.json()) as {
        artists: PlannedArtist[];
        check?: PlannedArtistCheck;
      };
      this.artists.set(body.artists ?? []);
      rememberOwnerChange(SAVED_PLANNED, body.artists ?? []);
      this.searchResults.set([]);
      const artist = body.artists?.find((entry) => entry.id === artistId);
      return artist ? { artist, check: body.check } : null;
    } catch (error) {
      console.error('Failed to add a planned artist:', error);
      return null;
    } finally {
      this.pending.set(false);
    }
  }

  async remove(artistId: number): Promise<void> {
    if (!this.canEdit() || this.pending()) return;
    this.pending.set(true);
    try {
      const response = await fetch(`/api/planned-artists?artistId=${artistId}`, {
        method: 'DELETE',
        headers: { 'X-Owner-Key': this.ownerKey ?? '' },
      });
      if (response.status === 401) this.lock();
      if (!response.ok) throw new Error(`Removing a planned artist failed with ${response.status}`);
      const body = (await response.json()) as { artists: PlannedArtist[] };
      this.artists.set(body.artists ?? []);
      rememberOwnerChange(SAVED_PLANNED, body.artists ?? []);
    } catch (error) {
      console.error('Failed to remove a planned artist:', error);
    } finally {
      this.pending.set(false);
    }
  }

  private lock(): void {
    this.ownerKey = null;
    this.canEdit.set(false);
    forgetOwnerKey();
  }

  private async fetchPlanned(): Promise<void> {
    try {
      const saved = await fetchSaved<{ artists: PlannedArtist[] }>(
        `${OWNER_DATA_URL}/planned-artists.json`,
      );
      const artists = recentOwnerChange<PlannedArtist[]>(SAVED_PLANNED) ?? saved?.artists ?? [];
      this.artists.set(artists);
    } catch (error) {
      console.error('Failed to load planned artists:', error);
      this.loading = null;
    }
  }
}
