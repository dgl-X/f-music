const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function waveSessionId(input) {
  return typeof input === 'string' && UUID.test(input) ? input : null;
}

/** Connect owns transport; the Wave cursor can only be advanced by its current renderer. */
export async function guardWaveRenderer(tx, userId, body, connectEnabled) {
  if (!connectEnabled) return;
  const preference = await tx.prepare('SELECT enabled FROM connect_preferences WHERE user_id=?').get(userId);
  if (!preference?.enabled) return;
  const state = await tx.prepare('SELECT active_device_id,playback_epoch FROM connect_state WHERE user_id=? FOR UPDATE').get(userId);
  const fail = message => { throw Object.assign(new Error(message), { code: 'wave_renderer_conflict', status: 423 }); };
  if (state?.active_device_id && (state.active_device_id !== body.device_id || Number(state.playback_epoch) !== body.playback_epoch)) {
    fail('Волной управляет другое устройство. Обновите состояние Connect');
  }
  const pending = await tx.prepare(`SELECT id FROM connect_commands WHERE user_id=? AND status='pending' AND expires_at>CURRENT_TIMESTAMP
    AND (action='transfer' OR action='activate' OR (action='deactivate' AND payload_json->>'activate_device_id' IS NOT NULL)) LIMIT 1`).get(userId);
  if (pending) fail('Дождитесь завершения передачи волны');
}
