jest.mock('./_populate-planned-artist', () => ({
  populatePlannedArtist: jest.fn(async () => ({
    complete: true,
    name: 'Radiohead',
    summary: { cachedAt: '2026-01-01', complete: true, albums: [] },
  })),
}));

import handler from './planned-artists';
import { populatePlannedArtist } from './_populate-planned-artist';

const createResponse = () => {
  const response = { statusCode: 0, body: undefined as unknown } as {
    statusCode: number;
    body: unknown;
    status: jest.Mock;
    setHeader: jest.Mock;
    json: jest.Mock;
  };
  response.status = jest.fn((code: number) => {
    response.statusCode = code;
    return response;
  });
  response.setHeader = jest.fn(() => response);
  response.json = jest.fn((body: unknown) => {
    response.body = body;
    return response;
  });
  return response;
};

const owner = { 'x-owner-key': 'owner-secret' };
const savedFile = (artists: Array<{ id: number; name: string }>) => ({
  ok: true,
  status: 200,
  json: async () => ({
    sha: 'abc',
    content: Buffer.from(JSON.stringify({ artists })).toString('base64'),
  }),
});

describe('planned artists API', () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env.WANTLIST_OWNER_KEY = 'owner-secret';
    process.env.DISCOGS_TOKEN = 'token';
    process.env.GITHUB_DATA_TOKEN = 'github-token';
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    delete process.env.WANTLIST_OWNER_KEY;
    delete process.env.DISCOGS_TOKEN;
    delete process.env.GITHUB_DATA_TOKEN;
  });

  it('searches Discogs artists for the owner', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: [{ id: 45, title: 'Radiohead', thumb: '' }] }),
    });
    const response = createResponse();

    await handler({ method: 'GET', query: { q: 'radio' }, headers: owner }, response);

    expect(fetchMock.mock.calls[0][0].toString()).toContain('/database/search');
    expect(response.body).toEqual({ results: [{ id: 45, name: 'Radiohead', thumb: undefined }] });
  });

  it('adds an artist and checks only that artist on Discogs', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 45, name: 'Radiohead' }) })
      .mockResolvedValueOnce(savedFile([]))
      .mockResolvedValueOnce({ ok: true });
    const response = createResponse();

    await handler({ method: 'PUT', query: { artistId: '45' }, headers: owner }, response);

    expect(response.body).toEqual({
      artists: [{ id: 45, name: 'Radiohead' }],
      check: {
        complete: true,
        name: 'Radiohead',
        summary: { cachedAt: '2026-01-01', complete: true, albums: [] },
      },
    });
    expect(populatePlannedArtist).toHaveBeenCalledWith(
      { id: 45, name: 'Radiohead' },
      'token',
      'github-token',
    );
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          typeof url === 'string' && url.includes('actions/workflows/missing-albums-refresh.yml'),
      ),
    ).toBe(false);
  });

  it('starts the daily job when the one-minute Discogs check is incomplete', async () => {
    (populatePlannedArtist as jest.Mock).mockResolvedValueOnce({
      complete: false,
      name: 'George Clinton',
      summary: {
        cachedAt: '2026-01-01',
        complete: false,
        albums: null,
        checked: 0,
        total: 79,
      },
    });
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 29262, name: 'George Clinton' }),
      })
      .mockResolvedValueOnce(savedFile([]))
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, status: 204 });
    const response = createResponse();

    await handler({ method: 'PUT', query: { artistId: '29262' }, headers: owner }, response);

    expect(response.statusCode).toBe(200);
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          typeof url === 'string' && url.includes('actions/workflows/missing-albums-refresh.yml'),
      ),
    ).toBe(true);
  });

  it('removes a planned artist', async () => {
    fetchMock
      .mockResolvedValueOnce(savedFile([{ id: 45, name: 'Radiohead' }]))
      .mockResolvedValueOnce({ ok: true });
    const response = createResponse();

    await handler({ method: 'DELETE', query: { artistId: '45' }, headers: owner }, response);

    expect(response.body).toEqual({ artists: [] });
  });

  it('refuses visitors', async () => {
    const response = createResponse();
    await handler({ method: 'GET', query: { q: 'radio' }, headers: {} }, response);
    expect(response.statusCode).toBe(401);
  });
});
