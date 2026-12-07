// Presentation only: keep stored titles and search text intact.
export function splitTrackTitle(value) {
  const title=String(value||'');
  const match=/^(.*?)\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|\s[-–—]\s(.+))\s*$/.exec(title);
  const version=match?.[2]||match?.[3]||match?.[4]||'';
  if(!match?.[1]?.trim()||!/(?:\b(?:remix|mix|edit|version|live|acoustic|instrumental|remaster(?:ed)?|ost|soundtrack)\b|ремикс|версия|из\s+(?:фильма|сериала|мультфильма|к\/ф))/iu.test(version)) return {title,version:''};
  return {title:match[1].trim(),version:version.trim()};
}
export function formatTrackTitle(value,escape) {
  const parts=splitTrackTitle(value);
  return escape(parts.title)+(parts.version?` <span class="track-version">${escape(parts.version)}</span>`:'');
}
