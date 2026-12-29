// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Tuner } = require('./src/tuner');
const { InputError, ATC_CHANNELS, ATC_MIN_MHZ, ATC_MAX_MHZ, MODES, secondChannelHz, validateFrequency } = require('./src/radio-config');

const PORT = Number(process.env.PORT) || 8090;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new InputError('Request body too large');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    throw new InputError('Invalid JSON body');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('Expected a JSON object');
  return body;
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Content-Length': stat.size,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  });
}

function createServer(tuner = new Tuner()) {
  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url, 'http://localhost');
      const { pathname } = parsedUrl;
      const { origin, host } = req.headers;
      if (req.method === 'POST' && origin != null && origin !== `http://${host}`) {
        return sendJson(res, 403, { error: 'Cross-origin radio controls are not allowed' });
      }

      if (req.method === 'GET' && pathname === '/stream') {
        const mode = parsedUrl.searchParams.get('mode');
        if (!Object.hasOwn(MODES, mode)) {
          return sendJson(res, 400, { error: 'Stream mode must be fm or atc' });
        }
        const { minMHz, maxMHz } = MODES[mode];
        const first = parsedUrl.searchParams.get('f');
        const second = parsedUrl.searchParams.get('f2');
        if (second != null && (mode !== 'atc' || first == null)) {
          return sendJson(res, 400, { error: 'Two frequencies require ATC mode and a first frequency.' });
        }
        res.streamMode = mode;
        res.streamFrequencyHz = first == null ? null : Math.round(validateFrequency(first, minMHz, maxMHz) * 1e6);
        res.streamSecondFrequencyHz = secondChannelHz(res.streamFrequencyHz, second);
        const format = parsedUrl.searchParams.get('format');
        res.fragmented = format === 'mp4';
        res.pcm = format === 'pcm';
        if (res.pcm) res.setHeader('X-Audio-Sample-Rate', MODES[mode].pcmRate);
        res.writeHead(200, {
          'Content-Type': res.pcm ? 'application/octet-stream' : res.fragmented ? 'audio/mp4' : 'audio/mpeg',
          'Cache-Control': 'no-cache, no-store, no-transform, must-revalidate',
          'X-Accel-Buffering': 'no',
          'Pragma': 'no-cache',
          'Connection': 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.flushHeaders?.();
        tuner.clients.add(res);
        const cleanup = () => tuner.clients.delete(res);
        req.on('close', cleanup);
        res.on('close', cleanup);
        return;
      }

      if (pathname === '/api/status' && req.method === 'GET') {
        return sendJson(res, 200, tuner.status());
      }
      const mode = pathname === '/api/fm/tune' ? 'fm' : pathname === '/api/atc/tune' ? 'atc' : null;
      if (mode && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { minMHz, maxMHz } = MODES[mode];
        const freqMHz = validateFrequency(body.frequencyMHz, minMHz, maxMHz);
        await tuner.tune(mode, freqMHz, body.secondFrequencyMHz);
        return sendJson(res, 200, tuner.status());
      }
      if (pathname === '/api/stop' && req.method === 'POST') {
        await tuner.stop();
        return sendJson(res, 200, tuner.status());
      }
      if (pathname === '/api/fm/scan' && req.method === 'POST') {
        tuner.scan();
        return sendJson(res, 202, tuner.status());
      }
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Not found' });
      }

      if (req.method === 'GET' && pathname === '/') {
        res.writeHead(302, { Location: '/atc' });
        res.end();
        return;
      }
      if (req.method === 'GET' && pathname === '/atc') {
        return serveStatic(req, res, '/atc.html');
      }
      if (req.method === 'GET' && pathname === '/fm') {
        return serveStatic(req, res, '/fm.html');
      }
      return serveStatic(req, res, pathname);
    } catch (err) {
      if (err instanceof InputError || err.code === 'ERR_INVALID_URL') {
        return sendJson(res, 400, { error: err instanceof InputError ? err.message : 'Invalid URL' });
      }
      console.error('Radio request failed:', err);
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: 'Internal radio server error' });
    }
  });
  return server;
}

if (require.main === module) {
  const tuner = new Tuner();
  const server = createServer(tuner);

  server.listen(PORT, HOST, () => {
    console.log(`RTL-SDR Radio listening on http://localhost:${PORT} (ATC: /atc, FM: /fm)`);
  });

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    await tuner.shutdown();
    server.closeAllConnections?.();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  Tuner,
  createServer,
  validateFrequency,
  ATC_CHANNELS,
  ATC_MIN_MHZ,
  ATC_MAX_MHZ,
};
