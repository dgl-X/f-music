/** Missing stop confirmation must never turn into automatic playback. */
export async function recoverConnectHandoff(db, userId, deviceId, commandTtlSeconds) {
  const candidate = await db.prepare(`SELECT id FROM connect_commands WHERE user_id=? AND action='deactivate'
    AND status='pending' AND payload_json->>'activate_device_id'=?
    AND (created_at<=CURRENT_TIMESTAMP-INTERVAL '5 seconds' OR expires_at<=CURRENT_TIMESTAMP) LIMIT 1`).get(userId, deviceId);
  if (!candidate) return false;
  return db.transaction(async tx => {
    // Same lock order as transfer/ACK: state, then command.
    const state = await tx.prepare('SELECT * FROM connect_state WHERE user_id=? FOR UPDATE').get(userId);
    if (!state || state.active_device_id !== deviceId || Boolean(state.playing)) return false;
    const replacement = await tx.prepare(`SELECT id FROM connect_commands WHERE user_id=? AND action='transfer'
      AND status='pending' AND expires_at>CURRENT_TIMESTAMP LIMIT 1`).get(userId);
    if (replacement) return false;
    const command = await tx.prepare(`SELECT id FROM connect_commands WHERE user_id=? AND action='deactivate'
      AND status='pending' AND payload_json->>'activate_device_id'=? AND payload_json->>'playback_epoch'=?
      AND (created_at<=CURRENT_TIMESTAMP-INTERVAL '5 seconds' OR expires_at<=CURRENT_TIMESTAMP)
      ORDER BY id LIMIT 1 FOR UPDATE`).get(userId, deviceId, String(state.playback_epoch));
    if (!command) return false;
    await tx.prepare(`UPDATE connect_commands SET status='failed',acknowledged_at=CURRENT_TIMESTAMP,
      result_json=?::jsonb WHERE id=? AND user_id=?`).run(JSON.stringify({reason:'source_stop_unconfirmed'}), command.id, userId);
    await tx.prepare(`INSERT INTO connect_commands(user_id,source_device_id,target_device_id,action,payload_json,expires_at)
      VALUES(?,?,?,'activate',?::jsonb,CURRENT_TIMESTAMP+(? * INTERVAL '1 second'))`).run(
      userId, deviceId, deviceId, JSON.stringify({playback_epoch:Number(state.playback_epoch),playing:false,
        position_seconds:Math.max(0, Number(state.position_seconds) || 0),handoff_recovery:'source_stop_unconfirmed'}), commandTtlSeconds);
    return true;
  });
}
