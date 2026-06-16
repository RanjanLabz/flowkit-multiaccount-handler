const cors = require('cors');
const dotenv = require('dotenv');
const express = require('express');
const swaggerUi = require('swagger-ui-express');
const { PrismaClient } = require('@prisma/client');

dotenv.config();

const app = express();

let prisma;
try {
  prisma = new PrismaClient();
} catch (e) {
  console.error('Failed to initialize PrismaClient:', e);
  process.exit(1);
}

const port = Number(process.env.PORT || 3000);
const apiKey = process.env.API_KEY;

app.use(cors());
app.use(express.json({ limit: '5mb' }));

function requireApiKey(req, res, next) {
  if (!apiKey) {
    next();
    return;
  }

  if (req.get('x-api-key') !== apiKey) {
    res.status(401).json({ error: 'Invalid API key' });
    return;
  }

  next();
}

function getSiteKey(url) {
  const parsedUrl = new URL(url);
  return parsedUrl.hostname.toLowerCase();
}

function normalizeSiteUrl(url) {
  return new URL(url).toString().replace(/\/$/, '');
}

function normalizeTagNames(tags) {
  if (!Array.isArray(tags)) {
    return null;
  }

  return [...new Set(tags
    .filter(tag => typeof tag === 'string' && tag.trim())
    .map(tag => tag.trim().toLowerCase()))];
}

async function replaceManagedSiteTags(managedSiteId, tagNames) {
  if (tagNames === null) {
    return;
  }

  await prisma.managedSiteTag.deleteMany({ where: { managedSiteId } });
  for (const name of tagNames) {
    const tag = await prisma.tag.upsert({
      where: { name },
      update: { name },
      create: { name },
    });
    await prisma.managedSiteTag.create({
      data: { managedSiteId, tagId: tag.id },
    });
  }
}

async function loadManagedSites(where) {
  const managedSites = await prisma.managedSite.findMany({
    where,
    orderBy: [{ siteKey: 'asc' }, { url: 'asc' }],
    include: { managedSiteTags: { include: { tag: true } } },
  });
  const siteKeys = [...new Set(managedSites.map(site => site.siteKey))];
  const exports = siteKeys.length
    ? await prisma.cookieExport.findMany({
        where: { siteKey: { in: siteKeys } },
        orderBy: { exportedAt: 'desc' },
      })
    : [];

  return managedSites.map(site => ({
    ...site,
    tags: site.managedSiteTags.map(siteTag => siteTag.tag),
    exports: exports.filter(cookieExport => cookieExport.siteKey === site.siteKey),
  }));
}

const swaggerSpec = {
  openapi: '3.0.0',
  info: {
    title: 'Cookie Backend API',
    version: '1.0.0',
    description: 'Profiles, sites, managed sites, and cookie export API',
  },
  servers: [
    {
      url: '/',
    },
  ],
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'x-api-key',
      },
    },
    schemas: {
      Profile: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          profileId: { type: 'string' },
          createdAt: { type: 'string' },
          updatedAt: { type: 'string' },
        },
      },
      Site: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          siteKey: { type: 'string' },
          domain: { type: 'string' },
          siteTags: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                tag: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                  },
                },
              },
            },
          },
          createdAt: { type: 'string' },
          updatedAt: { type: 'string' },
        },
      },
      Tag: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          siteCount: { type: 'number' },
          createdAt: { type: 'string' },
          updatedAt: { type: 'string' },
        },
      },
      ManagedSite: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          url: { type: 'string' },
          siteKey: { type: 'string' },
          label: { type: 'string' },
          enabled: { type: 'boolean' },
          tags: {
            type: 'array',
            items: { $ref: '#/components/schemas/Tag' },
          },
          createdAt: { type: 'string' },
          updatedAt: { type: 'string' },
        },
      },
      CookieExport: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          profileId: { type: 'string' },
          siteKey: { type: 'string' },
          url: { type: 'string' },
          format: { type: 'string' },
          cookies: { type: 'array', items: { type: 'object' } },
          cookieCount: { type: 'number' },
          exportedAt: { type: 'string' },
          createdAt: { type: 'string' },
          updatedAt: { type: 'string' },
        },
      },
    },
  },
  security: [{ ApiKeyAuth: [] }],
  paths: {
    '/health': {
      get: {
        summary: 'Health check',
        security: [],
        responses: {
          200: { description: 'Server is healthy' },
        },
      },
    },

    '/api/profiles': {
      get: {
        summary: 'Get all profiles',
        responses: {
          200: { description: 'Profiles loaded' },
        },
      },
      post: {
        summary: 'Create or update profile',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['profileId'],
                properties: {
                  profileId: {
                    type: 'string',
                    example: 'profile-1',
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Profile saved' },
        },
      },
    },

    '/api/profiles/{profileId}': {
      get: {
        summary: 'Get profile by profileId',
        parameters: [
          {
            name: 'profileId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Profile loaded' },
          404: { description: 'Profile not found' },
        },
      },
      delete: {
        summary: 'Delete profile and its cookie exports',
        parameters: [
          {
            name: 'profileId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Profile deleted' },
        },
      },
    },

    '/api/profiles/{profileId}/exports': {
      get: {
        summary: 'Get exports for one profile',
        parameters: [
          {
            name: 'profileId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Profile exports loaded' },
        },
      },
    },

    '/api/sites': {
      get: {
        summary: 'Get all sites',
        responses: {
          200: { description: 'Sites loaded' },
        },
      },
      post: {
        summary: 'Create or update site',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  url: {
                    type: 'string',
                    example: 'https://accounts.google.com',
                  },
                  siteKey: {
                    type: 'string',
                    example: 'accounts.google.com',
                  },
                  domain: {
                    type: 'string',
                    example: 'accounts.google.com',
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Site saved' },
        },
      },
    },

    '/api/sites/{siteKey}': {
      get: {
        summary: 'Get site by siteKey',
        parameters: [
          {
            name: 'siteKey',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Site loaded' },
          404: { description: 'Site not found' },
        },
      },
      delete: {
        summary: 'Delete site and its cookie exports',
        parameters: [
          {
            name: 'siteKey',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Site deleted' },
        },
      },
    },

    '/api/sites/{siteKey}/exports': {
      get: {
        summary: 'Get exports for one site',
        parameters: [
          {
            name: 'siteKey',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Site exports loaded' },
        },
      },
    },

    '/api/sites/tag/{tag}': {
      get: {
        summary: 'Get all sites with a specific tag',
        parameters: [
          {
            name: 'tag',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            example: 'google',
          },
        ],
        responses: {
          200: { description: 'Sites loaded by tag' },
        },
      },
    },

    '/api/tags': {
      get: {
        summary: 'Get all tags',
        responses: {
          200: { description: 'Tags loaded' },
        },
      },
      post: {
        summary: 'Create a tag',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', example: 'google' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Tag created' },
        },
      },
    },

    '/api/tags/{id}': {
      delete: {
        summary: 'Delete a tag',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Tag deleted' },
        },
      },
    },

    '/api/sites/{siteKey}/tags': {
      post: {
        summary: 'Assign a tag to a site',
        parameters: [
          { name: 'siteKey', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  tagId: { type: 'string' },
                  tagName: { type: 'string', example: 'google' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Tag assigned' },
        },
      },
    },

    '/api/sites/{siteKey}/tags/{tagId}': {
      delete: {
        summary: 'Remove a tag from a site',
        parameters: [
          { name: 'siteKey', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'tagId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Tag removed' },
        },
      },
    },

    '/api/managed-sites': {
      get: {
        summary: 'Get all managed sites',
        responses: {
          200: { description: 'Managed sites loaded' },
        },
      },
      post: {
        summary: 'Create or update managed site',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['url'],
                properties: {
                  url: {
                    type: 'string',
                    example: 'https://labs.google/fx/tools/flow',
                  },
                  label: {
                    type: 'string',
                    example: 'Google Flow',
                  },
                  enabled: {
                    type: 'boolean',
                    example: true,
                  },
                  tags: {
                    type: 'array',
                    items: { type: 'string' },
                    example: ['google', 'ai'],
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Managed site saved' },
        },
      },
    },

    '/api/managed-sites/{id}': {
      put: {
        summary: 'Update managed site by id',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['url'],
                properties: {
                  url: {
                    type: 'string',
                    example: 'https://labs.google',
                  },
                  label: {
                    type: 'string',
                    example: 'Google Labs',
                  },
                  enabled: {
                    type: 'boolean',
                    example: true,
                  },
                  tags: {
                    type: 'array',
                    items: { type: 'string' },
                    example: ['google', 'ai'],
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Managed site updated' },
        },
      },
      delete: {
        summary: 'Delete managed site by id',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Managed site deleted' },
        },
      },
    },

    '/api/cookie-exports': {
      get: {
        summary: 'Get all cookie exports',
        responses: {
          200: { description: 'Cookie exports loaded' },
        },
      },
    },

    '/api/cookie-exports/{id}': {
      get: {
        summary: 'Get cookie export by id',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Cookie export loaded' },
          404: { description: 'Cookie export not found' },
        },
      },
      delete: {
        summary: 'Delete cookie export by id',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Cookie export deleted' },
        },
      },
    },

    '/api/cookies/export': {
      post: {
        summary: 'Save or update cookie export',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['profileId', 'url', 'cookies'],
                properties: {
                  profileId: {
                    type: 'string',
                    example: 'profile-1',
                  },
                  url: {
                    type: 'string',
                    example: 'https://accounts.google.com',
                  },
                  format: {
                    type: 'string',
                    example: 'json',
                  },
                  exportedAt: {
                    type: 'string',
                    example: '2026-06-09T10:00:00.000Z',
                  },
                  cookies: {
                    type: 'array',
                    items: {
                      type: 'object',
                    },
                    example: [
                      {
                        name: 'SID',
                        value: 'example',
                        domain: '.google.com',
                        path: '/',
                      },
                    ],
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Cookie export saved' },
        },
      },
    },
  },
};


app.get("/", (req, res) => {
  res.redirect("/docs");
});
app.use(
  "/docs",
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    explorer: true,
    customSiteTitle: "Cookie Backend API Docs",
    customCssUrl:
      "https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui.min.css",
    customJs: [
      "https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui-bundle.min.js",
      "https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui-standalone-preset.min.js",
    ],
  })
);

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

/* ---------------- PROFILES ---------------- */

app.get('/api/profiles', requireApiKey, async (req, res) => {
  try {
    const profiles = await prisma.profile.findMany({
      orderBy: { createdAt: 'desc' },
      include: { exports: true },
    });

    res.json({ ok: true, profiles });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load profiles' });
  }
});

app.get('/api/profiles/:profileId', requireApiKey, async (req, res) => {
  try {
    const profile = await prisma.profile.findUnique({
      where: { profileId: req.params.profileId },
      include: { exports: true },
    });

    if (!profile) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }

    res.json({ ok: true, profile });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load profile' });
  }
});

app.post('/api/profiles', requireApiKey, async (req, res) => {
  try {
    const { profileId } = req.body || {};

    if (!profileId || typeof profileId !== 'string') {
      res.status(400).json({ error: 'profileId is required' });
      return;
    }

    const profile = await prisma.profile.upsert({
      where: { profileId },
      update: { profileId },
      create: { profileId },
    });

    res.status(201).json({ ok: true, profile });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save profile' });
  }
});

app.delete('/api/profiles/:profileId', requireApiKey, async (req, res) => {
  try {
    await prisma.cookieExport.deleteMany({
      where: { profileId: req.params.profileId },
    });

    await prisma.profile.delete({
      where: { profileId: req.params.profileId },
    });

    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to delete profile' });
  }
});

/* ---------------- SITES ---------------- */

app.get('/api/sites', requireApiKey, async (req, res) => {
  try {
    const sites = await prisma.site.findMany({
      orderBy: { siteKey: 'asc' },
      include: { exports: true, siteTags: { include: { tag: true } } },
    });

    res.json({ ok: true, sites });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load sites' });
  }
});

app.get('/api/sites/:siteKey', requireApiKey, async (req, res) => {
  try {
    const site = await prisma.site.findUnique({
      where: { siteKey: req.params.siteKey },
      include: { exports: true },
    });

    if (!site) {
      res.status(404).json({ error: 'Site not found' });
      return;
    }

    res.json({ ok: true, site });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load site' });
  }
});

app.get('/api/sites/tag/:tag', requireApiKey, async (req, res) => {
  try {
    const tagName = req.params.tag.trim().toLowerCase();
    const tag = await prisma.tag.findUnique({
      where: { name: tagName },
      include: { siteTags: { include: { site: { include: { exports: true, siteTags: { include: { tag: true } } } } } } },
    });

    if (!tag) {
      res.json({ ok: true, sites: [] });
      return;
    }

    const sites = tag.siteTags.map(st => st.site);
    res.json({ ok: true, sites });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load sites by tag' });
  }
});

app.get('/api/sites/profile/:profileId/tag/:tag', requireApiKey, async (req, res) => {
  try {
    const { profileId, tag: tagName } = req.params;
    const tag = await prisma.tag.findUnique({
      where: { name: tagName.trim().toLowerCase() },
      include: { siteTags: { select: { siteId: true } } },
    });

    if (!tag) {
      res.json({ ok: true, sites: [] });
      return;
    }

    const tagSiteIds = tag.siteTags.map(st => st.siteId);

    const exports = await prisma.cookieExport.findMany({
      where: { profileId },
      select: { siteKey: true },
      distinct: ['siteKey'],
    });

    const profileSiteKeys = exports.map(e => e.siteKey);

    if (tagSiteIds.length === 0 || profileSiteKeys.length === 0) {
      res.json({ ok: true, sites: [] });
      return;
    }

    const sites = await prisma.site.findMany({
      where: {
        siteKey: { in: profileSiteKeys },
        id: { in: tagSiteIds },
      },
      include: { exports: true, siteTags: { include: { tag: true } } },
    });

    res.json({ ok: true, sites });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load sites by profile and tag' });
  }
});

app.post('/api/sites', requireApiKey, async (req, res) => {
  try {
    const { url, siteKey, domain } = req.body || {};
    const finalSiteKey = siteKey || (url ? getSiteKey(url) : null);

    if (!finalSiteKey) {
      res.status(400).json({ error: 'siteKey or url is required' });
      return;
    }

    const site = await prisma.site.upsert({
      where: { siteKey: finalSiteKey },
      update: { domain: domain || finalSiteKey },
      create: {
        siteKey: finalSiteKey,
        domain: domain || finalSiteKey,
      },
      include: { siteTags: { include: { tag: true } } },
    });

    res.status(201).json({ ok: true, site });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save site' });
  }
});

app.delete('/api/sites/:siteKey', requireApiKey, async (req, res) => {
  try {
    const site = await prisma.site.findUnique({
      where: { siteKey: req.params.siteKey },
    });

    if (site) {
      await prisma.siteTag.deleteMany({ where: { siteId: site.id } });
    }

    await prisma.cookieExport.deleteMany({
      where: { siteKey: req.params.siteKey },
    });

    await prisma.site.delete({
      where: { siteKey: req.params.siteKey },
    });

    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to delete site' });
  }
});

/* ---------------- MANAGED SITES ---------------- */

app.get('/api/managed-sites', requireApiKey, async (req, res) => {
  try {
    const managedSites = await loadManagedSites();

    res.json({ ok: true, managedSites });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load managed sites' });
  }
});

app.post('/api/managed-sites', requireApiKey, async (req, res) => {
  try {
    const { url, label, enabled, tags, maxConcurrentJobs } = req.body || {};

    if (!url || typeof url !== 'string') {
      res.status(400).json({ error: 'url is required' });
      return;
    }

    const normalizedUrl = normalizeSiteUrl(url);
    const siteKey = getSiteKey(normalizedUrl);
    const concurrency = Number(maxConcurrentJobs ?? 1);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) {
      res.status(400).json({ error: 'maxConcurrentJobs must be an integer between 1 and 100' });
      return;
    }

    const managedSite = await prisma.managedSite.upsert({
      where: { url: normalizedUrl },
      update: {
        siteKey,
        label: typeof label === 'string' && label.trim() ? label.trim() : null,
        enabled: typeof enabled === 'boolean' ? enabled : true,
        maxConcurrentJobs: concurrency,
      },
      create: {
        url: normalizedUrl,
        siteKey,
        label: typeof label === 'string' && label.trim() ? label.trim() : null,
        enabled: typeof enabled === 'boolean' ? enabled : true,
        maxConcurrentJobs: concurrency,
      },
    });

    await replaceManagedSiteTags(managedSite.id, normalizeTagNames(tags));
    const [savedManagedSite] = await loadManagedSites({ id: managedSite.id });

    res.status(201).json({ ok: true, managedSite: savedManagedSite });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: error.message });
  }
});

app.put('/api/managed-sites/:id', requireApiKey, async (req, res) => {
  try {
    const { url, label, enabled, tags, maxConcurrentJobs } = req.body || {};

    if (!url || typeof url !== 'string') {
      res.status(400).json({ error: 'url is required' });
      return;
    }

    const normalizedUrl = normalizeSiteUrl(url);
    const siteKey = getSiteKey(normalizedUrl);
    const concurrency = Number(maxConcurrentJobs ?? 1);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) {
      res.status(400).json({ error: 'maxConcurrentJobs must be an integer between 1 and 100' });
      return;
    }

    const managedSite = await prisma.managedSite.update({
      where: { id: req.params.id },
      data: {
        url: normalizedUrl,
        siteKey,
        label: typeof label === 'string' && label.trim() ? label.trim() : null,
        enabled: typeof enabled === 'boolean' ? enabled : true,
        maxConcurrentJobs: concurrency,
      },
    });

    await replaceManagedSiteTags(managedSite.id, normalizeTagNames(tags));
    const [savedManagedSite] = await loadManagedSites({ id: managedSite.id });

    res.json({ ok: true, managedSite: savedManagedSite });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to update managed site' });
  }
});

app.delete('/api/managed-sites/:id', requireApiKey, async (req, res) => {
  try {
    await prisma.managedSiteTag.deleteMany({
      where: { managedSiteId: req.params.id },
    });
    await prisma.managedSite.delete({
      where: { id: req.params.id },
    });

    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to delete managed site' });
  }
});

app.post('/api/managed-sites/:id/tags', requireApiKey, async (req, res) => {
  try {
    const { tagId, tagName } = req.body || {};
    let finalTagId = tagId;

    if (!finalTagId && typeof tagName === 'string' && tagName.trim()) {
      const name = tagName.trim().toLowerCase();
      const tag = await prisma.tag.upsert({
        where: { name },
        update: { name },
        create: { name },
      });
      finalTagId = tag.id;
    }

    if (!finalTagId) {
      res.status(400).json({ error: 'tagId or tagName is required' });
      return;
    }

    const managedSiteTag = await prisma.managedSiteTag.upsert({
      where: {
        managedSiteId_tagId: {
          managedSiteId: req.params.id,
          tagId: finalTagId,
        },
      },
      update: {},
      create: { managedSiteId: req.params.id, tagId: finalTagId },
      include: { tag: true },
    });

    res.status(201).json({ ok: true, managedSiteTag });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to assign tag' });
  }
});

app.delete('/api/managed-sites/:id/tags/:tagId', requireApiKey, async (req, res) => {
  try {
    await prisma.managedSiteTag.deleteMany({
      where: { managedSiteId: req.params.id, tagId: req.params.tagId },
    });
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to remove tag' });
  }
});

app.get('/api/managed-sites/profile/:profileId/tag/:tag', requireApiKey, async (req, res) => {
  try {
    const tag = await prisma.tag.findUnique({
      where: { name: req.params.tag.trim().toLowerCase() },
      include: { managedSiteTags: { select: { managedSiteId: true } } },
    });

    if (!tag) {
      res.json({ ok: true, managedSites: [] });
      return;
    }

    const exportedSiteKeys = await prisma.cookieExport.findMany({
      where: { profileId: req.params.profileId },
      select: { siteKey: true },
      distinct: ['siteKey'],
    });
    const managedSiteIds = tag.managedSiteTags.map(item => item.managedSiteId);
    const siteKeys = exportedSiteKeys.map(item => item.siteKey);
    const managedSites = managedSiteIds.length && siteKeys.length
      ? await loadManagedSites({
          id: { in: managedSiteIds },
          siteKey: { in: siteKeys },
        })
      : [];

    res.json({ ok: true, managedSites });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load managed sites' });
  }
});

/* ---------------- TAGS ---------------- */

app.get('/api/tags', requireApiKey, async (req, res) => {
  try {
    const tags = await prisma.tag.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { managedSiteTags: true } } },
    });

    res.json({ ok: true, tags });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load tags' });
  }
});

app.post('/api/tags', requireApiKey, async (req, res) => {
  try {
    const { name } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'name is required' });
      return;
    }

    const tag = await prisma.tag.upsert({
      where: { name: name.trim().toLowerCase() },
      update: { name: name.trim().toLowerCase() },
      create: { name: name.trim().toLowerCase() },
    });

    res.status(201).json({ ok: true, tag });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save tag' });
  }
});

app.delete('/api/tags/:id', requireApiKey, async (req, res) => {
  try {
    await prisma.siteTag.deleteMany({ where: { tagId: req.params.id } });
    await prisma.managedSiteTag.deleteMany({ where: { tagId: req.params.id } });
    await prisma.tag.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to delete tag' });
  }
});

app.post('/api/sites/:siteKey/tags', requireApiKey, async (req, res) => {
  try {
    const { tagId, tagName } = req.body || {};

    const site = await prisma.site.findUnique({ where: { siteKey: req.params.siteKey } });
    if (!site) {
      res.status(404).json({ error: 'Site not found' });
      return;
    }

    let finalTagId = tagId;

    if (!finalTagId && tagName) {
      const tag = await prisma.tag.upsert({
        where: { name: tagName.trim().toLowerCase() },
        update: { name: tagName.trim().toLowerCase() },
        create: { name: tagName.trim().toLowerCase() },
      });
      finalTagId = tag.id;
    }

    if (!finalTagId) {
      res.status(400).json({ error: 'tagId or tagName is required' });
      return;
    }

    const siteTag = await prisma.siteTag.upsert({
      where: { siteId_tagId: { siteId: site.id, tagId: finalTagId } },
      update: {},
      create: { siteId: site.id, tagId: finalTagId },
      include: { tag: true },
    });

    res.status(201).json({ ok: true, siteTag });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to assign tag' });
  }
});

app.delete('/api/sites/:siteKey/tags/:tagId', requireApiKey, async (req, res) => {
  try {
    const site = await prisma.site.findUnique({ where: { siteKey: req.params.siteKey } });
    if (!site) {
      res.status(404).json({ error: 'Site not found' });
      return;
    }

    await prisma.siteTag.deleteMany({
      where: { siteId: site.id, tagId: req.params.tagId },
    });

    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to remove tag' });
  }
});

/* ---------------- COOKIE EXPORTS ---------------- */

app.get('/api/cookie-exports', requireApiKey, async (req, res) => {
  try {
    const exports = await prisma.cookieExport.findMany({
      orderBy: { exportedAt: 'desc' },
      include: {
        profile: true,
        site: true,
      },
    });

    res.json({ ok: true, exports });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load cookie exports' });
  }
});

app.get('/api/cookie-exports/:id', requireApiKey, async (req, res) => {
  try {
    const cookieExport = await prisma.cookieExport.findUnique({
      where: { id: req.params.id },
      include: {
        profile: true,
        site: true,
      },
    });

    if (!cookieExport) {
      res.status(404).json({ error: 'Cookie export not found' });
      return;
    }

    res.json({ ok: true, export: cookieExport });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load cookie export' });
  }
});

app.get('/api/profiles/:profileId/exports', requireApiKey, async (req, res) => {
  try {
    const exports = await prisma.cookieExport.findMany({
      where: { profileId: req.params.profileId },
      orderBy: { exportedAt: 'desc' },
      include: { site: true },
    });

    res.json({ ok: true, exports });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load profile exports' });
  }
});

app.get('/api/sites/:siteKey/exports', requireApiKey, async (req, res) => {
  try {
    const exports = await prisma.cookieExport.findMany({
      where: { siteKey: req.params.siteKey },
      orderBy: { exportedAt: 'desc' },
      include: { profile: true },
    });

    res.json({ ok: true, exports });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load site exports' });
  }
});

app.post('/api/cookies/export', requireApiKey, async (req, res) => {
  try {
    const { profileId, url, format, exportedAt, cookies } = req.body || {};

    if (!profileId || typeof profileId !== 'string') {
      res.status(400).json({ error: 'profileId is required' });
      return;
    }

    if (!url || typeof url !== 'string') {
      res.status(400).json({ error: 'url is required' });
      return;
    }

    if (!Array.isArray(cookies)) {
      res.status(400).json({ error: 'cookies must be an array' });
      return;
    }

    const siteKey = getSiteKey(url);
    const exportedDate = exportedAt ? new Date(exportedAt) : new Date();

    await prisma.profile.upsert({
      where: { profileId },
      update: { profileId },
      create: { profileId },
    });

    await prisma.site.upsert({
      where: { siteKey },
      update: { domain: siteKey },
      create: {
        siteKey,
        domain: siteKey,
      },
    });

    const cookieExport = await prisma.cookieExport.upsert({
      where: {
        profileId_siteKey: {
          profileId,
          siteKey,
        },
      },
      update: {
        url,
        format: format || 'json',
        exportedAt: exportedDate,
        cookies,
        cookieCount: cookies.length,
      },
      create: {
        profileId,
        siteKey,
        url,
        format: format || 'json',
        exportedAt: exportedDate,
        cookies,
        cookieCount: cookies.length,
      },
    });

    res.status(201).json({
      ok: true,
      export: cookieExport,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save cookie export' });
  }
});

app.delete('/api/cookie-exports/:id', requireApiKey, async (req, res) => {
  try {
    await prisma.cookieExport.delete({
      where: { id: req.params.id },
    });

    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: 'Failed to delete cookie export' });
  }
});

// app.listen(port, () => {
//   console.log(`Backend listening on http://localhost:${port}`);
//   console.log(`Docs available at http://localhost:${port}/docs`);
// });
module.exports = app;

if (require.main === module) {
  app.listen(port, () => {
    console.log(`Backend listening on http://localhost:${port}`);
    console.log(`Docs available at http://localhost:${port}/docs`);
  });
}
