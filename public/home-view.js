export const HOME_VIEWS = Object.freeze({
  overview: 'Главная', liked: 'Мне нравится', wave: 'Моя волна', tracks: 'Все треки', recommendations: 'Для вас',
  albums: 'Альбомы', artists: 'Исполнители', playlists: 'Плейлисты', history: 'Недавно слушали',
});
export function homeView(value) { return Object.hasOwn(HOME_VIEWS, value) ? value : 'overview'; }
export function homeViewKey(userId) { return `music-home-view:${userId}`; }
