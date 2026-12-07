export function createWaveHttpController({ wave, readJson, sendJson }) {
  async function handle(req, res, url, user, apiPrefix = '/api/v1') {
    const match = /^\/api\/wave\/sessions\/([^/]+)(\/move)?$/.exec(url.pathname);
    const creating = url.pathname === '/api/wave/sessions' && req.method === 'POST';
    if (!creating && !match) return false;
    if (!creating && !((req.method === 'GET' && !match[2]) || (req.method === 'POST' && match[2]))) return false;
    try {
      const session = creating
        ? await wave.create(user.id, await readJson(req, 4096), apiPrefix)
        : req.method === 'GET'
          ? await wave.get(user.id, match[1], apiPrefix)
          : await wave.move(user.id, match[1], await readJson(req, 4096), apiPrefix);
      sendJson(res, creating ? 201 : 200, { session });
    } catch (error) {
      if (!error.code?.startsWith('wave_')) throw error;
      sendJson(res, error.status, { error: error.message, error_code: error.code, ...(error.session ? { session: error.session } : {}) });
    }
    return true;
  }
  return { handle };
}
