/** Revoked trust is retained server-side, but is not a connected node. */
export function connectedFederationPeers(items) {
  return Array.isArray(items) ? items.filter(item => item && item.status !== 'revoked' && !item.revoked_at) : [];
}

/** Target only the invitations panel, never the album/collection pickers. */
export async function loadFederationInvitations(form, { api, escapeHtml }) {
  const root = form.querySelector('[data-federation-invitations]');
  try {
    const data = await api('/api/v1/admin/federation/invitations');
    const names = { active: 'Активно', used: 'Использовано', expired: 'Истекло', revoked: 'Отозвано' };
    root.innerHTML = data.items.length ? data.items.map(item => `<div><span><strong>${names[item.status] || escapeHtml(item.status)}</strong><small>${escapeHtml(item.endpoint)} · до ${new Date(item.expires_at).toLocaleString('ru-RU')}</small></span>${item.status === 'active' ? `<button type="button" class="secondary revoke-invitation" data-id="${escapeHtml(item.id)}">Отозвать</button>` : ''}</div>`).join('') : 'Приглашений пока нет.';
    root.querySelectorAll('.revoke-invitation').forEach(button => button.onclick = async () => {
      button.disabled = true;
      try {
        await api(`/api/v1/admin/federation/invitations/${encodeURIComponent(button.dataset.id)}`, { method: 'DELETE' });
        await loadFederationInvitations(form, { api, escapeHtml });
      } catch (problem) { root.textContent = problem.message; }
    });
  } catch (problem) { root.textContent = problem.message; }
}
