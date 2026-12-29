/** Keep each request bounded while honoring every selected row. */
export async function submitRecognitionBulk(api, ids, action, fields) {
  const selected = [...new Set(ids)];
  const totals = { updated: 0, skipped: 0 };
  for (let offset = 0; offset < selected.length; offset += 500) {
    const result = await api('/api/v1/recognition/bulk', { method: 'POST',
      body: JSON.stringify({ ids: selected.slice(offset, offset + 500), action, ...(fields ? { fields } : {}) }) });
    totals.updated += Number(result.updated) || 0;
    totals.skipped += Number(result.skipped) || 0;
  }
  return totals;
}
