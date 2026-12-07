const features = ['wave_recommendations', 'hitmos'];

export async function featureEnabled(db, feature) {
  const row = await db.prepare('SELECT value FROM app_settings WHERE key=?').get(feature + '_enabled');
  return row?.value !== 'false';
}

export async function handleMediaFeatureSettings(req, res, url, user, { db, readJson, sendJson }) {
  if (url.pathname !== '/api/admin/media-features' || !['GET', 'PUT'].includes(req.method)) return false;
  if (!user.is_admin) {
    sendJson(res, 403, { error: 'Доступно только администратору' });
    return true;
  }
  if (req.method === 'PUT') {
    const body = await readJson(req);
    if (!body || !features.every(feature => typeof body[feature] === 'boolean')) {
      sendJson(res, 400, { error: 'Требуются оба переключателя' });
      return true;
    }
    await db.transaction(async tx => {
      for (const feature of features) {
        await tx.prepare(`INSERT INTO app_settings(key,value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`)
          .run(feature + '_enabled', String(body[feature]));
      }
    });
  }
  const values = await Promise.all(features.map(async feature => [feature, await featureEnabled(db, feature)]));
  sendJson(res, 200, Object.fromEntries(values));
  return true;
}
