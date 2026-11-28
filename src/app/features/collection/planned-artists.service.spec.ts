import { PlannedArtistsService } from './planned-artists.service';

const KEY_STORAGE = 'wantlist-owner-key';
const SAVED_URL =
  'https://raw.githubusercontent.com/cadmanc/vinyl-archive/owner-data/planned-artists.json';

describe('PlannedArtistsService', () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    localStorage.setItem(KEY_STORAGE, 'owner-secret');
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => localStorage.clear());

  it('loads planned artists from GitHub', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ artists: [{ id: 45, name: 'Radiohead' }] }),
    });
    const service = new PlannedArtistsService();
    await service.load();

    expect(fetchMock).toHaveBeenCalledWith(SAVED_URL, { cache: 'no-cache' });
    expect(service.artists()).toEqual([{ id: 45, name: 'Radiohead' }]);
  });

  it('searches and adds an artist for the owner', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ artists: [] }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [{ id: 45, name: 'Radiohead' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ artists: [{ id: 45, name: 'Radiohead' }] }),
      });
    const service = new PlannedArtistsService();
    await service.load();
    await service.search('radio');
    expect(service.searchResults()).toEqual([{ id: 45, name: 'Radiohead' }]);

    await service.add(45);
    expect(service.isPlanned(45)).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/planned-artists?artistId=45',
      expect.objectContaining({ method: 'PUT' }),
    );
  });
});
