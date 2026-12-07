import crypto from 'node:crypto';

const TRACK_ORDERS = Object.freeze({
  newest: 'created_at DESC',
  oldest: 'created_at ASC',
  title: 'title COLLATE NOCASE ASC',
  artist: 'artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC',
  album: 'album COLLATE NOCASE ASC, disc_number ASC NULLS LAST, track_number ASC NULLS LAST, title COLLATE NOCASE ASC',
  popular: '(SELECT COALESCE(sum(play_count),0) FROM play_history WHERE play_history.track_id=tracks.id) DESC, title COLLATE NOCASE ASC',
  year: 'year DESC, album COLLATE NOCASE ASC',
  random: 'md5(id || @seed)',
});

export function parseTrackListRequest(searchParams) {
  const queue = searchParams.get('queue') === '1';
  const sort = String(searchParams.get('sort') || 'newest');
  return {
    query: String(searchParams.get('q') ?? '').trim().slice(0, 120),
    artist: String(searchParams.get('artist') ?? '').trim().slice(0, 240),
    artistId: Number(searchParams.get('artist_id')),
    album: String(searchParams.get('album') ?? '').trim().slice(0, 240),
    albumId: Number(searchParams.get('album_id')),
    liked: searchParams.get('liked') === '1',
    playlistId: String(searchParams.get('playlist_id') ?? ''),
    sort,
    order: TRACK_ORDERS[sort] || TRACK_ORDERS.newest,
    queue,
    limit: Math.min(queue ? 10000 : 200, Math.max(1, Number(searchParams.get('limit')) || 100)),
    offset: Math.max(0, Number(searchParams.get('offset')) || 0),
    seed: String(searchParams.get('seed') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'family-music',
  };
}

export function parseCollectionListRequest(searchParams) {
  const view = String(searchParams.get('view') || '');
  return {
    view: view === 'artists' || view === 'albums' ? view : '',
    query: String(searchParams.get('q') || '').trim().slice(0, 120),
    limit: Math.min(200, Math.max(1, Number(searchParams.get('limit')) || 50)),
    offset: Math.max(0, Number(searchParams.get('offset')) || 0),
  };
}

export function parseArtistLookupRequest(searchParams) {
  return {
    query: String(searchParams.get('q') || '').trim().slice(0, 120),
    limit: Math.min(500, Math.max(1, Number(searchParams.get('limit')) || 100)),
  };
}

export function parseHistoryListRequest(searchParams) {
  return {
    limit: Math.min(200, Math.max(1, Number(searchParams.get('limit')) || 50)),
    offset: Math.max(0, Number(searchParams.get('offset')) || 0),
  };
}

export function parsePlaylistListRequest(searchParams) {
  return {
    limit: Math.min(200, Math.max(1, Number(searchParams.get('limit')) || 50)),
    offset: Math.max(0, Number(searchParams.get('offset')) || 0),
  };
}

function normalizePlaylistInput(input) {
  return {
    title: String(input?.title ?? '').trim().slice(0, 120),
    description: String(input?.description ?? '').trim().slice(0, 1000),
  };
}

export function createCatalogService({ db, apiPrefix }) {
  async function listTracks({ searchParams, userId, responsePrefix = apiPrefix, trackIds = null }) {
    const request = parseTrackListRequest(searchParams);
    const where = [];
    const params = { current_user: userId, limit: request.limit, offset: request.offset, seed: request.seed };
    if (trackIds) {
      where.push('tracks.id = ANY(@track_ids::text[])');
      params.track_ids = trackIds;
    }
    if (request.query) {
      where.push('(title ILIKE @query OR artist ILIKE @query OR album ILIKE @query OR genre ILIKE @query)');
      params.query = `%${request.query}%`;
    }
    const legacyAlbum = request.album && request.artist && !request.albumId
      ? await db.prepare('SELECT id FROM albums WHERE lower(name)=lower(?) AND lower(artist)=lower(?)').get(request.album, request.artist)
      : null;
    if (legacyAlbum) {
      where.push('album_id = @album_id');
      params.album_id = Number(legacyAlbum.id);
    } else if (Number.isSafeInteger(request.albumId) && request.albumId > 0) {
      where.push('album_id = @album_id');
      params.album_id = request.albumId;
    } else {
      if (Number.isSafeInteger(request.artistId) && request.artistId > 0) {
        where.push(`EXISTS(SELECT 1 FROM track_artists
          WHERE track_artists.track_id=tracks.id AND track_artists.artist_id=@artist_id)`);
        params.artist_id = request.artistId;
      } else if (request.artist) {
        where.push(`EXISTS(SELECT 1 FROM track_artists JOIN artists ON artists.id=track_artists.artist_id
          WHERE track_artists.track_id=tracks.id AND artists.name=@artist COLLATE NOCASE)`);
        params.artist = request.artist;
      }
      if (request.album) {
        where.push('album = @album COLLATE NOCASE');
        params.album = request.album;
      }
    }
    if (request.liked) where.push('EXISTS(SELECT 1 FROM track_likes likes_filter WHERE likes_filter.track_id=tracks.id AND likes_filter.user_id=@current_user)');
    if (request.playlistId) {
      where.push('id IN (SELECT track_id FROM playlist_tracks WHERE playlist_id=@playlist_id)');
      params.playlist_id = request.playlistId;
    }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const artistRoleSql = Number.isSafeInteger(request.artistId) && request.artistId > 0
      ? `(SELECT artist_role.role FROM track_artists artist_role
          WHERE artist_role.track_id=tracks.id AND artist_role.artist_id=@artist_id
          ORDER BY artist_role.position LIMIT 1) AS artist_role,`
      : 'NULL::text AS artist_role,';
    const total = Number((await db.prepare(`SELECT count(*) count FROM tracks ${filter}`).get(params)).count);
    const sql = `SELECT id, title, artist, album, album_id, filename, mime_type, size_bytes, duration_seconds, created_at,
      cover_key, genre, year, track_number, disc_number, ${artistRoleSql}
      (SELECT recommended_gain_db FROM loudness_jobs WHERE loudness_jobs.track_id=tracks.id AND status='ready') AS replay_gain_db,
      EXISTS(SELECT 1 FROM track_files ready192 WHERE ready192.track_id=tracks.id AND ready192.variant='aac_192' AND ready192.status='ready') AS aac_192_ready,
      EXISTS(SELECT 1 FROM track_files ready96 WHERE ready96.track_id=tracks.id AND ready96.variant='aac_96' AND ready96.status='ready') AS aac_96_ready,
      EXISTS(SELECT 1 FROM track_likes likes_state WHERE likes_state.track_id=tracks.id AND likes_state.user_id=@current_user) AS liked,
      EXISTS(SELECT 1 FROM track_dislikes dislikes_state WHERE dislikes_state.track_id=tracks.id AND dislikes_state.user_id=@current_user) AS disliked
      FROM tracks ${filter} ORDER BY ${request.order},id LIMIT @limit OFFSET @offset`;
    const items = (await db.prepare(sql).all(params)).map(track => ({
      ...track,
      cover_url: track.cover_key ? `${responsePrefix}/tracks/${track.id}/cover` : null,
      cover_key: undefined,
    }));
    return { items, total, offset: request.offset, limit: request.limit, has_more: request.offset + items.length < total };
  }

  async function listCollections({ searchParams, responsePrefix = apiPrefix }) {
    const request = parseCollectionListRequest(searchParams);
    const pageSql = request.view ? ' LIMIT @limit OFFSET @offset' : '';
    const params = { limit: request.limit, offset: request.offset, query: `%${request.query}%` };
    const artistWhere = request.query ? 'AND artists.name ILIKE @query' : '';
    const artistTotal = request.view === 'artists'
      ? Number((await db.prepare(`SELECT count(*) count FROM artists WHERE EXISTS(SELECT 1 FROM track_artists WHERE track_artists.artist_id=artists.id) ${artistWhere}`).get(params)).count)
      : 0;
    const artists = request.view === 'albums' ? [] : await db.prepare(`SELECT artists.id,artists.name,artists.bio,artists.image_key,count(*) AS track_count,
      min(tracks.id) FILTER (WHERE tracks.cover_key IS NOT NULL) AS cover_track_id,
      count(*) FILTER (WHERE track_artists.role='featured') AS featured_count
      FROM artists JOIN track_artists ON track_artists.artist_id=artists.id JOIN tracks ON tracks.id=track_artists.track_id WHERE TRUE ${artistWhere}
      GROUP BY artists.id,artists.name,artists.bio,artists.image_key ORDER BY artists.name COLLATE NOCASE${request.view === 'artists' ? pageSql : ''}`).all(params);
    for (const artist of artists) {
      artist.image_url = artist.image_key ? `${responsePrefix}/artists/${artist.id}/image` : null;
      delete artist.image_key;
    }
    if (request.view === 'artists') return {
      items: artists, total: artistTotal, offset: request.offset, limit: request.limit,
      has_more: request.offset + artists.length < artistTotal,
    };

    const albumFilter = request.query ? 'AND (albums.name ILIKE @query OR albums.artist ILIKE @query)' : '';
    const albumTotal = request.view === 'albums'
      ? Number((await db.prepare(`SELECT count(*) count FROM albums WHERE EXISTS(SELECT 1 FROM tracks WHERE tracks.album_id=albums.id) ${albumFilter}`).get(params)).count)
      : 0;
    const albums = await db.prepare(`SELECT albums.id,albums.name,albums.artist,albums.bio,COALESCE(albums.year,max(tracks.year)) AS year,
      count(tracks.id) AS track_count,
      min(tracks.id) FILTER (WHERE tracks.cover_key IS NOT NULL) AS cover_track_id,
      CASE WHEN albums.image_key IS NOT NULL THEN '${responsePrefix}/albums/'||albums.id||'/image' ELSE NULL END AS image_url
      FROM albums JOIN tracks ON tracks.album_id=albums.id WHERE TRUE ${albumFilter}
      GROUP BY albums.id ORDER BY albums.name COLLATE NOCASE${request.view === 'albums' ? pageSql : ''}`).all(params);
    if (request.view === 'albums') return {
      items: albums, total: albumTotal, offset: request.offset, limit: request.limit,
      has_more: request.offset + albums.length < albumTotal,
    };
    return { artists, albums };
  }

  async function lookupArtists({ searchParams }) {
    const request = parseArtistLookupRequest(searchParams);
    const params = { limit: request.limit };
    const where = request.query ? 'WHERE name ILIKE @query' : '';
    if (request.query) params.query = `%${request.query}%`;
    const items = await db.prepare(`SELECT id,name FROM artists ${where} ORDER BY name COLLATE NOCASE LIMIT @limit`).all(params);
    return { items };
  }

  async function canEditAlbum({ userId, isAdmin, albumId }) {
    if (isAdmin) return true;
    const ownership = await db.prepare(`SELECT count(*) total,
      count(*) FILTER(WHERE owner_id=?) mine FROM tracks WHERE album_id=?`).get(userId, albumId);
    return Number(ownership.total) > 0 && Number(ownership.mine) === Number(ownership.total);
  }

  async function getArtist({ artistId, responsePrefix = apiPrefix }) {
    const artist = await db.prepare(`SELECT artists.id,artists.name,artists.bio,artists.image_key,count(DISTINCT track_artists.track_id) track_count,
      count(DISTINCT track_artists.track_id) FILTER(WHERE track_artists.role='featured') featured_count,
      count(DISTINCT NULLIF(tracks.album,'')) album_count,COALESCE(sum(history.plays),0) play_count
      FROM artists JOIN track_artists ON track_artists.artist_id=artists.id JOIN tracks ON tracks.id=track_artists.track_id
      LEFT JOIN (SELECT track_id,sum(play_count) plays FROM play_history GROUP BY track_id) history ON history.track_id=tracks.id
      WHERE artists.id=? GROUP BY artists.id`).get(artistId);
    if (!artist) return null;
    const albums = await db.prepare(`WITH related AS (
      SELECT tracks.album_id,count(*) AS credited_track_count,
        CASE WHEN bool_or(track_artists.role='primary') THEN 'primary' ELSE 'featured' END AS artist_role
      FROM tracks JOIN track_artists ON track_artists.track_id=tracks.id
      WHERE track_artists.artist_id=? AND tracks.album_id IS NOT NULL GROUP BY tracks.album_id
    ) SELECT albums.id,albums.name,albums.image_key,count(*) AS track_count,related.credited_track_count,
      COALESCE(albums.year,max(tracks.year)) AS year,related.artist_role,
      min(tracks.id) FILTER(WHERE tracks.cover_key IS NOT NULL) AS cover_track_id
      FROM related JOIN albums ON albums.id=related.album_id JOIN tracks ON tracks.album_id=albums.id
      GROUP BY albums.id,related.credited_track_count,related.artist_role
      ORDER BY CASE WHEN related.artist_role='primary' THEN 0 ELSE 1 END,
        COALESCE(albums.year,max(tracks.year)) DESC NULLS LAST,albums.name COLLATE NOCASE,albums.id`).all(artist.id);
    return {
      ...artist,
      image_url: artist.image_key ? `${responsePrefix}/artists/${artist.id}/image` : null,
      image_key: undefined,
      albums: albums.map(album => ({
        ...album,
        image_url: album.image_key ? `${responsePrefix}/albums/${album.id}/image` : null,
        image_key: undefined,
      })),
    };
  }

  async function getAlbum({ albumId, userId, isAdmin, responsePrefix = apiPrefix }) {
    const album = await db.prepare(`SELECT albums.id,albums.name,albums.artist,albums.bio,albums.image_key,albums.year,
      (SELECT track_artists.artist_id FROM tracks JOIN track_artists ON track_artists.track_id=tracks.id
        WHERE tracks.album_id=albums.id AND track_artists.role='primary'
        ORDER BY tracks.disc_number NULLS LAST,tracks.track_number NULLS LAST,track_artists.position LIMIT 1) AS artist_id
      FROM albums WHERE albums.id=?`).get(albumId);
    if (!album) return null;
    return {
      ...album,
      image_url: album.image_key ? `${responsePrefix}/albums/${album.id}/image` : null,
      image_key: undefined,
      can_edit: await canEditAlbum({ userId, isAdmin, albumId: album.id }),
    };
  }

  async function recordHistory({ userId, trackId }) {
    const track = await db.prepare('SELECT id FROM tracks WHERE id=?').get(trackId);
    if (!track) return false;
    await db.prepare(`INSERT INTO play_history(user_id,track_id,play_count) VALUES(?,?,1)
      ON CONFLICT(user_id,track_id) DO UPDATE SET play_count=play_history.play_count+1,last_played_at=CURRENT_TIMESTAMP`).run(userId, track.id);
    return true;
  }

  async function listHistory({ searchParams, userId, responsePrefix = apiPrefix }) {
    const request = parseHistoryListRequest(searchParams);
    const params = { user_id: userId, limit: request.limit, offset: request.offset };
    const total = Number((await db.prepare('SELECT count(*) count FROM play_history WHERE user_id=?').get(userId)).count);
    const items = (await db.prepare(`SELECT tracks.id,tracks.title,tracks.artist,tracks.album,tracks.filename,tracks.mime_type,tracks.duration_seconds,tracks.cover_key,tracks.year,tracks.genre,tracks.track_number,tracks.disc_number,
      (SELECT recommended_gain_db FROM loudness_jobs WHERE loudness_jobs.track_id=tracks.id AND status='ready') AS replay_gain_db,
      EXISTS(SELECT 1 FROM track_files ready192 WHERE ready192.track_id=tracks.id AND ready192.variant='aac_192' AND ready192.status='ready') AS aac_192_ready,
      EXISTS(SELECT 1 FROM track_files ready96 WHERE ready96.track_id=tracks.id AND ready96.variant='aac_96' AND ready96.status='ready') AS aac_96_ready,
      play_history.play_count,play_history.last_played_at,
      EXISTS(SELECT 1 FROM track_likes WHERE track_likes.track_id=tracks.id AND track_likes.user_id=@user_id) liked,
      EXISTS(SELECT 1 FROM track_dislikes WHERE track_dislikes.track_id=tracks.id AND track_dislikes.user_id=@user_id) disliked
      FROM play_history JOIN tracks ON tracks.id=play_history.track_id WHERE play_history.user_id=@user_id
      ORDER BY play_history.last_played_at DESC LIMIT @limit OFFSET @offset`).all(params)).map(track => ({
        ...track,
        cover_url: track.cover_key ? `${responsePrefix}/tracks/${track.id}/cover` : null,
        cover_key: undefined,
      }));
    return {
      items, total, offset: request.offset, limit: request.limit,
      has_more: request.offset + items.length < total,
    };
  }

  async function listDuplicates({ userId, isAdmin, responsePrefix = apiPrefix }) {
    const rows = await db.prepare(`WITH normalized AS (
      SELECT tracks.*,lower(regexp_replace(trim(title),'\\s+',' ','g')) title_key,lower(regexp_replace(trim(artist),'\\s+',' ','g')) artist_key
      FROM tracks),duplicate_keys AS (
      SELECT title_key,artist_key FROM normalized GROUP BY title_key,artist_key HAVING count(*)>1)
      SELECT normalized.id,normalized.owner_id,normalized.title,normalized.artist,normalized.album,normalized.filename,normalized.mime_type,
        normalized.size_bytes,normalized.duration_seconds,normalized.created_at,normalized.cover_key,normalized.title_key,normalized.artist_key,users.display_name owner_name
      FROM normalized JOIN duplicate_keys USING(title_key,artist_key) JOIN users ON users.id=normalized.owner_id
      ORDER BY normalized.artist_key,normalized.title_key,normalized.created_at`).all();
    const groups = [];
    let current = null;
    for (const row of rows) {
      const key = `${row.artist_key}\n${row.title_key}`;
      if (!current || current.key !== key) {
        current = { key, title: row.title, artist: row.artist, items: [] };
        groups.push(current);
      }
      current.items.push({
        ...row,
        liked: false,
        can_delete: Boolean(isAdmin || row.owner_id === userId),
        cover_url: row.cover_key ? `${responsePrefix}/tracks/${row.id}/cover` : null,
        cover_key: undefined,
        title_key: undefined,
        artist_key: undefined,
      });
    }
    return { groups, total_groups: groups.length, total_tracks: rows.length };
  }

  async function listPlaylists({ searchParams, userId }) {
    const request = parsePlaylistListRequest(searchParams);
    const total = Number((await db.prepare('SELECT count(*) count FROM playlists WHERE owner_id=?').get(userId)).count);
    const items = await db.prepare(`SELECT playlists.id,playlists.title,playlists.description,playlists.created_at,
      count(playlist_tracks.track_id)+(SELECT count(*) FROM federation_playlist_tracks fpt WHERE fpt.playlist_id=playlists.id) track_count,
      COALESCE(sum(tracks.duration_seconds),0)+(SELECT COALESCE(sum(remote.duration_seconds),0) FROM federation_playlist_tracks fpt
        JOIN federation_remote_tracks remote ON remote.origin_node_id=fpt.origin_node_id AND remote.object_id=fpt.object_id WHERE fpt.playlist_id=playlists.id) duration_seconds,
      (SELECT track_id FROM playlist_tracks pt JOIN tracks t ON t.id=pt.track_id WHERE pt.playlist_id=playlists.id AND t.cover_key IS NOT NULL ORDER BY pt.position LIMIT 1) cover_track_id
      FROM playlists LEFT JOIN playlist_tracks ON playlist_tracks.playlist_id=playlists.id LEFT JOIN tracks ON tracks.id=playlist_tracks.track_id
      WHERE playlists.owner_id=? GROUP BY playlists.id ORDER BY playlists.updated_at DESC LIMIT ? OFFSET ?`).all(userId, request.limit, request.offset);
    return {
      items, total, offset: request.offset, limit: request.limit,
      has_more: request.offset + items.length < total,
    };
  }

  async function createPlaylist({ userId, input }) {
    const playlist = normalizePlaylistInput(input);
    if (!playlist.title) return { status: 'invalid' };
    const id = crypto.randomUUID();
    await db.prepare('INSERT INTO playlists(id,owner_id,title,description) VALUES(?,?,?,?)').run(id, userId, playlist.title, playlist.description);
    return { status: 'ok', id, title: playlist.title };
  }

  async function getOwnedPlaylist({ userId, playlistId }) {
    return await db.prepare('SELECT * FROM playlists WHERE id=? AND owner_id=?').get(playlistId, userId) || null;
  }

  async function updatePlaylist({ userId, playlistId, input }) {
    const playlist = await getOwnedPlaylist({ userId, playlistId });
    if (!playlist) return { status: 'not_found' };
    const normalized = normalizePlaylistInput(input);
    if (!normalized.title) return { status: 'invalid' };
    await db.prepare('UPDATE playlists SET title=?,description=?,updated_at=CURRENT_TIMESTAMP WHERE id=?')
      .run(normalized.title, normalized.description, playlist.id);
    return { status: 'ok' };
  }

  async function deletePlaylist({ userId, playlistId }) {
    const result = await db.prepare('DELETE FROM playlists WHERE id=? AND owner_id=?').run(playlistId, userId);
    return Number(result.changes) > 0;
  }

  async function addPlaylistTrack({ userId, playlistId, trackId }) {
    const playlist = await getOwnedPlaylist({ userId, playlistId });
    if (!playlist) return { status: 'playlist_not_found' };
    const track = await db.prepare('SELECT id FROM tracks WHERE id=?').get(trackId);
    if (!track) return { status: 'track_not_found' };
    const position = (await db.prepare('SELECT COALESCE(max(position),0)+1 position FROM playlist_tracks WHERE playlist_id=?').get(playlist.id)).position;
    await db.prepare('INSERT INTO playlist_tracks(playlist_id,track_id,position) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(playlist.id, track.id, position);
    await db.prepare('UPDATE playlists SET updated_at=CURRENT_TIMESTAMP WHERE id=?').run(playlist.id);
    return { status: 'ok' };
  }

  async function removePlaylistTrack({ userId, playlistId, trackId }) {
    const playlist = await getOwnedPlaylist({ userId, playlistId });
    if (!playlist) return { status: 'playlist_not_found' };
    await db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?').run(playlist.id, trackId);
    await db.prepare('UPDATE playlists SET updated_at=CURRENT_TIMESTAMP WHERE id=?').run(playlist.id);
    return { status: 'ok' };
  }

  return {
    listTracks, listCollections, lookupArtists, getArtist, getAlbum, canEditAlbum,
    recordHistory, listHistory, listDuplicates, listPlaylists, createPlaylist,
    getOwnedPlaylist, updatePlaylist, deletePlaylist, addPlaylistTrack, removePlaylistTrack,
  };
}
