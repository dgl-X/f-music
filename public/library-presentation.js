const titles = Object.freeze({
  overview: 'Главная',
  liked: 'Мне нравится',
  wave: 'Моя волна',
  discovery: 'Открытия',
  recommendations: 'Для вас',
  search: 'Поиск',
  tracks: 'Все треки',
  history: 'Недавно слушали',
  artists: 'Исполнители',
  albums: 'Альбомы',
  playlists: 'Плейлисты',
  upload: 'Загрузка музыки',
  settings: 'Настройки',
  recognition: 'Требуют внимания',
});

export function viewTitle(view, playlistTitle = '') {
  if (view === 'playlist') return playlistTitle || 'Плейлист';
  return titles[view] || 'Музыка';
}

export function coverTone(track) {
  const key = String(track?.album || track?.artist || track?.title || 'music');
  let hash = 0;
  for (const character of key) hash = (Math.imul(hash, 31) + character.codePointAt(0)) | 0;
  return ((hash >>> 0) % 5) + 1;
}

export function trackBadges(track) {
  const badges = [];
  if (track?.remote) badges.push(track.source_label || 'Другая нода');
  if (track?.availability === 'offline') badges.push('Временно недоступна');
  if (track?.availability === 'revoked') badges.push('Доступ отозван');
  return badges;
}

export function pagerText(data) {
  const total = Number(data.total || 0);
  const start = total ? Number(data.offset || 0) + 1 : 0;
  const end = Number(data.offset || 0) + (data.items?.length || 0);
  return `${start}–${end} из ${total.toLocaleString('ru-RU')}`;
}
