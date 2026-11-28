/**
 * Read/write JSON on the missing-albums-data branch (same store the daily job publishes).
 */
export const DATA_BRANCH = 'missing-albums-data';
const DEFAULT_REPOSITORY = 'cadmanc/vinyl-archive';
const ATTEMPTS = 4;

function contentsUrl(file: string): string {
  const repository = process.env['GITHUB_DATA_REPOSITORY']?.trim() || DEFAULT_REPOSITORY;
  const path = file.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${repository}/contents/${path}`;
}

function headers(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'VinylArchive/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function readFile<T>(
  file: string,
  token: string,
): Promise<{ value: T | null; sha?: string }> {
  const response = await fetch(`${contentsUrl(file)}?ref=${DATA_BRANCH}`, {
    headers: headers(token),
  });
  if (response.status === 404) return { value: null };
  if (!response.ok) throw new Error(`GitHub read of ${file} failed with ${response.status}`);
  const body = (await response.json()) as { content: string; sha: string };
  return {
    value: JSON.parse(Buffer.from(body.content, 'base64').toString('utf8')) as T,
    sha: body.sha,
  };
}

export async function readDataFile<T>(file: string, token: string): Promise<T | null> {
  return (await readFile<T>(file, token)).value;
}

export async function updateDataFile<T>(
  file: string,
  token: string,
  update: (current: T | null) => T,
  message: string,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const { value, sha } = await readFile<T>(file, token);
    const next = update(value);
    if (value !== null && JSON.stringify(next) === JSON.stringify(value)) return next;
    const response = await fetch(contentsUrl(file), {
      method: 'PUT',
      headers: { ...headers(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        branch: DATA_BRANCH,
        content: Buffer.from(`${JSON.stringify(next)}\n`).toString('base64'),
        ...(sha ? { sha } : {}),
      }),
    });
    if (response.ok) return next;
    const conflict = response.status === 409 || response.status === 422;
    if (!conflict || attempt >= ATTEMPTS) {
      throw new Error(`GitHub write of ${file} failed with ${response.status}`);
    }
  }
}
