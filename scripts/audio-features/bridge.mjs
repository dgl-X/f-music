// SSH-only operator helper. No HTTP route or credentials in its JSON output.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { trackFingerprint, mergeIndex, validVector, MAX_INDEX_BYTES } from './index-format.mjs';
const [action, appRoot, indexPath, id, expected] = process.argv.slice(2);
if (!['snapshot', 'source', 'publish'].includes(action) || !path.isAbsolute(appRoot || '') || !path.isAbsolute(indexPath || '')) throw new Error('invalid_arguments');
process.loadEnvFile(path.join(appRoot, '.env'));
const require = createRequire(path.join(appRoot, 'package.json'));
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const storageRoot = fs.realpathSync(process.env.MUSIC_STORAGE_DIR || path.join(appRoot, 'storage'));
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
async function catalog() {
  const { rows } = await pool.query(`SELECT t.id,t.sha256,t.duration_seconds,
    COALESCE((SELECT f.storage_key FROM track_files f WHERE f.track_id=t.id AND f.variant='normalized_flac' AND f.status='ready'),t.storage_key) AS source_key
    FROM tracks t ORDER BY t.created_at,t.id LIMIT 100000`);
  if (rows.length >= 100000) throw new Error('catalog_limit');
  return rows;
}
function readIndex() {
  if (fs.statSync(indexPath).size > MAX_INDEX_BYTES) throw new Error('index_too_large');
  const bytes = fs.readFileSync(indexPath), index = JSON.parse(bytes);
  if (!Number.isSafeInteger(index.userId) || index.userId<1 || !index.vectors || Array.isArray(index.vectors) || typeof index.vectors !== 'object' || !Object.values(index.vectors).every(validVector)) throw new Error('invalid_index');
  return { index, hash: digest(bytes) };
}
try {
  if (action === 'snapshot') {
    const { index, hash } = readIndex();
    const tracks = await catalog();
    console.log(JSON.stringify({ digest: hash, model_sha256: index.model_sha256 || null,
      analysis_version: index.analysis_version || null, indexed: Object.keys(index.vectors), source_hashes: index.source_hashes || {},
      tracks: tracks.map(track => ({ id: track.id, fingerprint: trackFingerprint(track), duration_seconds: Number(track.duration_seconds) || null })) }));
  } else if (action === 'source') {
    if (!/^[0-9a-f-]{36}$/i.test(id || '') || !/^[0-9a-f]{64}$/.test(expected || '')) throw new Error('invalid_identity');
    const tracks = await catalog(), track = tracks.find(track => track.id === id);
    if (!track || trackFingerprint(track) !== expected) throw new Error('source_changed');
    const source = fs.realpathSync(path.resolve(storageRoot, track.source_key || ''));
    if (!source.startsWith(storageRoot + path.sep)) throw new Error('source_outside_storage');
    const stat = fs.statSync(source);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 512 * 1024 * 1024) throw new Error('source_size_limit');
    await pipeline(fs.createReadStream(source, { end: 512 * 1024 * 1024 - 1 }), process.stdout);
  } else {
    // Caller holds flock(indexPath + '.sync.lock') for the entire publication.
    let input = '';
    for await (const chunk of process.stdin) { input += chunk; if (Buffer.byteLength(input) > 1024 * 1024) throw new Error('payload_too_large'); }
    const payload = JSON.parse(input), { index, hash } = readIndex();
    if (payload.expected_digest !== hash) throw new Error('index_changed');
    const result = mergeIndex(index, payload, await catalog());
    const data = JSON.stringify(result.index) + '\n';
    if (Buffer.byteLength(data) > MAX_INDEX_BYTES) throw new Error('index_too_large');
    const stat = fs.statSync(indexPath), temporary = indexPath + '.sync-' + crypto.randomUUID();
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, 'wx', stat.mode & 0o777);
      fs.fchownSync(descriptor, stat.uid, stat.gid); fs.writeFileSync(descriptor, data); fs.fsyncSync(descriptor);
      fs.closeSync(descriptor); descriptor = undefined;
      // Atomic rename keeps every reader on a complete index.
      fs.renameSync(temporary, indexPath);
      const directory = fs.openSync(path.dirname(indexPath), 'r');try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } finally { if (descriptor !== undefined) fs.closeSync(descriptor); fs.rmSync(temporary, { force: true }); }
    console.log(JSON.stringify({ applied: result.applied, digest: digest(data), revision: result.index.revision }));
  }
} catch (error) {
  console.error(JSON.stringify({ error: ['source_changed','index_changed'].includes(error.message) ? error.message : 'audio_index_bridge_failed' }));
  process.exitCode = 1;
} finally { await pool.end(); }
