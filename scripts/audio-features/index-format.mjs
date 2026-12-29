import crypto from 'node:crypto';
export const ANALYSIS_VERSION = 'musicnn-three-windows-v1';
export const MODEL_SHA256 = 'cdea0722bcee7f731286843f2233e3aa69887bb5c3e2dce011eff55f38d04f3e';
export const MAX_INDEX_BYTES = 64 * 1024 * 1024;
export const trackFingerprint = row => crypto.createHash('sha256')
  .update(JSON.stringify([row.sha256 || '', row.source_key, Number(row.duration_seconds) || null])).digest('hex');
export function validVector(vector) {
  if (!Array.isArray(vector) || vector.length !== 200 || !vector.every(Number.isFinite)) return false;
  const norm = vector.reduce((sum, value) => sum + value * value, 0);
  return norm >= 0.998 && norm <= 1.002;
}
export function mergeIndex(index, payload, tracks) {
  if (payload.model_sha256 !== MODEL_SHA256 || payload.analysis_version !== ANALYSIS_VERSION) throw new Error('incompatible_model');
  if (index.model_sha256 && index.model_sha256 !== MODEL_SHA256 || index.analysis_version && index.analysis_version !== ANALYSIS_VERSION) throw new Error('incompatible_index');
  if (!Array.isArray(payload.updates) || payload.updates.length > 8) throw new Error('invalid_updates');
  const available = new Map(tracks.map(track => [track.id, track]));
  const vectors = { ...index.vectors }, hashes = { ...index.source_hashes }, applied = [];
  if (payload.seed_legacy === true && !index.model_sha256) {
    // One-time adoption of an existing immutable-ID index, explicitly authorized by operator.
    for (const id of Object.keys(vectors)) if (available.has(id)) hashes[id] = trackFingerprint(available.get(id));
  }
  for (const item of payload.updates) {
    if (!available.has(item.id) || trackFingerprint(available.get(item.id)) !== item.fingerprint) continue;
    if (!validVector(item.vector)) throw new Error('invalid_vector');
    vectors[item.id] = item.vector; hashes[item.id] = item.fingerprint; applied.push(item.id);
  }
  for (const id of Object.keys(vectors)) if (!available.has(id)) { delete vectors[id]; delete hashes[id]; }
  return { index: { ...index, schema_version: 2, model_sha256: MODEL_SHA256, analysis_version: ANALYSIS_VERSION,
    revision: crypto.randomUUID(), vectors, source_hashes: hashes }, applied };
}
