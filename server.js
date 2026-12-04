'use strict';

// Node 20+, no third-party packages.
// Curated catalogue lookup via TMDB; this addon does not provide streams.

const http = require('node:http');
const fs = require('node:fs');
const { URL } = require('node:url');
const pathModule = require('node:path');

const titles = JSON.parse(
  fs.readFileSync(__dirname + '/titles.json', 'utf8')
);

const PORT = Number(process.env.PORT || 3000);
const KEY = process.env.TMDB_API_KEY || '';
const TOKEN = process.env.TMDB_READ_ACCESS_TOKEN || '';

const ID = 'org.personal.nuvio.kids.collection';

const categories = Object.entries(titles);

const catalogs = categories.flatMap(([slug, section]) =>
  ['movie', 'series']
    .filter(type =>
      section[type === 'movie' ? 'movies' : 'series'].length
    )
    .map(type => ({
      type,
      id: `kids-${type}-${slug}`,
      name: `${section.name} — ${type === 'movie' ? 'Movies' : 'Shows'}`,
      extra: [{ name: 'skip', isRequired: false }],
      isSearchOnly: true
    }))
);

// Original My Kids Collection manifest.
// Keep this manifest and its ID unchanged.
const manifest = {
  id: ID,
  version: '1.2.1',
  name: 'My Kids Collection',
  description:
    'Eight expanded kids catalogues for Nuvio. Discovery and metadata only; no streams.',
  resources: [
    'catalog',
    {
      name: 'meta',
      types: ['movie', 'series'],
      idPrefixes: ['tmdb:']
    }
  ],
  types: ['movie', 'series'],
  catalogs
};

// Separate metadata-only addon for the Kids profile.
// It has no catalogues, so it will not add extra catalogue entries.
const metadataManifest = {
  id: 'org.personal.nuvio.kids.metadata',
  version: '1.0.0',
  name: 'My Kids Metadata',
  description:
    'Metadata-only provider for the My Kids Collection. No catalogues.',
  types: ['movie', 'series'],
  idPrefixes: ['tmdb:'],
  resources: [
    {
      name: 'meta',
      types: ['movie', 'series'],
      idPrefixes: ['tmdb:']
    }
  ],
  catalogs: []
};

const cache = new Map();
const ttl = 24 * 60 * 60 * 1000;

const norm = s =>
  (s || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

async function tmdb(path, params = {}) {
  if (!KEY && !TOKEN) {
    throw new Error(
      'Set TMDB_API_KEY or TMDB_READ_ACCESS_TOKEN on Render'
    );
  }

  const url = new URL('https://api.themoviedb.org/3' + path);

  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }

  if (KEY) {
    url.searchParams.set('api_key', KEY);
  }

  const response = await fetch(url, {
    headers: TOKEN ? { Authorization: 'Bearer ' + TOKEN } : undefined,
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    throw new Error('TMDB HTTP ' + response.status);
  }

  return response.json();
}

async function titleToMeta(name, type) {
  const cacheKey = `${type}|${name}`;
  const cached = cache.get(cacheKey);

  if (cached && cached.expires > Date.now()) {
    return cached.value;
  }

  const result = await tmdb(
    `/search/${type === 'movie' ? 'movie' : 'tv'}`,
    {
      query: name,
      language: 'en-GB',
      include_adult: 'false'
    }
  );

  const exactMatches = (result.results || []).filter(
    item => norm(item.title || item.name) === norm(name)
  );

  const found = exactMatches.sort(
    (a, b) => (b.popularity || 0) - (a.popularity || 0)
  )[0];

  if (!found) {
    cache.set(cacheKey, {
      expires: Date.now() + ttl,
      value: null
    });
    return null;
  }

  const meta = {
    id: `tmdb:${found.id}`,
    type,
    name: found.title || found.name,
    poster: found.poster_path
      ? 'https://image.tmdb.org/t/p/w500' + found.poster_path
      : undefined,
    background: found.backdrop_path
      ? 'https://image.tmdb.org/t/p/w1280' + found.backdrop_path
      : undefined,
    description: found.overview || '',
    releaseInfo: (
      found.release_date ||
      found.first_air_date ||
      ''
    ).slice(0, 4)
  };

  cache.set(cacheKey, {
    expires: Date.now() + ttl,
    value: meta
  });

  return meta;
}

async function catalog(type, slug, skip) {
  const section = titles[slug];

  if (!section) {
    return [];
  }

  const items = section[type === 'movie' ? 'movies' : 'series'];
  const page = items.slice(skip, skip + 20);

  const matched = await Promise.all(
    page.map(name => titleToMeta(name, type).catch(() => null))
  );

  return matched.filter(Boolean);
}

const json = (res, status, data) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=300'
  });
  res.end(JSON.stringify(data));
};

const html = (res, text) => {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8'
  });
  res.end(text);
};

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET') {
      return json(res, 405, { error: 'GET only' });
    }

    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);

    // Health check.
    if (path === '/health') {
      return json(res, 200, {
        status: 'ok',
        tmdbConfigured: !!(KEY || TOKEN),
        folders: categories.length
      });
    }

    // Original collection addon manifest.
    if (path === '/manifest.json') {
      return json(res, 200, manifest);
    }

    // New separate metadata-only addon manifest.
    if (path === '/metadata/manifest.json') {
      return json(res, 200, metadataManifest);
    }

    // Collection configuration.
    if (path === '/collections.json') {
      const origin = (
        process.env.PUBLIC_BASE_URL ||
        `https://${req.headers.host || 'localhost'}`
      ).replace(/\/$/, '');

      const pack = [
        {
          id: 'collection-my-kids-eight',
          title: 'Kids',
          pinToTop: true,
          showAllTab: false,
          viewMode: 'TABBED_GRID',
          focusGlowEnabled: false,
          folders: categories.map(([slug, section]) => ({
            id: 'folder-my-kids-' + slug,
            title: section.name,
            coverImageUrl: `${origin}/artwork/${slug}/cover.webp`,
            heroBackdropUrl: `${origin}/artwork/${slug}/hero.webp`,
            tileShape: 'LANDSCAPE',
            hideTitle: true,
            focusGifEnabled: false,
            catalogSources: ['movie', 'series']
              .filter(type =>
                section[type === 'movie' ? 'movies' : 'series'].length
              )
              .map(type => ({
                addonId: ID,
                catalogId: `kids-${type}-${slug}`,
                type
              }))
          }))
        }
      ];

      return json(res, 200, pack);
    }

    // Collection artwork.
    const artworkPath = path.match(
      /^\/artwork\/([a-z0-9-]+)\/(cover|hero)\.webp$/
    );

    if (artworkPath) {
      const [, slug, kind] = artworkPath;

      if (!Object.hasOwn(titles, slug)) {
        return json(res, 404, { error: 'Unknown folder' });
      }

      const file = pathModule.join(
        __dirname,
        'artwork',
        slug,
        kind + '.webp'
      );

      return fs.readFile(file, (error, data) => {
        if (error) {
          return json(res, 404, { error: 'Artwork missing' });
        }

        res.writeHead(200, {
          'Content-Type': 'image/webp',
          'Cache-Control': 'public, max-age=3600',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(data);
      });
    }

    // Original Kids Collection catalogues.
    const catalogMatch = path.match(
      /^\/catalog\/(movie|series)\/([^/]+)(?:\/([^/]+))?\.json$/
    );

    if (catalogMatch) {
      const [, type, catalogId, extras] = catalogMatch;
      const match = catalogId.match(
        /^kids-(movie|series)-([a-z0-9-]+)$/
      );

      if (
        !match ||
        match[1] !== type ||
        !titles[match[2]]
      ) {
        return json(res, 200, { metas: [] });
      }

      const extraSkip = extras
        ? extras.match(/(?:^|&)skip=(\d+)/)?.[1]
        : undefined;

      const skip = Math.min(
        Math.max(
          0,
          Number(url.searchParams.get('skip') || extraSkip || 0) || 0
        ),
        1000
      );

      return json(res, 200, {
        metas: await catalog(type, match[2], skip)
      });
    }

    // Metadata endpoint.
    // Supports both the original /meta/... path and the new
    // /metadata/meta/... path used by the separate metadata addon.
    const metaMatch = path.match(
      /^\/(?:metadata\/)?meta\/(movie|series)\/tmdb:(\d+)\.json$/
    );

    if (metaMatch) {
      const [, type, id] = metaMatch;

      const data = await tmdb(
        `/${type === 'movie' ? 'movie' : 'tv'}/${id}`,
        { language: 'en-GB' }
      );

      return json(res, 200, {
        meta: {
          id: 'tmdb:' + id,
          type,
          name: data.title || data.name,
          poster: data.poster_path
            ? 'https://image.tmdb.org/t/p/w500' + data.poster_path
            : undefined,
          background: data.backdrop_path
            ? 'https://image.tmdb.org/t/p/w1280' + data.backdrop_path
            : undefined,
          description: data.overview || '',
          releaseInfo: (
            data.release_date ||
            data.first_air_date ||
            ''
          ).slice(0, 4)
        }
      });
    }

    // Simple service landing page.
    if (path === '/') {
      return html(
        res,
        '<h1>My Kids Collection</h1>' +
        '<p>Install the <a href="/manifest.json">collection addon manifest</a> ' +
        'or the <a href="/metadata/manifest.json">Kids metadata-only manifest</a>.</p>' +
        '<p>Import <a href="/collections.json">collections JSON</a> via URL.</p>' +
        '<p>TMDB configured: ' + !!(KEY || TOKEN) + '</p>'
      );
    }

    return json(res, 404, { error: 'Not found' });
  } catch (error) {
    console.error(error);
    return json(res, 503, { error: error.message });
  }
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log('Listening on ' + PORT);
  });
}

module.exports = {
  server,
  manifest,
  metadataManifest,
  titles
};

