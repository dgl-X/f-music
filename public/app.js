import { ShuffleNavigator, nextPlayableIndex } from './shuffle-navigator.js';
import { setupExpandedPlayer } from './expanded-player.js';
import { AudioMemoryCache, audioRecoveryDecision } from './audio-cache.js';
import { parseWebRoute, webRouteForState } from './web-router.js';
import { ConnectClient, availableConnectDevices, remotePlaybackActive } from './connect-client.js';
import { connectStatusLabel } from './connect-status.js';
import { personalStatisticsHtml, administrativeUsageHtml, measuredStatisticsHtml } from './listening-statistics.js';
import { ListeningTracker } from './listening-tracker.js';
import { ListeningJournal } from './listening-journal.js';
import { settingsPortalMode, settingsPortalView } from './settings-portal.js';
import { waitForPlayback, webConnectPlaybackStatus, connectPositionAdvances } from './connect-playback.js';
import { artistAlbumMeta, groupArtistAlbums, groupArtistTracks } from './artist-tracks.js';
import { browserPlaybackCodecs, MediaPlaybackClient, mediaCacheKey, mediaPlaybackLabel, PlaybackRequestGate } from './media-playback-client.js';
import { MediaStallGuard } from './media-stall-guard.js';

const app = document.querySelector('#app');
let expandedPlayer;
const androidSettingsPortal=settingsPortalMode(location.search);
if(androidSettingsPortal)document.body.classList.add('android-settings-portal');
const api = async (url, options = {}) => {
  const response = await fetch(url, { ...options, headers: { ...(options.body && typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
  if (!response.ok) { const body = await response.json().catch(() => ({})),error=new Error(body.error || `HTTP ${response.status}`);error.status=response.status;error.code=body.error_code||'';throw error; }
  return response.status === 204 ? null : response.json();
};
const escapeHtml = text => String(text ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const duration = value => value ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}` : '—';
const bytes = value => { const units=['Б','КиБ','МиБ','ГиБ','ТиБ'];let size=Number(value)||0,index=0;while(size>=1024&&index<units.length-1){size/=1024;index++;}return `${size.toLocaleString('ru-RU',{maximumFractionDigits:index?1:0})} ${units[index]}`; };
const longDuration = value => { const seconds=Number(value)||0,hours=Math.floor(seconds/3600),days=Math.floor(hours/24);return days?`${days} дн. ${hours%24} ч.`:hours?`${hours} ч. ${Math.floor(seconds%3600/60)} мин.`:`${Math.floor(seconds/60)} мин.`; };
let queue = [];
let displayedTracks = [];
let currentQueueRequest = '';
let currentIndex = -1;
const playbackFailures = new Set();
let playbackErrorTimer = null;
const webStallGuard = new MediaStallGuard();
let webStallTimer = null;
let activeView = 'liked';
let activeArtist = '';
let activeArtistId = 0;
let activeAlbum = '';
let activeAlbumId = 0;
let searchQuery = '';
let searchScope = localStorage.getItem('music-search-scope') || 'all';
let federationNode='';
let federationKind='tracks';
let federationPage=0;
let searchProvider=localStorage.getItem('music-search-provider')||'federation';
let sortMode = 'newest';
let pageIndex = 0;
let pageSize = Math.min(200,Math.max(50,Number(localStorage.getItem('music-page-size'))||50));
let searchTimer;
let activePlaylist = null;
let playerRestored = false;
let lastPositionSave = 0;
let shuffleEnabled = false;
const shuffleNavigator = new ShuffleNavigator();
const audioCache = new AudioMemoryCache();
let preloadTimer = null;
let preloadAbort = null;
let activeBlobUrl = '';
let blobFallbackTrackId = '';
const mediaRequestGate=new PlaybackRequestGate();
const mediaSelections=new Map();
let mediaPlaybackClient=null,webMediaPreparing=false,webMediaPlayIntent=false;
const selectedMedia=track=>mediaSelections.get(track?.id);
const audioCacheKey=track=>selectedMedia(track)?.cache_key||mediaCacheKey(track,'legacy');
function setMediaStatus(text=''){const node=document.querySelector('#media-status');if(node)node.textContent=text;}
function cancelMediaPreparation(){const waiting=webMediaPreparing;mediaRequestGate.cancel();webMediaPreparing=false;webMediaPlayIntent=false;setMediaStatus();if(waiting){const button=document.querySelector('#toggle');if(button){button.textContent='▶';button.title='Воспроизвести';}}}
let repeatMode = 'off';
let stateSaveTimer;
let sessionUser=null;
let listeningTracker=null;
let listeningPageLifecycle=null;
let uploadTasks=[];
let uploadWorkers=0;
let uploadTaskSequence=0;
let audioContext=null,audioGain=null,audioSource=null;
let instanceName='Family Music';
let registrationEnabled=false;
let settingsSection='';
let unknownRoutePath='';
let openingSettingsSection='';
let connectClient=null,connectState=null,handlingConnectCommand=false,connectPreparing=false,connectPreparationGeneration=0,connectRemoteTrack=null,connectRemoteTrackId='',connectStateReceivedAt=0,connectUiTimer=null;

const connectRemoteActive=()=>remotePlaybackActive(connectClient,connectState);
const connectPlaybackState=(index=currentIndex)=>{const player=document.querySelector('#player'),track=queue[index];return{...(shuffleEnabled?shuffleNavigator.snapshot(queue.map(item=>item.id),index):{}),track_id:track?.id||null,position_seconds:index===currentIndex?Number(player?.currentTime||0):0,duration_seconds:index===currentIndex&&Number.isFinite(player?.duration)?player.duration:Number(track?.duration_seconds||0),queue:queue.map(item=>item.id),playing:index===currentIndex?!player?.paused:true,shuffle:shuffleEnabled,repeat_mode:repeatMode,volume:Number(localStorage.getItem('music-volume')??.8),...(index===currentIndex?webConnectPlaybackStatus(player):{playing:true,is_playing:false,buffering:true,playback_status:'buffering'})};};

function updateConnectIndicator(state=connectState){
  const status=document.querySelector('#connect-status');if(status)status.textContent=connectStatusLabel({enabled:connectClient?.enabled,connection:connectClient?.connection,pending:connectClient?.pending,state,remote:connectRemoteActive(),preparing:connectPreparing});
  connectState=state||connectState;const button=document.querySelector('#connect-toggle');if(!button||!connectClient?.enabled)return;
  const remote=connectRemoteActive();button.classList.toggle('active',remote||connectState?.active_device_id===connectClient.deviceId);button.textContent=remote?'▣':'▧';button.title=remote?'Музыка играет на другом устройстве':'Слушать на другом устройстве';
}

function applyLocationRoute() {
  clearTimeout(searchTimer);
  const route=parseWebRoute(location.pathname,location.search);
  activeView=route.view;
  activeArtist='';activeArtistId=route.artistId;activeAlbum='';activeAlbumId=route.albumId;
  activePlaylist=route.playlistId?{id:route.playlistId,title:''}:null;
  searchQuery=route.query;
  if(route.scope)searchScope=route.scope;
  if(route.sort)sortMode=route.sort;
  pageIndex=route.page;
  if(route.pageSize)pageSize=route.pageSize;
  federationNode=route.node;
  federationKind=route.kind;
  settingsSection=route.settingsSection;
  unknownRoutePath=route.unknownPath;
  return route;
}

function currentWebRoute() {
  return webRouteForState({view:activeView,artistId:activeArtistId,albumId:activeAlbumId,playlistId:activePlaylist?.id||'',query:searchQuery,scope:searchScope,sort:sortMode,page:pageIndex,pageSize,node:federationNode,kind:federationKind,settingsSection,unknownPath:unknownRoutePath});
}

function syncBrowserRoute(mode='push') {
  const target=currentWebRoute();
  if(`${location.pathname}${location.search}`===target)return;
  history[mode==='replace'?'replaceState':'pushState']({},'',target);
}

function updateViewControls() {
  document.querySelectorAll('.tab').forEach(tab=>tab.classList.toggle('active',tab.dataset.view===activeView));
  const sort=document.querySelector('#sort'),scope=document.querySelector('#search-scope'),tools=document.querySelector('.catalog-tools'),search=document.querySelector('#search');
  if(sort){sort.hidden=!['tracks','liked'].includes(activeView);sort.value=sortMode;}
  if(scope){scope.hidden=activeView!=='tracks';scope.value=searchScope;}
  if(tools)tools.hidden=['recognition','upload','recommendations','search','collection','playlist','settings','not-found'].includes(activeView);
  if(search&&search.value!==searchQuery)search.value=searchQuery;
}

window.addEventListener('popstate',()=>{
  if(!sessionUser)return;
  applyLocationRoute();
  document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
  openingSettingsSection='';
  updateViewControls();
  loadCurrentView().catch(error=>{const root=document.querySelector('#catalog-content');if(root)root.innerHTML=`<div class="empty">${escapeHtml(error.message)}</div>`;});
});

function applyWebGain(){
  const player=document.querySelector('#player'),track=queue[currentIndex],userVolume=Number(localStorage.getItem('music-volume')??.8);
  const enabled=localStorage.getItem('music-normalization')==='1',db=enabled?Number(track?.replay_gain_db||0):0;
  const gain=userVolume*Math.pow(10,db/20);
  if(audioGain)audioGain.gain.setTargetAtTime(gain,audioContext.currentTime,.015);else if(player)player.volume=Math.min(1,gain);
}

function enableWebAudio(){
  const player=document.querySelector('#player');if(!player)return;
  if(!audioContext){audioContext=new AudioContext();audioSource=audioContext.createMediaElementSource(player);audioGain=audioContext.createGain();audioSource.connect(audioGain).connect(audioContext.destination);player.volume=1;}
  audioContext.resume().catch(()=>{});applyWebGain();
}

async function start() {
  const setup = await api('/api/v1/setup/status');
  instanceName=setup.library_name||'Family Music';document.title=instanceName;
  registrationEnabled=Boolean(setup.registration_enabled);
  if (setup.needs_setup) return renderSetup(setup);
  try { renderLibrary(await api('/api/v1/me')); } catch { renderAuth(false); }
}

function renderSetup(status) {
  const check=(name,value)=>`<span class="setup-check ${value==='ok'?'ok':'wait'}"><i></i>${escapeHtml(name)}<small>${value==='ok'?'готово':'запускается'}</small></span>`;
  app.innerHTML=`<section class="auth setup-auth"><div class="card setup-card"><div class="brand">◉ Family Music</div><div class="setup-steps"><span class="active">1</span><span>2</span><span>3</span></div>
    <form id="setup-form"><section class="setup-page active" data-step="1"><div><h1>Добро пожаловать</h1><p class="subtitle">Проверим сервер и за пару шагов подготовим семейную библиотеку.</p></div><div class="setup-checks">${check('PostgreSQL',status.checks?.database)}${check('Хранилище',status.checks?.storage)}${check('Фоновая обработка',status.checks?.worker)}</div><small class="setup-version">Family Music Server ${escapeHtml(status.server_version||'')}</small></section>
    <section class="setup-page" data-step="2"><div><h2>Ваша библиотека</h2><p class="subtitle">Название будет видно на странице входа и в WEB-интерфейсе.</p></div><label>Название библиотеки<input name="library_name" value="${escapeHtml(status.library_name||'Family Music')}" minlength="2" maxlength="60" required></label><label class="setup-toggle"><input type="checkbox" name="recognition_enabled"><span><strong>Автораспознавание</strong><small>Искать метаданные для файлов без тегов. API-ключ можно добавить позже в настройках.</small></span></label></section>
    <section class="setup-page" data-step="3"><div><h2>Администратор</h2><p class="subtitle">Создайте первый аккаунт. Самостоятельная регистрация по умолчанию выключена и настраивается после входа.</p></div><label>Отображаемое имя<input name="display_name" autocomplete="name" maxlength="80" required></label><label>Логин<input name="username" autocomplete="username" minlength="3" maxlength="32" pattern="[A-Za-z0-9_.-]+" required></label><label>Пароль<input type="password" name="password" autocomplete="new-password" minlength="10" required></label><label>Повторите пароль<input type="password" name="confirmation" autocomplete="new-password" minlength="10" required></label></section>
    <div class="error" id="auth-error"></div><div class="setup-actions"><button type="button" class="secondary setup-back" hidden>Назад</button><button type="button" class="primary setup-next">Продолжить</button><button class="primary setup-finish" hidden>Завершить настройку</button></div></form></div></section>`;
  const form=document.querySelector('#setup-form'),pages=[...form.querySelectorAll('.setup-page')],steps=[...document.querySelectorAll('.setup-steps span')],back=form.querySelector('.setup-back'),next=form.querySelector('.setup-next'),finish=form.querySelector('.setup-finish');let current=0;
  const show=()=>{pages.forEach((page,index)=>page.classList.toggle('active',index===current));steps.forEach((step,index)=>step.classList.toggle('active',index<=current));back.hidden=current===0;next.hidden=current===pages.length-1;finish.hidden=current!==pages.length-1;};
  next.onclick=()=>{const inputs=[...pages[current].querySelectorAll('input')];if(inputs.some(input=>!input.reportValidity()))return;current++;show();};back.onclick=()=>{current--;show();};
  form.onsubmit=async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(form));const error=document.querySelector('#auth-error');error.textContent='';if(values.password!==values.confirmation){error.textContent='Пароли не совпадают';return;}delete values.confirmation;values.recognition_enabled=Boolean(values.recognition_enabled);finish.disabled=true;finish.textContent='Настраиваем…';try{const configured=await api('/api/v1/setup',{method:'POST',body:JSON.stringify(values)});instanceName=configured.library_name||values.library_name;document.title=instanceName;await api('/api/v1/login',{method:'POST',body:JSON.stringify({username:values.username,password:values.password})});renderLibrary(await api('/api/v1/me'));}catch(problem){error.textContent=problem.message;finish.disabled=false;finish.textContent='Завершить настройку';}};
}

function renderAuth(isSetup) {
  expandedPlayer?.destroy(); expandedPlayer = null;
  listeningTracker?.stop({revoke:true});listeningTracker=null;listeningPageLifecycle?.abort();
  connectClient?.stop();connectClient=null;connectState=null;clearInterval(connectUiTimer);connectUiTimer=null;
  cancelAudioPrefetch();
  const oldPlayer=document.querySelector('#player');if(oldPlayer){oldPlayer.pause();oldPlayer.removeAttribute('src');oldPlayer.load();}
  cancelMediaPreparation();mediaSelections.clear();mediaPlaybackClient=null;audioCache.clear();activeBlobUrl='';sessionUser=null;
  app.innerHTML = `<section class="auth"><div class="card"><div class="brand">◉ ${escapeHtml(instanceName)}</div><p class="subtitle">${isSetup ? 'Создайте первого администратора' : 'Ваша личная музыкальная библиотека'}</p>
    <form id="auth-form">
      ${isSetup ? '<label>Отображаемое имя<input name="display_name" autocomplete="name" required></label>' : ''}
      <label>Логин<input name="username" autocomplete="username" minlength="3" required></label>
      <label>Пароль<input type="password" name="password" autocomplete="${isSetup ? 'new-password' : 'current-password'}" minlength="10" required></label>
      <div class="error" id="auth-error"></div><button class="primary">${isSetup ? 'Создать аккаунт' : 'Войти'}</button>
      ${!isSetup&&registrationEnabled?'<button type="button" class="secondary" id="open-registration">Создать аккаунт</button>':''}
    </form></div></section>`;
  document.querySelector('#auth-form').addEventListener('submit', async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try { await api(isSetup ? '/api/v1/setup' : '/api/v1/login', { method:'POST', body:JSON.stringify(values) }); if (isSetup) await api('/api/v1/login',{method:'POST',body:JSON.stringify(values)}); renderLibrary(await api('/api/v1/me')); }
    catch (error) { document.querySelector('#auth-error').textContent = error.message; }
  });
  document.querySelector('#open-registration')?.addEventListener('click',renderRegistration);
}

function renderRegistration() {
  app.innerHTML=`<section class="auth"><div class="card"><div class="brand">◉ ${escapeHtml(instanceName)}</div><p class="subtitle">Создайте личный аккаунт в этой библиотеке</p><form id="registration-form"><label>Отображаемое имя<input name="display_name" autocomplete="name" maxlength="80"></label><label>Логин<input name="username" autocomplete="username" minlength="3" maxlength="32" pattern="[A-Za-z0-9_.-]+" required></label><label>Пароль<input type="password" name="password" autocomplete="new-password" minlength="10" maxlength="256" required></label><label>Повторите пароль<input type="password" name="confirmation" autocomplete="new-password" minlength="10" maxlength="256" required></label><div class="error" id="auth-error"></div><button class="primary">Создать аккаунт</button><button type="button" class="secondary" id="back-to-login">Вернуться ко входу</button></form></div></section>`;
  document.querySelector('#back-to-login').onclick=()=>renderAuth(false);
  document.querySelector('#registration-form').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form)),error=document.querySelector('#auth-error'),submit=form.querySelector('.primary');error.textContent='';if(values.password!==values.confirmation){error.textContent='Пароли не совпадают';return;}delete values.confirmation;submit.disabled=true;try{await api('/api/v1/register',{method:'POST',body:JSON.stringify(values)});await api('/api/v1/login',{method:'POST',body:JSON.stringify({username:values.username,password:values.password})});renderLibrary(await api('/api/v1/me'));}catch(problem){error.textContent=problem.message;submit.disabled=false;}};
}

async function renderLibrary(user) {
  expandedPlayer?.destroy(); expandedPlayer = null;
  sessionUser=user;
  const initialRoute=applyLocationRoute();
  app.innerHTML = `<section class="shell"><header><div class="brand">◉ ${escapeHtml(instanceName)}</div><div class="user"><span>${escapeHtml(user.display_name)}</span><button class="secondary" id="web-settings">Настройки</button><button class="secondary" id="logout">Выйти</button></div></header>
    <div class="library-layout"><nav class="catalog-tabs" aria-label="Разделы музыки"><span class="nav-label">Библиотека</span><button class="tab" data-view="liked">Мне нравится</button><button class="tab" data-view="recommendations">Для вас</button><button class="tab" data-view="search">Поиск</button><button class="tab" data-view="tracks">Все треки</button><button class="tab" data-view="history">Недавно слушали</button><button class="tab" data-view="artists">Исполнители</button><button class="tab" data-view="albums">Альбомы</button><button class="tab" data-view="playlists">Плейлисты</button><button class="tab" data-view="upload">Загрузка</button></nav><section class="library-content">
    <div class="hero"><div><h1>Музыка</h1></div></div>
    <div class="catalog-tools"><div class="search-box">⌕<input id="search" type="search" placeholder="Поиск в медиатеке" autocomplete="off"></div><div class="catalog-options"><select id="search-scope" aria-label="Какие треки показывать"><option value="all">Общая библиотека</option><option value="local">Только этот сервер</option><option value="remote">Только федерация</option></select><select id="sort" aria-label="Сортировка"><option value="newest">Сначала новые</option><option value="oldest">Снача старые</option><option value="title">По названию</option><option value="artist">По исполнителю</option><option value="album">По альбому</option><option value="year">По году</option></select><select id="page-size" aria-label="Треков на странице"><option value="50">50 на странице</option><option value="100">100 на странице</option><option value="200">200 на странице</option></select></div></div>
    <div class="active-filter" id="active-filter"></div><div id="catalog-content"></div></section></div></section>
    <section class="player-bar" id="player-bar" aria-label="Музыкальный плеер">
      <audio id="player" preload="metadata"></audio>
      <div class="now-playing"><button type="button" class="cover" id="now-cover" aria-label="Развернуть плеер">♫</button><button class="now-text" id="now-details" title="Открыть трек"><span class="now-title" id="now-title">Выберите трек</span><span class="now-artist" id="now-artist">Family Music</span><small id="media-status" role="status" aria-live="polite"></small><small id="connect-status" role="status" aria-live="polite"></small></button><button class="player-like" id="player-like" title="Мне нравится" aria-label="Добавить во Мне нравится">♡</button></div>
      <div class="transport"><div class="transport-buttons"><button class="mode-control" id="shuffle" title="Перемешать">⌘</button><button class="control" id="previous" title="Предыдущий">‹</button><button class="control main-control" id="toggle" title="Воспроизвести">▶</button><button class="control" id="next" title="Следующий">›</button><button class="mode-control" id="repeat" title="Повтор выключен">↻</button></div><div class="timeline"><span id="elapsed">0:00</span><input id="seek" type="range" min="0" max="1000" value="0" aria-label="Позиция воспроизведения"><span id="total">0:00</span></div></div>
      <div class="volume"><button class="mode-control" id="normalization" title="Выравнивание громкости">RG</button><span>♩</span><input id="volume" type="range" min="0" max="1" step="0.01" value="0.8" aria-label="Громкость"><button class="mode-control connect-toggle" id="connect-toggle" title="Слушать на другом устройстве" hidden>▧</button><button class="queue-toggle" id="queue-toggle" title="Очередь">☷</button></div>
    </section><aside class="queue-panel" id="queue-panel"><div class="queue-header"><div><strong>Очередь</strong><span id="queue-count"></span></div><button id="queue-close" aria-label="Закрыть">×</button></div><div class="queue-list" id="queue-list"></div></aside>`;
  document.querySelector('#web-settings').onclick=showWebSettings;
  document.querySelector('#logout').onclick = async () => { connectClient?.stop();clearInterval(connectUiTimer);connectUiTimer=null;await api('/api/v1/logout',{method:'POST'});cancelAudioPrefetch();document.querySelector('#player')?.pause();audioCache.clear();activeBlobUrl='';history.replaceState({},'', '/');renderAuth(false); };
  document.querySelectorAll('.tab').forEach(tab=>tab.onclick=()=>switchView(tab.dataset.view));
  document.querySelector('#page-size').value=String(pageSize);
  document.querySelector('#search-scope').value=searchScope;
  document.querySelector('#search-scope').hidden=activeView!=='tracks';
  document.querySelector('#search').oninput=event=>{ searchQuery=event.target.value.trim();pageIndex=0;clearTimeout(searchTimer); searchTimer=setTimeout(()=>{syncBrowserRoute('replace');loadCurrentView();},180); };
  document.querySelector('#sort').onchange=event=>{ sortMode=event.target.value;pageIndex=0;syncBrowserRoute('replace');loadCurrentView(); };
  document.querySelector('#search-scope').onchange=event=>{searchScope=event.target.value;localStorage.setItem('music-search-scope',searchScope);pageIndex=0;syncBrowserRoute('replace');loadCurrentView();};
  document.querySelector('#page-size').onchange=event=>{pageSize=Number(event.target.value)||50;pageIndex=0;localStorage.setItem('music-page-size',String(pageSize));syncBrowserRoute('replace');loadCurrentView();};
  document.querySelector('#queue-toggle').onclick=()=>{document.querySelector('#queue-panel').classList.toggle('open');renderQueue();};
  document.querySelector('#queue-close').onclick=()=>document.querySelector('#queue-panel').classList.remove('open');
  document.querySelector('#player-like').onclick=toggleCurrentLike;
  document.querySelector('#now-details').onclick=()=>{const track=queue[currentIndex];if(track?.external_preview)return alert('Сначала добавьте трек в свою библиотеку.');if(track?.remote)return showRemoteTrack(track.remote_ref);if(track)editTrack(track);};
  setupPlayer();
  await setupConnect();
  setupListeningTracker();
  updateViewControls();
  if(!initialRoute.canonical)syncBrowserRoute('replace');
  await loadCurrentView();
}

function showWebSettings(){
  switchView('settings');
}

function loadSettingsView(){
  const root=document.querySelector('#catalog-content');
  const scopeNames={all:'Общая библиотека',local:'Только этот сервер',remote:'Только федерация'};
  const admin=sessionUser?.is_admin?`<div class="settings-group"><h3>Администрирование</h3><button data-section="statistics"><span>Статистика</span><small>Состояние сервера, очереди и громкость</small></button><button data-section="users"><span>Аккаунты</span><small>Пользователи и сброс паролей</small></button><button data-section="registration"><span>Регистрация</span><small>Разрешить пользователям создавать аккаунты самостоятельно</small></button><button data-section="federation"><span>Федерация</span><small>Identity, адреса и доступность ноды</small></button><button data-section="recognition"><span>Автораспознавание</span><small>AcoustID, включение и Client API key</small></button><button data-section="openvk"><span>OpenVK</span><small>Внешний поиск и импорт музыки в WEB</small></button><button data-section="reports"><span>Отчёты об ошибках</span><small>Диагностика из Android-приложения</small></button><button data-action="recognition-queue"><span>Требуют внимания</span><small>Распознавание и исправление метаданных</small></button></div>`:'';
  root.innerHTML=`<section class="stats-shell settings-dialog routed-settings"><div class="stats-head"><div><div class="dialog-title">Настройки</div><small>${escapeHtml(sessionUser?.display_name||'')}</small></div><button class="stats-close" aria-label="Закрыть">×</button></div><div class="settings-group"><h3>Аккаунт</h3><button data-section="connect"><span>Family Music Connect</span><small>Управление музыкой между вашими устройствами</small></button><button data-section="password"><span>Изменить пароль</span><small>Обновить пароль текущего пользователя</small></button></div><div class="settings-group"><h3>Библиотека</h3><button data-section="library"><span>«Все треки» по умолчанию</span><small>${escapeHtml(scopeNames[searchScope]||scopeNames.all)}</small></button><button data-section="duplicates"><span>Возможные дубликаты</span><small>Совпадения по названию и исполнителю</small></button></div>${admin}</section>`;
  root.querySelector('.settings-group').insertAdjacentHTML('beforeend','<button data-section="listening"><span>Моя статистика</span><small>Воспроизведения, любимые исполнители и альбомы</small></button>');
  if(sessionUser?.is_admin)root.querySelector('[data-section="statistics"]').insertAdjacentHTML('afterend','<button data-section="usage"><span>Использование сервера</span><small>Слушатели, активность и рост библиотеки</small></button>');
  if(androidSettingsPortal){
    root.querySelector('.settings-group').style.display='none';
    root.querySelectorAll('[data-section="duplicates"],[data-section="federation"],[data-action="recognition-queue"]').forEach(button=>button.remove());
  }
  root.querySelector('.stats-close').onclick=()=>{if(androidSettingsPortal)location.href='familymusic-settings:close';else switchView('liked');};
  root.querySelectorAll('[data-section]').forEach(button=>button.onclick=()=>openSettingsSection(button.dataset.section));
  root.querySelector('[data-action="recognition-queue"]')?.addEventListener('click',()=>switchView('recognition'));
  if(settingsSection&&openingSettingsSection!==settingsSection)openSettingsSection(settingsSection,false);
}

function openSettingsSection(section,push=true){
  if(androidSettingsPortal&&['duplicates','federation','recognition-queue'].includes(section)){settingsSection='';openingSettingsSection='';syncBrowserRoute('replace');return;}
  const adminOnly=new Set(['statistics','usage','users','registration','federation','recognition','openvk','reports']);
  if(adminOnly.has(section)&&!sessionUser?.is_admin){settingsSection='';syncBrowserRoute('replace');return;}
  const actions={listening:()=>showListeningStatistics(false),usage:()=>showListeningStatistics(true),connect:showConnectSettings,library:showLibraryDisplaySettings,statistics:showAdminStats,users:manageUsers,registration:showRegistrationSettings,federation:showFederationSettings,recognition:showRecognitionSettings,openvk:showOpenVkSettings,reports:showDiagnosticReports,duplicates:showDuplicates,password:changeOwnPassword};
  const action=actions[section];if(!action)return;
  settingsSection=section;openingSettingsSection=section;if(push)syncBrowserRoute();
  Promise.resolve(action()).catch(error=>alert(error.message));
  setTimeout(()=>{const dialogs=[...document.querySelectorAll('dialog[open]')],dialog=dialogs.at(-1);if(!dialog){openingSettingsSection='';return;}dialog.addEventListener('close',()=>{if(activeView==='settings'&&settingsSection===section){settingsSection='';openingSettingsSection='';syncBrowserRoute('replace');loadSettingsView();}},{once:true});},0);
}

function showLibraryDisplaySettings(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  const option=(value,title,description)=>`<label class="settings-check"><input type="radio" name="scope" value="${value}" ${searchScope===value?'checked':''}><span><strong>${title}</strong><small>${description}</small></span></label>`;
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">Все треки</div><small>Источник библиотеки по умолчанию</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div>${option('all','Общая библиотека','Показывать локальные треки и доступные треки других серверов.')}${option('local','Только этот сервер','Показывать музыку, которая хранится на этой ноде.')}${option('remote','Только федерация','Показывать доступную музыку подключённых серверов.')}<small class="settings-hint">Фильтр можно временно менять и на странице «Все треки».</small><div class="dialog-actions"><button type="button" class="secondary cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();const form=dialog.querySelector('form');const close=value=>dialog.close(value);form.querySelector('.stats-close').onclick=()=>close('');form.querySelector('.cancel').onclick=()=>close('');form.onsubmit=event=>{event.preventDefault();searchScope=String(new FormData(form).get('scope')||'all');localStorage.setItem('music-search-scope',searchScope);close('saved');};
  return new Promise(resolve=>dialog.addEventListener('close',()=>{const changed=dialog.returnValue==='saved';dialog.remove();resolve(changed);},{once:true}));
}

async function showConnectSettings(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">Family Music Connect</div><small>Настройка вашего аккаунта</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div><label class="settings-check"><input type="checkbox" name="enabled" disabled><span><strong>Управлять музыкой между устройствами</strong><small>Одна настройка для ваших WEB- и Android-плееров. Другие аккаунты не затрагиваются.</small></span></label><small class="settings-hint connect-status">Загрузка…</small><small class="settings-hint">При отключении текущая музыка продолжит играть, но управление между устройствами станет недоступно. Повторное включение не запускает музыку автоматически.</small><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary cancel">Отмена</button><button class="primary" disabled>Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();
  const form=dialog.querySelector('form'),error=form.querySelector('.error'),save=form.querySelector('.primary');
  form.querySelector('.stats-close').onclick=()=>dialog.close('');form.querySelector('.cancel').onclick=()=>dialog.close('');
  const closed=new Promise(resolve=>dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue==='saved');},{once:true}));
  try{
    const settings=await api('/api/v1/connect/settings');if(!dialog.isConnected)return closed;
    form.elements.enabled.checked=settings.user_enabled;form.elements.enabled.disabled=false;save.disabled=false;
    form.querySelector('.connect-status').textContent=settings.server_enabled?'Применяется ко всем вашим устройствам.':'Connect сейчас недоступен на сервере. Ваш выбор сохранится для дальнейшего включения.';
  }catch(problem){error.textContent=problem.message;form.querySelector('.connect-status').textContent='Не удалось загрузить настройку.';}
  form.onsubmit=async event=>{
    event.preventDefault();save.disabled=true;error.textContent='';
    try{const settings=await api('/api/v1/connect/settings',{method:'PUT',body:JSON.stringify({enabled:form.elements.enabled.checked})});
      if(!settings.enabled)connectClient?.suspend();
      if(connectClient?.running)await connectClient.refreshAvailability();else await setupConnect();
      dialog.close('saved');
    }catch(problem){error.textContent=problem.message;save.disabled=false;}
  };
  return closed;
}

async function showRegistrationSettings(){
  const settings=await api('/api/v1/admin/registration-settings'),dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">Регистрация</div><small>Самостоятельное создание обычных аккаунтов</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div><label class="settings-check"><input type="checkbox" name="enabled" ${settings.enabled?'checked':''}><span><strong>Разрешить регистрацию</strong><small>На странице входа появится кнопка создания аккаунта. Новые пользователи не получают права администратора.</small></span></label><small class="settings-hint">По умолчанию регистрация выключена. Попытки ограничены по IP, логины уникальны, минимальная длина пароля — 10 символов.</small><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();const form=dialog.querySelector('form'),error=form.querySelector('.error');const close=value=>dialog.close(value);form.querySelector('.stats-close').onclick=()=>close('');form.querySelector('.cancel').onclick=()=>close('');form.onsubmit=async event=>{event.preventDefault();try{const result=await api('/api/v1/admin/registration-settings',{method:'PUT',body:JSON.stringify({enabled:form.elements.enabled.checked})});registrationEnabled=Boolean(result.enabled);close('saved');}catch(problem){error.textContent=problem.message;}};
  return new Promise(resolve=>dialog.addEventListener('close',()=>{const changed=dialog.returnValue==='saved';dialog.remove();resolve(changed);},{once:true}));
}

async function editFederationCollection(collection=null){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">${collection?'Изменить':'Новая'} коллекция</div><small>Локальные треки, доступные выбранным нодам</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div><label>Название<input name="name" maxlength="120" required></label><label>Добавить треки<input name="search" type="search" placeholder="Название, исполнитель или альбом"></label><div class="federation-track-search invitation-list settings-hint">Введите хотя бы два символа.</div><div class="federation-selected-tracks invitation-list settings-hint"></div><div class="error"></div><div class="dialog-actions">${collection?'<button type="button" class="danger delete-collection">Удалить</button>':''}<button type="button" class="secondary cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();let resolveClose;const completion=new Promise(resolve=>{resolveClose=resolve;});dialog.addEventListener('close',()=>{const changed=dialog.returnValue==='saved';dialog.remove();resolveClose(changed);},{once:true});const form=dialog.querySelector('form'),error=form.querySelector('.error'),selected=new Map();form.elements.name.value=collection?.name||'';
  const close=value=>{dialog.close(value);};form.querySelector('.stats-close').onclick=()=>close('');form.querySelector('.cancel').onclick=()=>close('');
  const renderSelected=()=>{const root=form.querySelector('.federation-selected-tracks');root.innerHTML=selected.size?[...selected.values()].map(track=>`<div><span><strong>${escapeHtml(track.title)}</strong><small>${escapeHtml(track.artist||'Неизвестный исполнитель')} · ${escapeHtml(track.album||'Без альбома')}</small></span><button type="button" class="secondary remove-track" data-id="${track.id}">Убрать</button></div>`).join(''):'В коллекции пока нет треков.';root.querySelectorAll('.remove-track').forEach(button=>button.onclick=()=>{selected.delete(button.dataset.id);renderSelected();});};
  if(collection){try{const data=await api(`/api/v1/admin/federation/collections/${collection.id}`);data.tracks.forEach(track=>selected.set(track.id,track));renderSelected();}catch(problem){error.textContent=problem.message;}}
  else renderSelected();
  let timer;form.elements.search.oninput=()=>{clearTimeout(timer);timer=setTimeout(async()=>{const q=form.elements.search.value.trim(),root=form.querySelector('.federation-track-search');if(q.length<2){root.textContent='Введите хотя бы два символа.';return;}try{const data=await api(`/api/v1/library?scope=local&limit=50&q=${encodeURIComponent(q)}&sort=artist`);root.innerHTML=data.items.length?data.items.map(track=>`<div><span><strong>${escapeHtml(track.title)}</strong><small>${escapeHtml(track.artist||'Неизвестный исполнитель')} · ${escapeHtml(track.album||'Без альбома')}</small></span><button type="button" class="secondary add-track" data-id="${track.id}" ${selected.has(track.id)?'disabled':''}>Добавить</button></div>`).join(''):'Ничего не найдено.';root.querySelectorAll('.add-track').forEach((button,index)=>button.onclick=()=>{const track=data.items[index];selected.set(track.id,track);button.disabled=true;renderSelected();});}catch(problem){root.textContent=problem.message;}},250);};
  if(collection)form.querySelector('.delete-collection').onclick=async()=>{if(!confirm(`Удалить коллекцию «${collection.name}»?`))return;try{await api(`/api/v1/admin/federation/collections/${collection.id}`,{method:'DELETE'});close('saved');}catch(problem){error.textContent=problem.message;}};
  form.onsubmit=async event=>{event.preventDefault();error.textContent='';try{let target=collection;if(!target)target=await api('/api/v1/admin/federation/collections',{method:'POST',body:JSON.stringify({name:form.elements.name.value})});await api(`/api/v1/admin/federation/collections/${target.id}`,{method:'PUT',body:JSON.stringify({name:form.elements.name.value,track_ids:[...selected.keys()]})});close('saved');}catch(problem){error.textContent=problem.message;}};
  return completion;
}

async function editFederationPeerPolicy(peer,settings){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">Доступ для ноды</div><small>${escapeHtml(peer.label||peer.endpoint)}</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div><label>Что публиковать<select name="policy"><option value="inherit">Общие настройки</option><option value="none">Ничего</option><option value="albums">Выбранные альбомы</option><option value="collections">Выбранные коллекции</option><option value="all">Всю библиотеку</option></select></label><section class="peer-albums" hidden><div class="federation-album-list invitation-list settings-hint"></div></section><section class="peer-collections" hidden><div class="federation-collection-list invitation-list settings-hint"></div></section><small class="settings-hint">Индивидуальное правило имеет приоритет над общей политикой экспорта.</small><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();const form=dialog.querySelector('form'),error=form.querySelector('.error'),albumSelected=new Set(peer.selected_albums||[]),collectionSelected=new Set(peer.selected_collections||[]);form.elements.policy.value=peer.export_policy||'inherit';
  form.querySelector('.federation-album-list').innerHTML=(settings.available_albums||[]).map(item=>`<label class="settings-check"><input type="checkbox" value="${escapeHtml(item.name)}" ${albumSelected.has(item.name)?'checked':''}><span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.artist||'Неизвестный исполнитель')} · ${Number(item.track_count)} тр.</small></span></label>`).join('')||'Альбомов нет.';
  form.querySelector('.federation-collection-list').innerHTML=(settings.collections||[]).map(item=>`<label class="settings-check"><input type="checkbox" value="${item.id}" ${collectionSelected.has(item.id)?'checked':''}><span><strong>${escapeHtml(item.name)}</strong><small>${Number(item.track_count)} тр.</small></span></label>`).join('')||'Коллекций нет.';
  const render=()=>{form.querySelector('.peer-albums').hidden=form.elements.policy.value!=='albums';form.querySelector('.peer-collections').hidden=form.elements.policy.value!=='collections';};render();form.elements.policy.onchange=render;
  const close=value=>dialog.close(value);form.querySelector('.stats-close').onclick=()=>close('');form.querySelector('.cancel').onclick=()=>close('');form.onsubmit=async event=>{event.preventDefault();try{await api(`/api/v1/admin/federation/peers/${peer.node_id}/export-policy`,{method:'PUT',body:JSON.stringify({policy:form.elements.policy.value,selected_albums:[...form.querySelectorAll('.federation-album-list input:checked')].map(input=>input.value),selected_collections:[...form.querySelectorAll('.federation-collection-list input:checked')].map(input=>input.value)})});close('saved');}catch(problem){error.textContent=problem.message;}};
  return new Promise(resolve=>dialog.addEventListener('close',()=>{const changed=dialog.returnValue==='saved';dialog.remove();resolve(changed);},{once:true}));
}

async function showFederationSettings(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">Федерация</div><small>Identity, адреса и доверенные ноды</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div><div class="federation-identity">Загрузка…</div><label class="settings-check"><input type="checkbox" name="enabled"><span><strong>Включить федерацию</strong><small>Публичное описание ноды станет доступно по federation/v1</small></span></label><label>Экспорт каталога<select name="export_policy"><option value="none">Ничего не публиковать</option><option value="albums">Только выбранные альбомы</option><option value="collections">Только выбранные коллекции</option><option value="all">Вся библиотека — только метаданные</option></select></label><section class="federation-album-picker" hidden><div class="federation-section-head"><strong>Опубликованные альбомы</strong></div><input class="federation-album-search" type="search" placeholder="Найти альбом"><div class="federation-album-list invitation-list settings-hint"></div></section><section class="federation-collection-picker" hidden><div class="federation-section-head"><strong>Опубликованные коллекции</strong></div><div class="federation-collection-list invitation-list settings-hint"></div></section><section class="federation-invitations"><div class="federation-section-head"><strong>Коллекции публикации</strong><button type="button" class="secondary create-collection">Создать</button></div><div class="federation-collections invitation-list settings-hint"></div></section><small class="settings-hint">Соседние ноды видят только выбранную часть библиотеки. Лайки, история, пользователи и плейлисты не передаются.</small><label>Публичный HTTPS-адрес<input name="public_endpoint" type="url" placeholder="https://music.example.net"></label><label>Внутренний HTTPS-адрес<input name="private_endpoint" type="url" placeholder="https://PRIVATE-IP:8443"></label><div class="endpoint-check-result settings-hint">Адреса ещё не проверялись.</div><small class="settings-hint">Private endpoint принимает только точный частный IP. Identity создаётся один раз и не меняется при смене адреса.</small><section class="federation-invitations"><div class="federation-section-head"><strong>Подключить другую ноду</strong></div><textarea name="invitation_code" rows="4" placeholder="Вставьте fm-invite-v1:…"></textarea><button type="button" class="secondary accept-invitation">Подключить по приглашению</button><div class="pairing-result settings-hint"></div></section><section class="federation-invitations"><div class="federation-section-head"><strong>Подключённые ноды</strong></div><div class="peer-list invitation-list settings-hint">Загрузка…</div></section><section class="federation-invitations"><div class="federation-section-head"><strong>Одноразовые приглашения</strong><button type="button" class="secondary create-invitation">Создать</button></div><div class="invitation-result"></div><div class="invitation-list settings-hint">Загрузка…</div></section><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary initialize-identity">Создать identity</button><button type="button" class="secondary check-endpoints">Проверить адреса</button><button type="button" class="secondary federation-cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();const form=dialog.querySelector('form'),error=form.querySelector('.error'),identityBox=form.querySelector('.federation-identity');
  const close=()=>dialog.close();form.querySelector('.stats-close').onclick=close;form.querySelector('.federation-cancel').onclick=close;dialog.addEventListener('close',()=>dialog.remove());
  let state;
  const selectedAlbums=()=>[...form.querySelectorAll('.federation-album-list input:checked')].map(input=>input.value);
  const selectedCollections=()=>[...form.querySelectorAll('.federation-collection-list input:checked')].map(input=>input.value);
  const renderAlbums=()=>{const root=form.querySelector('.federation-album-list'),query=form.querySelector('.federation-album-search').value.trim().toLocaleLowerCase('ru');const selected=new Set(state.selected_albums||[]),albums=(state.available_albums||[]).filter(item=>!query||`${item.name} ${item.artist}`.toLocaleLowerCase('ru').includes(query));root.innerHTML=albums.length?albums.map(item=>`<label class="settings-check"><input type="checkbox" value="${escapeHtml(item.name)}" ${selected.has(item.name)?'checked':''}><span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.artist||'Неизвестный исполнитель')} · ${Number(item.track_count)} тр.</small></span></label>`).join(''):'Альбомы не найдены.';root.onchange=()=>{state.selected_albums=selectedAlbums();};};
  const renderCollections=()=>{const selected=new Set(state.selected_collections||[]),picker=form.querySelector('.federation-collection-list'),manager=form.querySelector('.federation-collections'),items=state.collections||[];picker.innerHTML=items.length?items.map(item=>`<label class="settings-check"><input type="checkbox" value="${item.id}" ${selected.has(item.id)?'checked':''}><span><strong>${escapeHtml(item.name)}</strong><small>${Number(item.track_count)} тр.</small></span></label>`).join(''):'Сначала создайте коллекцию.';picker.onchange=()=>{state.selected_collections=selectedCollections();};manager.innerHTML=items.length?items.map(item=>`<div><span><strong>${escapeHtml(item.name)}</strong><small>${Number(item.track_count)} треков</small></span><button type="button" class="secondary edit-collection" data-id="${item.id}">Изменить</button></div>`).join(''):'Коллекций пока нет.';manager.querySelectorAll('.edit-collection').forEach(button=>button.onclick=async()=>{const item=items.find(value=>value.id===button.dataset.id);if(await editFederationCollection(item)){state=await api('/api/v1/admin/federation');render();}});};
  const render=()=>{identityBox.innerHTML=state.initialized?`<span>Node ID</span><strong>${escapeHtml(state.node_id)}</strong><span>Fingerprint</span><code>${escapeHtml(state.fingerprint)}</code>`:'<span>Identity ещё не создана</span><small>Закрытый Ed25519-ключ будет сохранён только на сервере.</small>';form.querySelector('.initialize-identity').hidden=state.initialized;form.querySelector('.federation-album-picker').hidden=form.elements.export_policy.value!=='albums';form.querySelector('.federation-collection-picker').hidden=form.elements.export_policy.value!=='collections';renderAlbums();renderCollections();};
  const endpoints=()=>[{url:form.elements.public_endpoint.value.trim(),scope:'public',priority:10},{url:form.elements.private_endpoint.value.trim(),scope:'private',priority:20}].filter(item=>item.url);
  try{state=await api('/api/v1/admin/federation');form.elements.enabled.checked=state.enabled;form.elements.export_policy.value=state.export_policy||'none';form.elements.public_endpoint.value=state.endpoints.find(item=>item.scope==='public')?.url||'';form.elements.private_endpoint.value=state.endpoints.find(item=>item.scope==='private')?.url||'';render();}catch(problem){error.textContent=problem.message;return;}
  form.elements.export_policy.onchange=render;form.querySelector('.federation-album-search').oninput=()=>{state.selected_albums=selectedAlbums();renderAlbums();};
  form.querySelector('.create-collection').onclick=async()=>{if(await editFederationCollection()){state=await api('/api/v1/admin/federation');render();}};
  form.querySelector('.initialize-identity').onclick=async()=>{error.textContent='';try{state=await api('/api/v1/admin/federation',{method:'PUT',body:JSON.stringify({initialize:true,enabled:false,export_policy:form.elements.export_policy.value,selected_albums:selectedAlbums(),selected_collections:selectedCollections(),endpoints:endpoints()})});render();}catch(problem){error.textContent=problem.message;}};
  form.querySelector('.check-endpoints').onclick=async()=>{error.textContent='';const values=endpoints(),result=form.querySelector('.endpoint-check-result');if(!values.length){result.textContent='Сначала укажите хотя бы один HTTPS-адрес.';return;}result.textContent='Проверяем TLS, DNS и описание ноды…';const lines=[];for(const item of values)try{const checked=await api('/api/v1/admin/federation/check-endpoint',{method:'POST',body:JSON.stringify(item)});lines.push(`✓ ${item.scope}: ${checked.node_id} · ${checked.address}`);}catch(problem){lines.push(`✕ ${item.scope}: ${problem.message}`);}result.textContent=lines.join('\n');};
  const loadInvitations=async()=>{const root=form.querySelector('.invitation-list');try{const data=await api('/api/v1/admin/federation/invitations');const names={active:'Активно',used:'Использовано',expired:'Истекло',revoked:'Отозвано'};root.innerHTML=data.items.length?data.items.map(item=>`<div><span><strong>${names[item.status]||item.status}</strong><small>${escapeHtml(item.endpoint)} · до ${new Date(item.expires_at).toLocaleString('ru-RU')}</small></span>${item.status==='active'?`<button type="button" class="secondary revoke-invitation" data-id="${item.id}">Отозвать</button>`:''}</div>`).join(''):'Активных и старых приглашений пока нет.';root.querySelectorAll('.revoke-invitation').forEach(button=>button.onclick=async()=>{await api(`/api/v1/admin/federation/invitations/${button.dataset.id}`,{method:'DELETE'});loadInvitations();});}catch(problem){root.textContent=problem.message;}};
  form.querySelector('.create-invitation').onclick=async()=>{error.textContent='';try{const created=await api('/api/v1/admin/federation/invitations',{method:'POST',body:JSON.stringify({expires_minutes:15})}),root=form.querySelector('.invitation-result');root.innerHTML=`<textarea readonly rows="4">${escapeHtml(created.code)}</textarea><button type="button" class="secondary copy-invitation">Копировать</button><small>Секрет показан один раз и действует 15 минут.</small>`;root.querySelector('.copy-invitation').onclick=async()=>{const area=root.querySelector('textarea');try{await navigator.clipboard.writeText(area.value);root.querySelector('.copy-invitation').textContent='Скопировано';}catch{area.select();document.execCommand('copy');}};loadInvitations();}catch(problem){error.textContent=problem.message;}};
  const loadPeers=async()=>{const root=form.querySelector('.peer-list');try{const data=await api('/api/v1/admin/federation/peers'),names={compatible:'Совместима',limited:'Ограниченная совместимость',upgrade_required:'Требуется обновление',revoked:'Отключена'},policies={inherit:'Общие правила',none:'Ничего',all:'Вся библиотека',albums:'Выбранные альбомы',collections:'Выбранные коллекции'};root.innerHTML=data.items.length?data.items.map(item=>`<div><span><strong>${escapeHtml(item.label||item.endpoint)}</strong><small>${names[item.status]||escapeHtml(item.status)} · удалённых треков: ${Number(item.remote_tracks||0)}</small><small>Публикация: ${policies[item.export_policy]||'Общие правила'}</small><small>${item.sync_error?`Ошибка sync: ${escapeHtml(item.sync_error)}`:item.last_synced_at?`Синхронизация: ${new Date(item.last_synced_at).toLocaleString('ru-RU')}`:'Синхронизация ещё не выполнялась'}</small>${item.notify_error?`<small>Ошибка notify: ${escapeHtml(item.notify_error)}</small>`:''}<small>${escapeHtml(item.node_id)}</small></span><span class="peer-actions">${item.status!=='revoked'?`<button type="button" class="secondary check-peer" data-id="${escapeHtml(item.node_id)}">Проверить</button><button type="button" class="secondary peer-policy" data-id="${escapeHtml(item.node_id)}">Доступ</button><button type="button" class="secondary revoke-peer" data-id="${escapeHtml(item.node_id)}">Отключить</button>`:''}</span></div>`).join(''):'Подключённых нод пока нет.';root.querySelectorAll('.check-peer').forEach(button=>button.onclick=async()=>{const original=button.textContent;button.disabled=true;button.textContent='Проверяем…';try{const result=await api(`/api/v1/admin/federation/peers/${button.dataset.id}/check`,{method:'POST'});button.textContent=`Доступна · ${Number(result.latency_ms)} мс`;setTimeout(loadPeers,1500);}catch(problem){button.textContent=`Недоступна`;button.title=problem.message;}finally{button.disabled=false;setTimeout(()=>{if(button.isConnected)button.textContent=original;},5000);}});root.querySelectorAll('.peer-policy').forEach(button=>button.onclick=async()=>{const peer=data.items.find(item=>item.node_id===button.dataset.id);if(await editFederationPeerPolicy(peer,state))loadPeers();});root.querySelectorAll('.revoke-peer').forEach(button=>button.onclick=async()=>{if(!confirm('Отключить доверенную ноду?'))return;await api(`/api/v1/admin/federation/peers/${button.dataset.id}`,{method:'DELETE'});loadPeers();});}catch(problem){root.textContent=problem.message;}};
  form.querySelector('.accept-invitation').onclick=async()=>{error.textContent='';const result=form.querySelector('.pairing-result'),button=form.querySelector('.accept-invitation'),code=form.elements.invitation_code.value.trim();if(!code){result.textContent='Вставьте код приглашения.';return;}button.disabled=true;result.textContent='Проверяем ноду и устанавливаем доверие…';try{const paired=await api('/api/v1/admin/federation/accept',{method:'POST',body:JSON.stringify({code})});form.elements.invitation_code.value='';result.textContent=`✓ Подключена ${paired.endpoint}`;await loadPeers();}catch(problem){result.textContent=`✕ ${problem.message}`;}finally{button.disabled=false;}};
  loadInvitations();loadPeers();
  form.onsubmit=async event=>{event.preventDefault();error.textContent='';try{state=await api('/api/v1/admin/federation',{method:'PUT',body:JSON.stringify({enabled:form.elements.enabled.checked,export_policy:form.elements.export_policy.value,selected_albums:selectedAlbums(),selected_collections:selectedCollections(),endpoints:endpoints()})});dialog.close();showWebSettings();}catch(problem){error.textContent=problem.message;}};
}

async function showDuplicates(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog duplicates-dialog';
  dialog.innerHTML='<div class="stats-shell"><div class="stats-head"><div><div class="dialog-title">Возможные дубликаты</div><small>Проверка по исполнителю и названию</small></div><button class="stats-close" aria-label="Закрыть">×</button></div><div class="duplicates-content">Ищем совпадения…</div></div>';
  document.body.append(dialog);dialog.showModal();dialog.querySelector('.stats-close').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
  const load=async()=>{const data=await api('/api/v1/duplicates'),root=dialog.querySelector('.duplicates-content');dialog.querySelector('.stats-head small').textContent=data.total_groups?`${data.total_groups} групп · ${data.total_tracks} треков`:'Совпадений нет';
    root.innerHTML=data.groups.length?data.groups.map((group,groupIndex)=>`<section class="duplicate-group"><div class="duplicate-title"><strong>${escapeHtml(group.artist)} — ${escapeHtml(group.title)}</strong><span>${group.items.length} варианта</span></div>${group.items.map((track,trackIndex)=>`<div class="duplicate-track"><div class="duplicate-cover" ${track.cover_url?`style="background-image:url('${track.cover_url}')"`:''}>${track.cover_url?'':'♫'}</div><div><strong>${escapeHtml(track.album||'Без альбома')}</strong><small>${duration(track.duration_seconds)} · ${escapeHtml(track.mime_type)} · ${bytes(track.size_bytes)} · ${new Date(track.created_at).toLocaleDateString('ru-RU')}</small><small>Загрузил: ${escapeHtml(track.owner_name)}</small></div><button class="secondary duplicate-play" data-group="${groupIndex}" data-track="${trackIndex}">▶ Слушать</button><button class="danger duplicate-delete" data-group="${groupIndex}" data-track="${trackIndex}" ${track.can_delete?'':'disabled'}>${track.can_delete?'Удалить':'Нет прав'}</button></div>`).join('')}</section>`).join(''):'<div class="stats-empty">Одинаковых названий и исполнителей не найдено.</div>';
    root.querySelectorAll('.duplicate-play').forEach(button=>button.onclick=()=>{const track=data.groups[Number(button.dataset.group)].items[Number(button.dataset.track)];queue=[track];playTrack(0);});
    root.querySelectorAll('.duplicate-delete:not(:disabled)').forEach(button=>button.onclick=async()=>{const track=data.groups[Number(button.dataset.group)].items[Number(button.dataset.track)];if(!confirm(`Удалить «${track.artist} — ${track.title}» (${bytes(track.size_bytes)})?`))return;const current=queue[currentIndex]?.id,next=current===track.id?(queue[currentIndex+1]||queue[currentIndex-1]):null;await api(`/api/v1/tracks/${track.id}`,{method:'DELETE'});queue=queue.filter(item=>item.id!==track.id);if(next){currentIndex=queue.findIndex(item=>item.id===next.id);playTrack(currentIndex);}else if(current===track.id){document.querySelector('#player').pause();document.querySelector('#player').removeAttribute('src');currentIndex=-1;}else currentIndex=queue.findIndex(item=>item.id===current);await load();});
  };try{await load();}catch(error){dialog.querySelector('.duplicates-content').innerHTML=`<div class="error">${escapeHtml(error.message)}</div>`;}
}

async function showRecognitionSettings(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">Автораспознавание</div><small>AcoustID распознаёт треки без заполненного исполнителя или названия</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div><label class="settings-check"><input type="checkbox" name="enabled"><span><strong>Включить автораспознавание</strong><small>Новые неизвестные треки будут автоматически добавляться в очередь</small></span></label><label>Client API key AcoustID<input name="client_key" type="password" maxlength="128" autocomplete="off" placeholder="Загрузка…"></label><small class="settings-hint">Сохранённый ключ никогда не возвращается браузеру. Пустое поле оставит его без изменений.</small><label class="settings-check remove-key"><input type="checkbox" name="remove_key"><span><strong>Удалить сохранённый ключ</strong><small>Распознавание остановится до добавления нового ключа</small></span></label><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary cancel-recognition-settings">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();const close=()=>dialog.close();dialog.querySelector('.stats-close').onclick=close;dialog.querySelector('.cancel-recognition-settings').onclick=close;dialog.addEventListener('close',()=>dialog.remove());
  const form=dialog.querySelector('form'),error=form.querySelector('.error'),keyInput=form.elements.client_key;
  try{const state=await api('/api/v1/admin/recognition-settings');form.elements.enabled.checked=state.enabled;keyInput.placeholder=state.key_configured?'Ключ сохранён · введите только для замены':'Введите Client API key';form.querySelector('.settings-hint').textContent=state.key_configured?'Ключ настроен. Пустое поле оставит его без изменений.':'Ключ пока не настроен.';}catch(problem){error.textContent=problem.message;form.querySelector('button.primary').disabled=true;}
  form.onsubmit=async event=>{event.preventDefault();error.textContent='';const body={enabled:form.elements.enabled.checked};if(keyInput.value.trim())body.client_key=keyInput.value.trim();else if(form.elements.remove_key.checked)body.client_key='';try{await api('/api/v1/admin/recognition-settings',{method:'PUT',body:JSON.stringify(body)});dialog.close();}catch(problem){error.textContent=problem.message;}};
}

async function showOpenVkSettings(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog settings-dialog';
  dialog.innerHTML=`<form class="stats-shell recognition-settings-form"><div class="stats-head"><div><div class="dialog-title">OpenVK</div><small>Необязательный источник музыки для WEB</small></div><button type="button" class="stats-close" aria-label="Закрыть">×</button></div><label class="settings-check"><input type="checkbox" name="enabled"><span><strong>Включить поиск OpenVK</strong><small>Сбой внешнего сервиса не влияет на локальную библиотеку</small></span></label><label>Access token OpenVK<input name="access_token" type="password" maxlength="1024" autocomplete="off" placeholder="Загрузка…"></label><small class="settings-hint">Токен хранится только на сервере и никогда не возвращается браузеру. Пустое поле оставит сохранённое значение.</small><label class="settings-check remove-key"><input type="checkbox" name="remove_token"><span><strong>Удалить сохранённый токен</strong><small>Поиск OpenVK перестанет работать</small></span></label><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();const form=dialog.querySelector('form'),error=form.querySelector('.error'),token=form.elements.access_token;const close=()=>dialog.close();form.querySelector('.stats-close').onclick=close;form.querySelector('.cancel').onclick=close;dialog.addEventListener('close',()=>dialog.remove());
  try{const state=await api('/api/v1/admin/openvk-settings');form.elements.enabled.checked=state.enabled;token.placeholder=state.token_configured?'Токен сохранён · введите только для замены':'Введите access token';}catch(problem){error.textContent=problem.message;form.querySelector('.primary').disabled=true;}
  form.onsubmit=async event=>{event.preventDefault();error.textContent='';const body={enabled:form.elements.enabled.checked};if(token.value.trim())body.access_token=token.value.trim();else if(form.elements.remove_token.checked)body.access_token='';try{await api('/api/v1/admin/openvk-settings',{method:'PUT',body:JSON.stringify(body)});dialog.close();}catch(problem){error.textContent=problem.message;}};
}

async function manageUsers(){
  const dialog=document.createElement('dialog');
  dialog.innerHTML=`<div class="users-dialog"><div class="dialog-title">Аккаунты</div><div class="users-list">Загрузка…</div>
    <form id="create-user"><div class="users-subtitle">Новый пользователь</div><label>Имя<input name="display_name" maxlength="80" required></label><label>Логин<input name="username" minlength="3" maxlength="32" pattern="[a-zA-Z0-9_.-]+" autocomplete="off" required></label><label>Временный пароль<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary close-users">Закрыть</button><button class="primary">Создать</button></div></form></div>`;
  document.body.append(dialog);dialog.showModal();
  const load=async()=>{const {items}=await api('/api/v1/users');dialog.querySelector('.users-list').innerHTML=items.map(item=>`<div class="user-row"><span><strong>${escapeHtml(item.display_name)}</strong><small>@${escapeHtml(item.username)} · ${item.is_admin?'Администратор':'Пользователь'}</small></span>${item.id!==sessionUser.id?`<button class="secondary reset-password" data-id="${item.id}" data-name="${escapeHtml(item.display_name)}">Сбросить пароль</button>`:'<em>Это вы</em>'}</div>`).join('');dialog.querySelectorAll('.reset-password').forEach(button=>button.onclick=()=>resetUserPassword(button.dataset.id,button.dataset.name));};
  dialog.querySelector('.close-users').onclick=()=>dialog.close();
  dialog.querySelector('#create-user').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget,error=form.querySelector('.error');error.textContent='';try{await api('/api/v1/users',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form)))});form.reset();await load();}catch(problem){error.textContent=problem.message;}};
  dialog.addEventListener('close',()=>dialog.remove());
  try{await load();}catch(error){dialog.querySelector('.users-list').innerHTML=`<div class="error">${escapeHtml(error.message)}</div>`;}
}

async function showListeningStatistics(admin){
  const tracker=listeningTracker;
  const dialog=document.createElement('dialog');dialog.className='stats-dialog';
  dialog.innerHTML=`<div class="stats-shell"><div class="stats-head"><div><div class="dialog-title">${admin?'Использование сервера':'Моя статистика'}</div><small>История и измеренное время</small></div><button class="stats-close" aria-label="Закрыть">×</button></div><label>Период измеренного времени <select class="listening-period"><option value="7">7 дней</option><option value="30">30 дней</option><option value="all">Всё время</option></select></label>${admin?'':'<label class="settings-check"><input class="listening-enabled" type="checkbox" disabled><span><strong>Учитывать моё время прослушивания</strong><small>По умолчанию выключено. Поддерживаются WEB и Android.</small></span></label><button class="secondary clear-listening" disabled>Очистить измеренную статистику</button>'}<div class="error listening-error"></div><button class="secondary refresh-statistics">Обновить</button><div class="stats-content">Загрузка…</div></div>`;
  const abort=new AbortController();document.body.append(dialog);dialog.showModal();
  dialog.querySelector('.stats-close').onclick=()=>dialog.close();dialog.addEventListener('close',()=>{abort.abort();dialog.remove();});
  const refresh=dialog.querySelector('.refresh-statistics');
  const period=dialog.querySelector('.listening-period'),enabled=dialog.querySelector('.listening-enabled'),clear=dialog.querySelector('.clear-listening');
  let generation=0;
  const load=async()=>{
    const token=++generation;refresh.disabled=true;period.disabled=true;if(enabled)enabled.disabled=true;if(clear)clear.disabled=true;
    try{
      const [data,measured]=await Promise.all([api(admin?'/api/v1/admin/usage':'/api/v1/statistics/me',{signal:abort.signal}),api((admin?'/api/v1/admin/listening':'/api/v1/statistics/listening')+'?period='+period.value,{signal:abort.signal})]);
      if(!dialog.isConnected||token!==generation||tracker!==listeningTracker)return;
      if(enabled){enabled.checked=measured.settings.enabled;enabled.disabled=false;clear.disabled=false;tracker?.configure(measured.settings);}
      dialog.querySelector('.stats-content').innerHTML=measuredStatisticsHtml(measured,admin)+(admin?administrativeUsageHtml(data):personalStatisticsHtml(data));
      dialog.querySelector('.stats-head small').textContent=`Обновлено ${new Date(data.generated_at).toLocaleString('ru-RU')}`;
    }catch(error){if(token===generation&&error.name!=='AbortError'&&dialog.isConnected)dialog.querySelector('.stats-content').innerHTML=`<div class="error">${escapeHtml(error.message)}</div>`;}
    finally{if(token===generation){refresh.disabled=false;period.disabled=false;}}
  };
  if(enabled)enabled.onchange=async()=>{
    if(tracker!==listeningTracker){dialog.close();return;}
    enabled.disabled=true;const error=dialog.querySelector('.listening-error');error.textContent='';
    if(!enabled.checked)tracker?.stop();
    try{const settings=await api('/api/v1/statistics/settings',{method:'PUT',body:JSON.stringify({enabled:enabled.checked}),signal:abort.signal});if(tracker!==listeningTracker)return;tracker?.start();tracker?.configure(settings);await load();}
    catch(problem){if(problem.name!=='AbortError'){error.textContent=problem.message;await load();}}
  };
  if(clear)clear.onclick=async()=>{
    if(tracker!==listeningTracker){dialog.close();return;}
    if(!confirm('Удалить измеренное время и новые счётчики прослушиваний? Старая история, лайки и плейлисты останутся.'))return;
    clear.disabled=true;const error=dialog.querySelector('.listening-error');error.textContent='';
    tracker?.stop();
    try{const settings=await api('/api/v1/statistics/listening',{method:'DELETE',signal:abort.signal});if(tracker!==listeningTracker)return;tracker?.start();tracker?.configure(settings);await load();}
    catch(problem){if(problem.name!=='AbortError'){error.textContent=problem.message;await load();}}
  };
  period.onchange=load;
  refresh.onclick=load;await load();
}

async function showAdminStats(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog';
  dialog.innerHTML='<div class="stats-shell"><div class="stats-head"><div><div class="dialog-title">Состояние сервера</div><small>Загрузка данных…</small></div><button class="stats-close" aria-label="Закрыть">×</button></div><div class="stats-content"></div></div>';
  document.body.append(dialog);dialog.showModal();dialog.querySelector('.stats-close').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
  try{
    const [data,metrics,loudness]=await Promise.all([api('/api/v1/admin/stats'),api('/api/v1/admin/metrics'),api('/api/v1/admin/loudness')]),library=data.library,storage=data.storage,integrity=data.integrity;
    const missing=integrity.missing_originals.length+integrity.missing_covers.length+integrity.missing_variants.length;
    const queueCount=[data.queues.uploads,data.queues.transcodes].flatMap(Object.entries).filter(([key])=>['queued','processing','retry'].includes(key)).reduce((sum,[,value])=>sum+Number(value),0);
    dialog.querySelector('.stats-head small').textContent=`Обновлено ${new Date(data.generated_at).toLocaleString('ru-RU')}`;
    dialog.querySelector('.stats-content').innerHTML=`
      <div class="stat-grid"><div class="stat-card"><span>Треков</span><strong>${library.tracks.toLocaleString('ru-RU')}</strong><small>${library.artists} исполнителей · ${library.albums} альбомов</small></div><div class="stat-card"><span>Длительность</span><strong>${longDuration(library.duration_seconds)}</strong><small>Оригиналы: ${bytes(library.original_bytes)}</small></div><div class="stat-card"><span>Пользователи</span><strong>${data.users.users}</strong><small>${data.users.active_sessions} активных сессий</small></div><div class="stat-card ${missing?'warn':'ok'}"><span>Целостность</span><strong>${missing?'Есть ошибки':'Всё хорошо'}</strong><small>${missing?`Не найдено файлов: ${missing}`:'Все учтённые файлы на месте'}</small></div><div class="stat-card ${metrics.worker.status==='ok'?'ok':'warn'}"><span>Worker</span><strong>${metrics.worker.status==='ok'?'Работает':'Нет heartbeat'}</strong><small>${metrics.worker.age_seconds==null?'Ещё не запускался':`Ответ ${metrics.worker.age_seconds} сек. назад`}</small></div><div class="stat-card ${metrics.api.errors_5xx?'warn':'ok'}"><span>API</span><strong>${Math.floor(metrics.api.uptime_seconds/60)} мин.</strong><small>${metrics.api.requests} запросов · ${metrics.api.errors_5xx} ошибок 5xx</small></div><div class="stat-card"><span>Память API</span><strong>${bytes(metrics.api.memory_rss_bytes)}</strong><small>RSS процесса Node.js</small></div><div class="stat-card ${metrics.summary.new_reports?'warn':'ok'}"><span>Новые отчёты</span><strong>${metrics.summary.new_reports}</strong><small>Ошибок загрузки за сутки: ${metrics.summary.upload_errors_24h}</small></div><div class="stat-card"><span>Громкость</span><strong>${loudness.values.analyzed} / ${library.tracks}</strong><small>${loudness.values.average_lufs==null?'Анализ ещё не запускался':`Среднее ${loudness.values.average_lufs} LUFS`}</small></div><div class="stat-card ${metrics.federation.peers_offline||metrics.federation.sync_errors?'warn':'ok'}"><span>Федерация</span><strong>${metrics.federation.peers_active} нод</strong><small>${metrics.federation.remote_tracks} удалённых треков · offline: ${metrics.federation.peers_offline}</small></div></div>
      <div class="stats-section"><h3>Хранилище</h3><div class="storage-bar"><span style="width:${Math.min(100,(data.disk.total_bytes-data.disk.free_bytes)/data.disk.total_bytes*100)}%"></span></div><div class="stats-lines"><span>Диск: ${bytes(data.disk.total_bytes-data.disk.free_bytes)} из ${bytes(data.disk.total_bytes)}</span><span>Свободно ${bytes(data.disk.free_bytes)}</span></div><div class="storage-parts"><span>Оригиналы <strong>${bytes(storage.originals.bytes)}</strong></span><span>Обложки <strong>${bytes(storage.covers.bytes)}</strong></span><span>AAC <strong>${bytes(storage.derived.bytes)}</strong></span><span>Временные <strong>${bytes(storage.uploads.bytes)}</strong></span></div></div>
      <div class="stats-two"><div class="stats-section"><h3>Активность</h3><div class="stats-list"><span>Прослушиваний <strong>${data.activity.plays}</strong></span><span>Сердечек <strong>${data.activity.likes}</strong></span><span>Плейлистов <strong>${data.activity.playlists}</strong></span><span>Треков с обложкой <strong>${library.with_cover}</strong></span></div></div><div class="stats-section"><h3>Очереди</h3><div class="stats-list"><span>Сейчас в работе <strong>${queueCount}</strong></span><span>Загрузки <strong>${metricQueue(metrics.queues.uploads)}</strong></span><span>Транскодирование <strong>${metricQueue(metrics.queues.transcodes)}</strong></span><span>Распознавание <strong>${metricQueue(metrics.queues.recognition)}</strong></span><span>Громкость <strong>${metricQueue(metrics.queues.loudness)}</strong></span><span>Реплики федерации <strong>${metricQueue(metrics.queues.federation_replicas)}</strong></span></div><button class="secondary" id="loudness-scan">Проанализировать библиотеку</button></div><div class="stats-section"><h3>Федерация</h3><div class="stats-list"><span>Активные / отозванные <strong>${metrics.federation.peers_active} / ${metrics.federation.peers_revoked}</strong></span><span>Ошибки sync / notify <strong>${metrics.federation.sync_errors} / ${metrics.federation.notify_errors}</strong></span><span>Удалённые лайки / плейлисты <strong>${metrics.federation.remote_likes} / ${metrics.federation.remote_playlist_tracks}</strong></span><span>Потоки вход / выход <strong>${metrics.federation.incoming_streams} / ${metrics.federation.outgoing_streams}</strong></span></div></div></div>
      <div class="stats-section"><div class="stats-section-head"><h3>Последние ошибки</h3>${data.recent_errors.length?'<button class="secondary" id="clear-recent-errors">Очистить</button>':''}</div>${data.recent_errors.length?`<div class="error-list">${data.recent_errors.map(item=>`<div><strong>${escapeHtml(item.kind)} · ${escapeHtml(item.item)}</strong><span>${escapeHtml(item.error||'Без описания')} · ${new Date(item.updated_at).toLocaleString('ru-RU')}</span></div>`).join('')}</div>`:'<div class="stats-empty">Ошибок нет</div>'}</div>`;
    dialog.querySelector('#loudness-scan').onclick=async()=>{const result=await api('/api/v1/admin/loudness/scan',{method:'POST',body:'{}'});alert(result.queued?`Добавлено в очередь: ${result.queued}`:'Все треки уже учтены');dialog.close();showAdminStats();};
    const clearErrors=dialog.querySelector('#clear-recent-errors');if(clearErrors)clearErrors.onclick=async()=>{if(!confirm('Очистить список последних ошибок? Состояние заданий и причины ошибок сохранятся.'))return;clearErrors.disabled=true;try{await api('/api/v1/admin/stats/recent-errors',{method:'DELETE'});dialog.close();showAdminStats();}catch(problem){clearErrors.disabled=false;alert(problem.message);}};
  }catch(error){dialog.querySelector('.stats-content').innerHTML=`<div class="error stats-load-error">${escapeHtml(error.message)}</div>`;}
}

function metricQueue(queue){const items=Object.entries(queue||{});return items.length?items.map(([status,item])=>`${status}: ${item.count}${item.oldest_seconds?` · старейшее ${Math.round(item.oldest_seconds/60)} мин.`:''}`).join(' · '):'пусто';}

async function showDiagnosticReports(){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog';
  dialog.innerHTML='<div class="stats-shell"><div class="stats-head"><div><div class="dialog-title">Отчёты из приложения</div><small>Последние 100 сообщений</small></div><button class="stats-close" aria-label="Закрыть">×</button></div><div class="reports-content">Загрузка…</div></div>';
  document.body.append(dialog);dialog.showModal();dialog.querySelector('.stats-close').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
  const statusName={new:'Новый',viewed:'Просмотрен',fixed:'Исправлен'};
  const renderDetails=details=>{const track=details.track||{},player=details.player||{},queue=details.queue||{},network=details.network||{},storage=details.storage||{},events=Array.isArray(details.events)?details.events:[];return `<div class="report-facts"><span>Трек<strong>${escapeHtml([track.artist,track.title].filter(Boolean).join(' — ')||track.id||'не определён')}</strong></span><span>Плеер<strong>${player.playing?'Играет':'Остановлен'} · ${Math.round(Number(player.position_ms||0)/1000)} сек.</strong></span><span>Очередь<strong>${escapeHtml(queue.source||'Очередь')} · ${Number(queue.count||0)} треков</strong></span><span>Сеть и кэш<strong>${escapeHtml(network.transport||'—')} · ${bytes(Number(storage.cache_bytes||0))}</strong></span></div><div class="report-events">${events.length?events.map(event=>`<div>${escapeHtml(event)}</div>`).join(''):'<span class="stats-empty">Событий нет</span>'}</div>`;};
  const load=async()=>{try{const {items}=await api('/api/v1/admin/reports'),content=dialog.querySelector('.reports-content');content.innerHTML=items.length?`<div class="report-list">${items.map(item=>`<details class="report-item status-${item.status||'new'}" data-id="${item.id}"><summary><span><strong>№${item.id} · ${escapeHtml(item.description)}</strong><small>${escapeHtml(item.display_name)} · ${new Date(item.created_at).toLocaleString('ru-RU')} · Android ${escapeHtml(item.app_version)}</small></span><em>${statusName[item.status]||statusName.new}</em></summary><div class="report-device">${escapeHtml(item.device)} · ${escapeHtml(item.android_version)}</div>${renderDetails(item.details||{})}<div class="report-actions"><button class="secondary report-viewed">Просмотрен</button><button class="primary report-fixed">Исправлен</button><button class="danger report-delete">Удалить</button></div></details>`).join('')}</div>`:'<div class="stats-empty">Отчётов пока нет</div>';content.querySelectorAll('.report-item').forEach(item=>{const id=item.dataset.id;item.querySelector('.report-viewed').onclick=async()=>{await api(`/api/v1/admin/reports/${id}`,{method:'PATCH',body:JSON.stringify({status:'viewed'})});await load();};item.querySelector('.report-fixed').onclick=async()=>{await api(`/api/v1/admin/reports/${id}`,{method:'PATCH',body:JSON.stringify({status:'fixed'})});await load();};item.querySelector('.report-delete').onclick=async()=>{if(!confirm(`Удалить отчёт №${id}?`))return;await api(`/api/v1/admin/reports/${id}`,{method:'DELETE'});await load();};});}catch(error){dialog.querySelector('.reports-content').innerHTML=`<div class="error stats-load-error">${escapeHtml(error.message)}</div>`;}};
  await load();
}

function passwordDialog({title,requiresCurrent,onSubmit}){
  const dialog=document.createElement('dialog');
  dialog.innerHTML=`<form class="edit-form password-form"><div class="dialog-title">${escapeHtml(title)}</div>${requiresCurrent?'<label>Текущий пароль<input name="current_password" type="password" autocomplete="current-password" required></label>':''}<label>Новый пароль<input name="new_password" type="password" minlength="10" autocomplete="new-password" required></label><label>Повторите пароль<input name="confirmation" type="password" minlength="10" autocomplete="new-password" required></label><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary cancel-password">Отмена</button><button class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog);dialog.showModal();dialog.querySelector('.cancel-password').onclick=()=>dialog.close();
  dialog.querySelector('form').onsubmit=async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget)),error=event.currentTarget.querySelector('.error');error.textContent='';if(values.new_password!==values.confirmation){error.textContent='Пароли не совпадают';return;}delete values.confirmation;try{await onSubmit(values);dialog.close();}catch(problem){error.textContent=problem.message;}};
  dialog.addEventListener('close',()=>dialog.remove());
}

function changeOwnPassword(){passwordDialog({title:'Смена пароля',requiresCurrent:true,onSubmit:values=>api('/api/v1/me/password',{method:'PUT',body:JSON.stringify(values)})});}
function resetUserPassword(id,name){passwordDialog({title:`Новый пароль: ${name}`,requiresCurrent:false,onSubmit:values=>api(`/api/v1/users/${id}/password`,{method:'PUT',body:JSON.stringify(values)})});}

function switchView(view,historyMode='push') {
  clearTimeout(searchTimer);
  if(view!==activeView)searchQuery='';
  pageIndex=0;
  if(view!=='settings'){settingsSection='';openingSettingsSection='';}
  if(view!=='not-found')unknownRoutePath='';
  if(view!=='collection'){activeArtist='';activeArtistId=0;activeAlbum='';activeAlbumId=0;if(view!=='playlist')activePlaylist=null;}
  activeView=view;
  updateViewControls();
  syncBrowserRoute(historyMode);
  loadCurrentView();
}

function setTrackFilter(artist='',album='',artistId=0,albumId=0) {
  activeArtist=artist;activeArtistId=Number(artistId)||0;activeAlbum=album;activeAlbumId=Number(albumId)||0;activeView='collection';document.querySelectorAll('.tab').forEach(tab=>tab.classList.remove('active'));document.querySelector('.catalog-tools').hidden=true;syncBrowserRoute();loadCollection();
}

async function loadCurrentView() {
  if(androidSettingsPortal&&!settingsPortalView(activeView)){activeView='settings';settingsSection='';syncBrowserRoute('replace');}
  renderActiveFilter();
  if(activeView==='settings')return loadSettingsView();
  if(activeView==='not-found'){const root=document.querySelector('#catalog-content');root.innerHTML=`<section class="route-not-found"><strong>404</strong><h2>Такой страницы нет</h2><p>${escapeHtml(unknownRoutePath||location.pathname)}</p><button class="primary">Перейти в библиотеку</button></section>`;root.querySelector('button').onclick=()=>switchView('liked');return;}
  if(['tracks','liked','playlist'].includes(activeView)) return loadTracks();
  if(activeView==='history') return loadHistory();
  if(activeView==='playlists') return loadPlaylists();
  if(activeView==='recommendations') return loadRecommendations();
  if(activeView==='search') return loadFederationBrowser();
  if(activeView==='upload') return loadUploadView();
  if(activeView==='recognition') return loadRecognition();
  if(activeView==='collection') return loadCollection();
  return loadCatalog(activeView);
}

async function loadFederationBrowser(){
  if(searchProvider==='openvk')return loadOpenVkBrowser();
  currentQueueRequest='';const root=document.querySelector('#catalog-content');root.innerHTML='<div class="empty">Загружаем поиск…</div>';
  const nodes=await api('/api/v1/federation/nodes');
  root.innerHTML=`<section class="federation-browser"><div class="federation-node-list search-provider-list"><button class="secondary active" data-provider="federation">Другие серверы</button><button class="secondary" data-provider="openvk">OpenVK</button></div><div class="federation-search-tools"><div class="search-box">⌕<input class="federation-query" type="search" placeholder="Песня, альбом или исполнитель"></div><select class="federation-kind"><option value="tracks">Песни</option><option value="albums">Альбомы</option><option value="artists">Исполнители</option></select></div><div class="federation-node-list federation-nodes"><button class="secondary ${federationNode?'':'active'}" data-node="">Все серверы</button>${nodes.items.map(node=>`<button class="secondary ${federationNode===node.node_id?'active':''}" data-node="${escapeHtml(node.node_id)}">${escapeHtml(node.label||node.endpoint)} · ${node.track_count}</button>`).join('')}</div><div class="federation-play-actions" ${federationNode?'':'hidden'}><button class="primary federation-play-all">▶ Слушать всё</button><button class="secondary federation-shuffle-all">Перемешать</button></div><div class="federation-browser-results"></div></section>`;
  const query=root.querySelector('.federation-query'),kind=root.querySelector('.federation-kind'),results=root.querySelector('.federation-browser-results');let timer;query.value=searchQuery;kind.value=federationKind;
  const load=async()=>{const q=query.value.trim();if(!federationNode&&q.length<2){results.innerHTML='<div class="empty">Выберите сервер, чтобы открыть всю его музыку, или введите запрос.</div>';return;}const data=await api(`/api/v1/federation/search?q=${encodeURIComponent(q)}&node_id=${encodeURIComponent(federationNode)}&limit=100&offset=${federationPage*100}`);if(kind.value==='tracks'){renderFederationTracks(results,data.items);const pager=document.createElement('div');pager.className='catalog-pager';pager.innerHTML=`<button class="secondary prev" ${federationPage?'':'disabled'}>‹ Назад</button><span>${data.offset+1}–${data.offset+data.items.length} из ${data.total}</span><button class="secondary next" ${data.has_more?'':'disabled'}>Далее ›</button>`;results.append(pager);pager.querySelector('.prev').onclick=()=>{federationPage--;load();};pager.querySelector('.next').onclick=()=>{federationPage++;load();};return;}const items=kind.value==='albums'?data.albums:data.artists;results.innerHTML=items.length?`<div class="catalog-grid">${items.map(item=>`<button class="catalog-card federation-collection" data-name="${escapeHtml(item.name)}"><div class="catalog-cover">♫</div><div class="catalog-name">${escapeHtml(item.name)}</div><div class="catalog-meta">${kind.value==='albums'?escapeHtml(item.artist)+' · ':''}${item.track_count} треков</div></button>`).join('')}</div>`:'<div class="empty">Ничего не найдено.</div>';results.querySelectorAll('.federation-collection').forEach(button=>button.onclick=()=>{query.value=button.dataset.name;kind.value='tracks';federationPage=0;load();});};
  root.querySelectorAll('.federation-nodes button').forEach(button=>button.onclick=()=>{federationNode=button.dataset.node;federationPage=0;syncBrowserRoute();loadFederationBrowser();});query.oninput=()=>{searchQuery=query.value.trim();federationPage=0;clearTimeout(timer);timer=setTimeout(()=>{syncBrowserRoute('replace');load();},180);};kind.onchange=()=>{federationKind=kind.value;federationPage=0;syncBrowserRoute('replace');load();};load();
  root.querySelector('[data-provider="openvk"]').onclick=()=>{searchProvider='openvk';localStorage.setItem('music-search-provider',searchProvider);loadFederationBrowser();};
  const playAll=async shuffle=>{const button=shuffle?root.querySelector('.federation-shuffle-all'):root.querySelector('.federation-play-all'),label=button.textContent;button.disabled=true;button.textContent='Собираем очередь…';try{const data=await api(`/api/v1/federation/search?q=${encodeURIComponent(query.value.trim())}&node_id=${encodeURIComponent(federationNode)}&queue=1&limit=10000`);playbackFailures.clear();queue=shuffle?[...data.items].sort(()=>Math.random()-.5):data.items;if(queue.length){shuffleEnabled=shuffle;document.querySelector('#shuffle').classList.toggle('active',shuffle);playTrack(0);}}finally{button.disabled=false;button.textContent=label;}};root.querySelector('.federation-play-all')?.addEventListener('click',()=>playAll(false));root.querySelector('.federation-shuffle-all')?.addEventListener('click',()=>playAll(true));
}

async function loadOpenVkBrowser(){
  currentQueueRequest='';const root=document.querySelector('#catalog-content');root.innerHTML=`<section class="federation-browser"><div class="federation-node-list search-provider-list"><button class="secondary" data-provider="federation">Другие серверы</button><button class="secondary active" data-provider="openvk">OpenVK</button></div><div class="federation-search-tools"><div class="search-box">⌕<input class="openvk-query" type="search" placeholder="Песня или исполнитель"></div></div><div class="settings-hint">Найденные треки добавляются в локальную библиотеку и после импорта больше не зависят от OpenVK.</div><div class="openvk-results"></div></section>`;
  root.querySelector('[data-provider="federation"]').onclick=()=>{searchProvider='federation';localStorage.setItem('music-search-provider',searchProvider);loadFederationBrowser();};
  const query=root.querySelector('.openvk-query'),results=root.querySelector('.openvk-results');query.value=searchQuery;let timer;
  const load=async()=>{const q=query.value.trim();if(q.length<2){results.innerHTML='<div class="empty">Введите хотя бы два символа.</div>';return;}results.innerHTML='<div class="empty">Ищем в OpenVK…</div>';try{const data=await api(`/api/v1/openvk/search?q=${encodeURIComponent(q)}&limit=50`);renderOpenVkTracks(results,data.items);}catch(error){results.innerHTML=`<div class="empty">${escapeHtml(error.message)}</div>`;}};
  query.oninput=()=>{searchQuery=query.value.trim();clearTimeout(timer);timer=setTimeout(()=>{syncBrowserRoute('replace');load();},250);};load();
}

function renderOpenVkTracks(root,items){
  root.innerHTML=items.length?`<div class="tracks">${items.map(track=>`<article class="track openvk-track" data-source="${escapeHtml(track.source_id)}"><button class="play artwork no-cover" title="Предпрослушать"><span>▶</span></button><div><div class="title">${escapeHtml(track.title)}</div><div class="meta">${escapeHtml(track.artist)}${track.album?` · ${escapeHtml(track.album)}`:''} · OpenVK</div></div><button class="secondary openvk-import" ${track.local_track_id?'disabled':''}>${track.local_track_id?'Добавлено':'Добавить'}</button><div class="muted">${duration(track.duration_seconds)}</div><span></span></article>`).join('')}</div>`:'<div class="empty">Ничего не найдено.</div>';
  root.querySelectorAll('.openvk-track .play').forEach((button,index)=>button.onclick=()=>{const source=items[index];playbackFailures.clear();queue=[{...source,id:`openvk:${source.source_id}`,external_preview:true,stream_url:`/api/v1/openvk/stream?source_id=${encodeURIComponent(source.source_id)}`,cover_url:null,liked:false,stream_available:true}];shuffleEnabled=false;document.querySelector('#shuffle').classList.remove('active');playTrack(0);});
  root.querySelectorAll('.openvk-import:not([disabled])').forEach(button=>button.onclick=async()=>{const row=button.closest('.openvk-track'),label=button.textContent;button.disabled=true;button.textContent='Скачиваем…';try{const result=await api('/api/v1/openvk/import',{method:'POST',body:JSON.stringify({source_id:row.dataset.source})});if(result.track_id){button.textContent='Добавлено';return;}button.textContent='Обрабатываем…';const trackId=await waitForOpenVkUpload(result.upload_id);button.textContent=trackId?'Добавлено':'В очереди';}catch(error){button.disabled=false;button.textContent=label;alert(error.message);}});
}

async function waitForOpenVkUpload(uploadId){
  for(let attempt=0;attempt<60;attempt++){await new Promise(resolve=>setTimeout(resolve,1500));const state=await api(`/api/v1/uploads/${uploadId}`);if(state.status==='ready'||state.status==='duplicate')return state.track_id;if(state.status==='failed')throw new Error(state.error||'Не удалось обработать трек');}
  return null;
}

function renderFederationTracks(root,items){const holder=document.querySelector('#catalog-content'),old=holder.querySelector('#tracks');old?.remove();const container=document.createElement('div');container.id='tracks';container.className='tracks';root.replaceChildren(container);displayedTracks=items;container.innerHTML=items.length?items.map(track=>`<article class="track" data-id="${track.id}"><button class="play artwork no-cover"><span>▶</span></button><div><div class="title">${escapeHtml(track.title)}</div><div class="meta">${escapeHtml(track.artist)}${track.album?` · ${escapeHtml(track.album)}`:''} · ${escapeHtml(track.source_label)}</div></div><button class="like ${track.liked?'liked':''}">${track.liked?'♥':'♡'}</button><div class="muted">${duration(track.duration_seconds)}</div><button class="edit-track">•••</button></article>`).join(''):'<div class="empty">Ничего не найдено.</div>';container.querySelectorAll('.play').forEach((button,index)=>button.onclick=()=>prepareRemotePlayback(items[index]));container.querySelectorAll('.like').forEach((button,index)=>button.onclick=async()=>{const track=items[index],next=!track.liked;await api(`/api/v1/federation/like?ref=${encodeURIComponent(track.remote_ref)}`,{method:next?'PUT':'DELETE'});track.liked=next;button.classList.toggle('liked',next);button.textContent=next?'♥':'♡';});container.querySelectorAll('.edit-track').forEach((button,index)=>button.onclick=()=>showRemoteTrack(items[index].remote_ref));}

async function loadRecommendations(){
  const root=document.querySelector('#catalog-content');root.innerHTML='<div class="empty">Собираем подборки…</div>';
  const {sections}=await api('/api/v1/recommendations');
  if(!sections.length){root.innerHTML='<div class="empty">Добавьте музыку и послушайте несколько треков — здесь появятся персональные подборки.</div>';return;}
  root.innerHTML=`<div class="recommendations">${sections.map((section,sectionIndex)=>`<section class="recommendation-section"><div class="recommendation-head"><div><h2>${escapeHtml(section.title)}</h2><small>${escapeHtml(section.subtitle)}</small></div><button class="secondary play-recommendation" data-section="${sectionIndex}">▶ Слушать</button></div><div class="recommendation-row">${section.items.map((track,trackIndex)=>`<button class="recommendation-card" data-section="${sectionIndex}" data-track="${trackIndex}"><div class="recommendation-cover ${track.cover_url?'has-cover':''}" ${track.cover_url?`style="background-image:url('${track.cover_url}')"`:''}><span>▶</span></div><strong>${escapeHtml(track.title)}</strong><small>${escapeHtml(track.artist)}</small></button>`).join('')}</div></section>`).join('')}</div>`;
  const play=(sectionIndex,trackIndex=0)=>{const items=sections[sectionIndex].items;if(!items.length)return;queue=[...items];displayedTracks=items;playTrack(trackIndex);};
  root.querySelectorAll('.play-recommendation').forEach(button=>button.onclick=()=>play(Number(button.dataset.section)));
  root.querySelectorAll('.recommendation-card').forEach(card=>card.onclick=()=>play(Number(card.dataset.section),Number(card.dataset.track)));
  updatePlayingState();if(!playerRestored)restorePlayer();
}

function loadUploadView(){
  const root=document.querySelector('#catalog-content');
  root.innerHTML=`<section class="upload-view"><div class="upload-view-head"><div><strong>Добавить музыку</strong><small>Файлы сохраняются в общей семейной библиотеке</small></div><div class="upload-buttons"><label class="primary upload">＋ Выбрать файлы<input id="files" type="file" accept="audio/*" multiple></label><label class="secondary upload">Выбрать папку<input id="folder" type="file" accept="audio/*" webkitdirectory directory multiple></label></div></div><div class="drop-zone" id="drop-zone"><strong>Перетащите музыку сюда</strong><small>Можно сразу несколько файлов или целую папку</small></div><section class="upload-panel" id="progress"><div class="upload-panel-head"><div><strong id="progress-text">Подготовка…</strong><small id="upload-summary"></small></div><div class="upload-panel-actions"><button class="secondary" id="retry-uploads">Повторить ошибки</button><button class="secondary" id="clear-uploads">Убрать готовые</button></div></div><div class="bar"><span id="progress-bar"></span></div><div class="upload-list" id="upload-list"></div></section></section>`;
  root.querySelector('#files').onchange=event=>{enqueueUploads([...event.target.files]);event.target.value='';};
  root.querySelector('#folder').onchange=event=>{enqueueUploads([...event.target.files]);event.target.value='';};
  root.querySelector('#retry-uploads').onclick=retryFailedUploads;
  root.querySelector('#clear-uploads').onclick=clearFinishedUploads;
  setupUploadDropZone();renderUploadQueue();
}

async function loadRecognition(){
  const root=document.querySelector('#catalog-content'),data=await api('/api/v1/recognition');
  const states=data.states||{},working=(states.queued||0)+(states.processing||0)+(states.retry||0),problems=(states.failed||0)+(states.unmatched||0),review=states.review||0;
  root.innerHTML=`<div class="recognition-head"><div><strong>Распознавание музыки</strong><small>${data.enabled?'Работает в фоне после загрузки':'Сервис отключён в настройках'}</small></div><div class="recognition-head-actions"><button class="secondary" id="recognition-retry-all">Повторить ошибки</button><button class="secondary" id="recognition-scan">Найти файлы без тегов</button></div></div><div class="recognition-summary"><span><strong>${working}</strong> в работе</span><span><strong>${review}</strong> ждут решения</span><span><strong>${problems}</strong> не распознано</span><span><strong>${states.applied||0}</strong> применено</span></div><div class="recognition-bulk"><label><input type="checkbox" id="recognition-select-visible"> Выбрать показанные</label><span id="recognition-selected">Выбрано: 0</span><button class="primary" data-bulk="apply" disabled>Применить варианты</button><button class="secondary" data-bulk="metadata" disabled>Общие метаданные</button><button class="secondary" data-bulk="retry" disabled>Повторить</button><button class="secondary" data-bulk="ignore" disabled>Убрать</button></div><div class="recognition-filters"><button class="active" data-filter="all">Все</button><button data-filter="working">В работе</button><button data-filter="unresolved">Не найдено</button><button data-filter="review">Низкая уверенность</button><button data-filter="cover">Без обложки</button></div><div class="recognition-list">${data.items.length?data.items.map(item=>{
    const state={queued:'Ожидает',processing:'Распознаётся',retry:'Повторим позже',unmatched:'Не найдено',failed:'Ошибка',ignored:'Отклонено',applied:'Распознано'}[item.status]||'Нужно подтверждение';
    const options=item.candidates.map((candidate,index)=>`<option value="${index}">${escapeHtml(candidate.artist)} — ${escapeHtml(candidate.title)}${candidate.album?` · ${escapeHtml(candidate.album)}`:''}${candidate.year?` · ${candidate.year}`:''} · ${Math.round(candidate.confidence*100)}%</option>`).join('');
    return `<article class="recognition-item" data-id="${item.id}" data-status="${item.status}" data-cover="${item.cover_url?'1':'0'}"><input class="recognition-select" type="checkbox" aria-label="Выбрать ${escapeHtml(item.filename)}"><div><strong>${escapeHtml(item.filename)}</strong><small>Сейчас: ${escapeHtml(item.artist)} — ${escapeHtml(item.title)}${item.album?` · ${escapeHtml(item.album)}`:''}${item.year?` · ${item.year}`:''} · ${duration(item.duration_seconds)}</small></div>${item.status==='review'?`<select class="recognition-choice">${options}</select>`:`<div class="recognition-state">${escapeHtml(item.status==='applied'&&!item.cover_url?'Распознано, но обложка не найдена':state)}${item.error?` · ${escapeHtml(item.error)}`:''}</div>`}<div class="recognition-actions">${item.status==='review'?'<button class="primary recognition-apply">Применить</button>':''}${['failed','unmatched','ignored'].includes(item.status)?'<button class="secondary recognition-retry">Повторить</button>':''}<button class="secondary recognition-manual">Ввести вручную</button>${item.status!=='applied'?'<button class="secondary recognition-ignore">Убрать</button>':''}</div></article>`;
  }).join(''):'<div class="empty">Треков, требующих внимания, нет.</div>'}</div>`;
  root.querySelector('#recognition-scan').onclick=async()=>{await api('/api/v1/recognition/scan',{method:'POST',body:'{}'});setTimeout(loadRecognition,700);};
  root.querySelector('#recognition-retry-all').onclick=async()=>{const result=await api('/api/v1/recognition/retry-all',{method:'POST',body:'{}'});alert(`Поставлено в очередь: ${result.queued}`);loadRecognition();};
  const updateSelection=()=>{const selected=[...root.querySelectorAll('.recognition-select:checked')];root.querySelector('#recognition-selected').textContent=`Выбрано: ${selected.length}`;root.querySelectorAll('[data-bulk]').forEach(button=>button.disabled=!selected.length);};
  root.querySelectorAll('.recognition-select').forEach(box=>box.onchange=updateSelection);
  root.querySelector('#recognition-select-visible').onchange=event=>{root.querySelectorAll('.recognition-item:not([hidden]) .recognition-select').forEach(box=>box.checked=event.target.checked);updateSelection();};
  root.querySelectorAll('.recognition-filters button').forEach(button=>button.onclick=()=>{root.querySelectorAll('.recognition-filters button').forEach(item=>item.classList.toggle('active',item===button));root.querySelectorAll('.recognition-item').forEach(row=>{const filter=button.dataset.filter,status=row.dataset.status;row.hidden=filter==='working'?!['queued','processing','retry'].includes(status):filter==='unresolved'?!['unmatched','failed','ignored'].includes(status):filter==='review'?status!=='review':filter==='cover'?row.dataset.cover==='1':false;});root.querySelector('#recognition-select-visible').checked=false;});
  const selectedIds=()=>[...root.querySelectorAll('.recognition-select:checked')].map(box=>Number(box.closest('.recognition-item').dataset.id));
  root.querySelectorAll('[data-bulk]').forEach(button=>button.onclick=async()=>{const ids=selectedIds(),action=button.dataset.bulk;if(action==='metadata')return bulkRecognitionMetadata(ids);if(!confirm(`${action==='apply'?'Применить первые предложенные варианты':action==='retry'?'Повторить распознавание': 'Убрать из списка'} для ${ids.length} треков?`))return;const result=await api('/api/v1/recognition/bulk',{method:'POST',body:JSON.stringify({ids,action})});alert(`Обработано: ${result.updated}${result.skipped?` · пропущено: ${result.skipped}`:''}`);loadRecognition();});
  root.querySelectorAll('.recognition-item').forEach((row,index)=>{const id=row.dataset.id,choice=row.querySelector('.recognition-choice'),item=data.items[index];const call=async(action,body={})=>{await api(`/api/v1/recognition/${id}/${action}`,{method:'POST',body:JSON.stringify(body)});await loadRecognition();};row.querySelector('.recognition-apply')?.addEventListener('click',()=>call('apply',{candidate:Number(choice.value)}));row.querySelector('.recognition-ignore')?.addEventListener('click',()=>call('ignore'));row.querySelector('.recognition-retry')?.addEventListener('click',()=>call('retry'));row.querySelector('.recognition-manual')?.addEventListener('click',()=>manualRecognition(item,call));});
}

function bulkRecognitionMetadata(ids){
  const dialog=document.createElement('dialog');dialog.innerHTML=`<form class="edit-form"><div class="dialog-title">Общие метаданные · ${ids.length} треков</div><small class="settings-hint">Заполненные поля заменят значения у всех выбранных треков. Пустые останутся без изменений.</small><label>Исполнитель<input name="artist"></label><label>Альбом<input name="album"></label><div class="form-row"><label>Жанр<input name="genre"></label><label>Год<input name="year" type="number" min="1000" max="9999"></label></div><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary bulk-cancel">Отмена</button><button class="primary">Применить</button></div></form>`;document.body.append(dialog);dialog.showModal();dialog.querySelector('.bulk-cancel').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());dialog.querySelector('form').onsubmit=async event=>{event.preventDefault();const error=event.currentTarget.querySelector('.error'),fields=Object.fromEntries(new FormData(event.currentTarget));try{const result=await api('/api/v1/recognition/bulk',{method:'POST',body:JSON.stringify({ids,action:'metadata',fields})});dialog.close();alert(`Обновлено: ${result.updated}`);loadRecognition();}catch(problem){error.textContent=problem.message;}};
}

function manualRecognition(item,save){
  const dialog=document.createElement('dialog');dialog.innerHTML=`<form class="edit-form"><div class="dialog-title">Заполнить метаданные</div><label>Название<input name="title" value="${escapeHtml(item.title)}" required></label><label>Исполнитель<input name="artist" value="${escapeHtml(item.artist==='Неизвестный исполнитель'?'':item.artist)}" required></label><label>Альбом<input name="album" value="${escapeHtml(item.album||'')}"></label><div class="form-row"><label>Жанр<input name="genre" value="${escapeHtml(item.genre||'')}"></label><label>Год<input name="year" type="number" min="1000" max="9999" value="${item.year||''}"></label></div><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary manual-cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;document.body.append(dialog);dialog.showModal();dialog.querySelector('.manual-cancel').onclick=()=>dialog.close();dialog.querySelector('form').onsubmit=async event=>{event.preventDefault();const error=event.currentTarget.querySelector('.error');try{await save('manual',Object.fromEntries(new FormData(event.currentTarget)));dialog.close();}catch(problem){error.textContent=problem.message;}};dialog.addEventListener('close',()=>dialog.remove());
}

function renderActiveFilter() {
  const target=document.querySelector('#active-filter');
  const value=activePlaylist ? `Плейлист: ${activePlaylist.title}` : activeAlbum ? `Альбом: ${activeAlbum}` : activeArtist ? `Исполнитель: ${activeArtist}` : '';
  target.innerHTML=value ? `<button id="clear-filter">${escapeHtml(value)} ×</button>${activePlaylist?'<button id="manage-playlist" class="secondary">Настроить</button>':''}${activeAlbum&&sessionUser?.is_admin?'<button id="manage-album" class="secondary">Оформить альбом</button>':''}` : '';
  if(value) document.querySelector('#clear-filter').onclick=()=>{activeArtist='';activeArtistId=0;activeAlbum='';activePlaylist=null;switchView('tracks');};
  if(activePlaylist)document.querySelector('#manage-playlist').onclick=async()=>{const title=prompt('Новое название плейлиста. Пустое значение удалит плейлист.',activePlaylist.title);if(title===null)return;if(!title.trim()){if(confirm(`Удалить плейлист «${activePlaylist.title}»?`)){await api(`/api/v1/playlists/${activePlaylist.id}`,{method:'DELETE'});activePlaylist=null;switchView('playlists');}}else{await api(`/api/v1/playlists/${activePlaylist.id}`,{method:'PATCH',body:JSON.stringify({title})});activePlaylist.title=title.trim();renderActiveFilter();}};
  if(activeAlbum&&sessionUser?.is_admin)document.querySelector('#manage-album').onclick=async()=>{if(!displayedTracks.length)return;const card=activeAlbumId?await api(`/api/v1/albums/${activeAlbumId}`):null;editExistingAlbum(displayedTracks,card);};
}

function renderConnectRemoteState(){
  if(!connectRemoteActive())return;
  const track=connectRemoteTrack,title=document.querySelector('#now-title'),artist=document.querySelector('#now-artist'),cover=document.querySelector('#now-cover');
  if(title)title.textContent=track?.title||'Воспроизведение на другом устройстве';
  if(artist)artist.textContent=track?.artist||'Family Music Connect';
  if(cover){cover.style.backgroundImage=track?.cover_url?`url("${track.cover_url}")`:'';cover.textContent=track?.cover_url?'':'♫';}
  document.querySelector('#player-bar')?.classList.add('active');
  updatePlayerLike(track);
  const base=Number(connectState?.position_seconds||0),total=Number(connectState?.duration_seconds||track?.duration_seconds||0),elapsed=Math.min(total||Infinity,base+(connectPositionAdvances(connectState)?Math.max(0,Date.now()-connectStateReceivedAt)/1000:0)),seek=document.querySelector('#seek');
  if(seek)seek.value=String(total>0?Math.min(1000,Math.round(elapsed/total*1000)):0);
  const elapsedNode=document.querySelector('#elapsed'),totalNode=document.querySelector('#total');if(elapsedNode)elapsedNode.textContent=duration(elapsed);if(totalNode)totalNode.textContent=duration(total);
}

function applyConnectState(state){
  const remoteBefore=connectRemoteActive();
  connectStateReceivedAt=Date.now();updateConnectIndicator(state);if(!connectRemoteActive()){connectRemoteTrack=null;connectRemoteTrackId='';if(remoteBefore)renderLocalPlaybackState();return;}
  if(!handlingConnectCommand)cancelMediaPreparation();
  const toggle=document.querySelector('#toggle');if(toggle){toggle.textContent=state?.playing?'❚❚':'▶';toggle.title=state?.playing?'Пауза':'Воспроизвести';}
  document.querySelector('#shuffle')?.classList.toggle('active',Boolean(state?.shuffle));
  const repeat=document.querySelector('#repeat');if(repeat){repeat.classList.toggle('active',state?.repeat_mode!=='off');repeat.textContent=state?.repeat_mode==='one'?'↻1':'↻';}
  const trackId=String(state?.track_id||'');
  if(!trackId){connectRemoteTrack=null;connectRemoteTrackId='';renderConnectRemoteState();return;}
  if(trackId===connectRemoteTrackId){renderConnectRemoteState();return;}
  connectRemoteTrackId=trackId;connectRemoteTrack=queue.find(track=>track.id===trackId)||displayedTracks.find(track=>track.id===trackId)||null;renderConnectRemoteState();
  if(!connectRemoteTrack)api('/api/v1/tracks/resolve',{method:'POST',body:JSON.stringify({ids:[trackId]})}).then(data=>{if(connectRemoteActive()&&connectRemoteTrackId===trackId){connectRemoteTrack=data.items?.[0]||null;renderConnectRemoteState();}}).catch(()=>{});
}

function renderLocalPlaybackState(){
  const player=document.querySelector('#player'),track=queue[currentIndex];if(!player||!track)return;
  const title=document.querySelector('#now-title'),artist=document.querySelector('#now-artist'),cover=document.querySelector('#now-cover'),seek=document.querySelector('#seek');
  if(title)title.textContent=track.title;if(artist)artist.textContent=track.artist||'Неизвестный исполнитель';
  if(cover){cover.style.backgroundImage=track.cover_url?`url("${track.cover_url}")`:'';cover.textContent=track.cover_url?'':'♫';}
  if(seek)seek.value=String(player.duration>0?Math.min(1000,Math.round(player.currentTime/player.duration*1000)):0);
  const elapsed=document.querySelector('#elapsed'),total=document.querySelector('#total'),toggle=document.querySelector('#toggle');
  if(elapsed)elapsed.textContent=duration(player.currentTime);if(total)total.textContent=duration(player.duration);if(toggle){toggle.textContent=player.paused?'▶':'❚❚';toggle.title=player.paused?'Воспроизвести':'Пауза';}
  document.querySelector('#shuffle')?.classList.toggle('active',shuffleEnabled);
  const repeat=document.querySelector('#repeat');if(repeat){repeat.classList.toggle('active',repeatMode!=='off');repeat.textContent=repeatMode==='one'?'↻1':'↻';}
  updatePlayerLike(track);updatePlayingState();
}

async function handleConnectCommand(command){
  const player=document.querySelector('#player'),payload=command.payload||{};
  if(command.action==='deactivate'){cancelMediaPreparation();player?.pause();return{success:true,result:{state:connectPlaybackState()}};}
  if(command.action==='activate'){
    try{
      if(payload.position_seconds!=null){const position=Math.max(0,Math.min(player.duration||Infinity,Number(payload.position_seconds)||0));player.currentTime=position;await waitForPlayback(()=>!player.seeking&&Math.abs(player.currentTime-position)<1);}
      if(payload.playing)await player.play();else player.pause();
      return{success:true,result:{state:connectPlaybackState()}};
    }catch(error){player.pause();throw error;}finally{connectPreparing=false;}
  }
  if(command.action==='transfer'){
    if(!payload.track_id||!Array.isArray(payload.queue))return{success:false,result:{error:'Пустая очередь'}};
    const resolved=(await api('/api/v1/tracks/resolve',{method:'POST',body:JSON.stringify({ids:payload.queue})})).items||[];
    const byId=new Map(resolved.map(track=>[track.id,track]));queue=payload.queue.map(id=>byId.get(id)).filter(Boolean);
    const index=queue.findIndex(track=>track.id===payload.track_id);if(index<0)return{success:false,result:{error:'Текущий трек недоступен'}};
    shuffleEnabled=Boolean(payload.shuffle);repeatMode=['off','all','one'].includes(payload.repeat_mode)?payload.repeat_mode:'off';
    handlingConnectCommand=true;connectPreparing=true;
    player.preload='auto';
    const preparation=++connectPreparationGeneration;
    setTimeout(()=>{if(connectPreparing&&preparation===connectPreparationGeneration){connectPreparing=false;connectPreparationGeneration++;cancelMediaPreparation();player.pause();}},35000);
    try{
      if(!await playTrack(index,false,false,{connect:true}))throw new Error('Не удалось подготовить трек');
      if(shuffleEnabled)shuffleNavigator.restore(queue.map(track=>track.id),payload.track_id,payload);
      await waitForPlayback(()=>player.readyState>=1||Boolean(player.error));
      if(player.error)throw new Error('Не удалось загрузить трек');
      const position=Math.max(0,Math.min(Number(payload.position_seconds)||0,player.duration||Infinity));
      player.currentTime=position;
      await waitForPlayback(()=>!player.seeking&&player.readyState>=3&&Math.abs(player.currentTime-position)<1);
      if(!payload.transfer_prepare&&payload.playing)await player.play();
      if(!payload.transfer_prepare)connectPreparing=false;
      if(payload.volume!=null){const volume=Math.min(1,Math.max(0,Number(payload.volume)||0));localStorage.setItem('music-volume',String(volume));document.querySelector('#volume').value=String(volume);applyWebGain();}
      return{success:true,result:{state:connectPlaybackState()}};
    }catch(error){if(preparation===connectPreparationGeneration){connectPreparing=false;player.pause();}throw error;}finally{handlingConnectCommand=false;}
  }
  if(command.action==='play'){await player.play();return{success:true,result:{state:connectPlaybackState()}};}
  if(command.action==='pause'){cancelMediaPreparation();player.pause();return{success:true,result:{state:connectPlaybackState()}};}
  if(command.action==='next'||command.action==='previous'){
    handlingConnectCommand=true;
    try{if(!await advanceTrack(command.action==='next'?1:-1))throw new Error('Не удалось подготовить трек');await waitForPlayback(()=>player.readyState>=2||Boolean(player.error));if(player.error)throw new Error('Не удалось загрузить трек');return{success:true,result:{state:connectPlaybackState()}};}finally{handlingConnectCommand=false;}
  }
  if(command.action==='seek'){const position=Math.max(0,Math.min(player.duration||Infinity,Number(payload.position_seconds)||0));player.currentTime=position;await waitForPlayback(()=>!player.seeking&&Math.abs(player.currentTime-position)<1);return{success:true,result:{state:connectPlaybackState()}};}
  if(command.action==='set_shuffle'){shuffleEnabled=Boolean(payload.enabled);if(shuffleEnabled)shuffleNavigator.reset(queue.length,currentIndex);else shuffleNavigator.clear();document.querySelector('#shuffle').classList.toggle('active',shuffleEnabled);scheduleStateSave();return{success:true,result:{state:connectPlaybackState()}};}
  if(command.action==='set_repeat'){repeatMode=['off','all','one'].includes(payload.mode)?payload.mode:'off';const repeat=document.querySelector('#repeat');repeat.classList.toggle('active',repeatMode!=='off');repeat.textContent=repeatMode==='one'?'↻1':'↻';scheduleStateSave();return{success:true,result:{state:connectPlaybackState()}};}
  if(command.action==='set_volume'){const volume=Math.min(1,Math.max(0,Number(payload.volume)||0));localStorage.setItem('music-volume',String(volume));document.querySelector('#volume').value=String(volume);applyWebGain();scheduleStateSave();return{success:true,result:{state:connectPlaybackState()}};}
  return{success:false,result:{error:'Команда не поддерживается WEB-клиентом'}};
}

async function setupConnect(){
  if(androidSettingsPortal)return;
  connectClient?.stop();clearInterval(connectUiTimer);connectUiTimer=null;
  const availability=enabled=>{
    const button=document.querySelector('#connect-toggle');if(button)button.hidden=!enabled;
    if(enabled){if(!connectUiTimer)connectUiTimer=setInterval(()=>{renderConnectRemoteState();updateConnectIndicator();},250);updateConnectIndicator();}
    else{if(connectPreparing)cancelMediaPreparation();clearInterval(connectUiTimer);connectUiTimer=null;connectState=null;connectRemoteTrack=null;connectRemoteTrackId='';connectPreparing=false;connectPreparationGeneration++;renderLocalPlaybackState();}
  };
  connectClient=new ConnectClient({api,onCommand:handleConnectCommand,onState:applyConnectState,onAvailability:availability,onStatus:()=>updateConnectIndicator()});
  const button=document.querySelector('#connect-toggle');if(button)button.onclick=async()=>{enableWebAudio();await connectClient.setReady();showConnectDevices();};
  try{await connectClient.start();}catch{connectClient.stop();}
}

async function showConnectDevices(){
  const dialog=document.createElement('dialog');dialog.className='connect-dialog';dialog.innerHTML=`<section class="stats-shell"><div class="stats-head"><div><div class="dialog-title">Слушать на…</div><small>Устройства аккаунта в сети</small></div><button class="stats-close" aria-label="Закрыть">×</button></div><div class="connect-devices">Загрузка…</div></section>`;document.body.append(dialog);dialog.showModal();dialog.querySelector('.stats-close').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
  try{const data=await connectClient.devices(),root=dialog.querySelector('.connect-devices'),devices=availableConnectDevices(data.items);connectState=data.state;root.innerHTML=devices.length?devices.map(device=>{const current=device.id===connectState?.active_device_id,here=device.id===connectClient.deviceId;return`<button class="connect-device ${current?'active':''}" data-id="${escapeHtml(device.id)}"><span><strong>${escapeHtml(device.name)}${here?' · это устройство':''}</strong><small>${device.client_type==='android'?'Android':'WEB'} · в сети</small></span><em>${current?'Играет':'›'}</em></button>`;}).join(''):'<div class="stats-empty">Доступных устройств пока нет.</div>';root.querySelectorAll('.connect-device').forEach(button=>button.onclick=async()=>{if(button.dataset.id===connectState?.active_device_id){dialog.close();return;}button.disabled=true;try{const snapshot=connectRemoteActive()?{...connectState}:connectPlaybackState();await connectClient.transfer(button.dataset.id,snapshot);dialog.close();}catch(error){button.disabled=false;alert(error.message);}});}catch(error){dialog.querySelector('.connect-devices').innerHTML=`<div class="error">${escapeHtml(error.message)}</div>`;}
}

function setupListeningTracker(){
  if(androidSettingsPortal)return;
  listeningTracker?.stop();
  listeningPageLifecycle?.abort();listeningPageLifecycle=new AbortController();
  const player=document.querySelector('#player');
  listeningTracker=new ListeningTracker({api,journal:new ListeningJournal(),sample:()=>({trackId:queue[currentIndex]?.id,
    deviceId:connectClient?.deviceId,positionSeconds:player.currentTime,rate:player.playbackRate,
    executing:!connectRemoteActive()&&!connectPreparing&&!webMediaPreparing&&!queue[currentIndex]?.external_preview,
    playing:!player.paused&&!player.ended&&!player.seeking&&player.readyState>=3})});
  const tracker=listeningTracker;
  for(const event of ['seeking','seeked','waiting','stalled','pause','playing','ratechange','emptied'])player.addEventListener(event,()=>tracker.interrupt());
  player.addEventListener('ended',()=>tracker.finish());
  document.querySelector('#logout').addEventListener('click',()=>tracker.stop({revoke:true}),{capture:true});
  window.addEventListener('pagehide',()=>tracker.suspend(),{signal:listeningPageLifecycle.signal});
  window.addEventListener('pageshow',event=>{if(event.persisted&&listeningTracker===tracker)tracker.resume();},{signal:listeningPageLifecycle.signal});
  tracker.start();
}

function setupPlayer() {
  expandedPlayer = setupExpandedPlayer({root:document.querySelector('#player-bar'),cover:document.querySelector('#now-cover'),shell:document.querySelector('.shell'),queuePanel:document.querySelector('#queue-panel')});
  const player=document.querySelector('#player'), toggle=document.querySelector('#toggle'), seek=document.querySelector('#seek'), volume=document.querySelector('#volume');
  mediaPlaybackClient=new MediaPlaybackClient({api,codecs:browserPlaybackCodecs(player)});
  const savedVolume=Number(localStorage.getItem('music-volume') ?? 0.8);player.volume=savedVolume;volume.value=savedVolume;
  const normalization=document.querySelector('#normalization');normalization.classList.toggle('active',localStorage.getItem('music-normalization')==='1');
  normalization.onclick=()=>{const enabled=localStorage.getItem('music-normalization')!=='1';localStorage.setItem('music-normalization',enabled?'1':'0');normalization.classList.toggle('active',enabled);enableWebAudio();};
  toggle.onclick=()=>{ enableWebAudio();if(connectRemoteActive())return connectClient.command(connectState?.playing?'pause':'play').catch(error=>alert(error.message));if(currentIndex<0&&queue.length) return playTrack(0);toggleLocalPlayback(); };
  document.querySelector('#previous').onclick=()=>connectRemoteActive()?connectClient.command('previous').catch(error=>alert(error.message)):advanceTrack(-1);
  document.querySelector('#next').onclick=()=>connectRemoteActive()?connectClient.command('next').catch(error=>alert(error.message)):advanceTrack(1);
  document.querySelector('#shuffle').onclick=()=>{const next=!(connectRemoteActive()?connectState?.shuffle:shuffleEnabled);if(connectRemoteActive())return connectClient.command('set_shuffle',{enabled:next}).catch(error=>alert(error.message));shuffleEnabled=next;if(shuffleEnabled)shuffleNavigator.reset(queue.length,currentIndex);else shuffleNavigator.clear();document.querySelector('#shuffle').classList.toggle('active',shuffleEnabled);scheduleAudioPrefetch();scheduleStateSave();};
  document.querySelector('#repeat').onclick=()=>{const current=connectRemoteActive()?connectState?.repeat_mode:repeatMode;const next=current==='off'?'all':current==='all'?'one':'off';if(connectRemoteActive())return connectClient.command('set_repeat',{mode:next}).catch(error=>alert(error.message));repeatMode=next;const button=document.querySelector('#repeat');button.classList.toggle('active',repeatMode!=='off');button.textContent=repeatMode==='one'?'↻1':'↻';button.title={off:'Повтор выключен',all:'Повтор очереди',one:'Повтор трека'}[repeatMode];scheduleStateSave();};
  player.onplay=()=>{ toggle.textContent='❚❚'; toggle.title='Пауза'; if('mediaSession' in navigator)navigator.mediaSession.playbackState='playing'; updatePlayingState();scheduleAudioPrefetch();scheduleStateSave(); };
  player.onpause=()=>{ if(!webMediaPreparing){toggle.textContent='▶';toggle.title='Воспроизвести';}if('mediaSession' in navigator)navigator.mediaSession.playbackState='paused'; updatePlayingState();cancelAudioPrefetch();scheduleStateSave(); };
  for(const event of ['playing','waiting','stalled','seeking','seeked'])player.addEventListener(event,scheduleStateSave);
  player.onended=()=>{if(webMediaPreparing)return;playbackFailures.delete(queue[currentIndex]?.id);if(repeatMode==='one')playTrack(currentIndex);else advanceTrack(1,true);};
  player.onerror=()=>handleWebMediaError(player);
  clearInterval(webStallTimer);webStallGuard.reset();
  webStallTimer=setInterval(()=>checkWebMediaStall(),1000);
  player.ontimeupdate=()=>{ if(connectRemoteActive()||!player.duration)return; seek.value=String(Math.round(player.currentTime/player.duration*1000)); document.querySelector('#elapsed').textContent=duration(player.currentTime);if(Date.now()-lastPositionSave>3000){lastPositionSave=Date.now();if(!queue[currentIndex]?.external_preview)localStorage.setItem('music-position',String(player.currentTime));updateMediaPosition();scheduleStateSave();} };
  player.onloadedmetadata=()=>{ if(!connectRemoteActive())document.querySelector('#total').textContent=duration(player.duration); };
  seek.oninput=()=>{const position=Number(seek.value)/1000*(connectRemoteActive()?Number(connectState?.duration_seconds||0):player.duration);if(connectRemoteActive())connectClient.command('seek',{position_seconds:position}).catch(()=>{});else if(player.duration)player.currentTime=position;};
  volume.oninput=()=>{localStorage.setItem('music-volume',volume.value);if(connectRemoteActive())connectClient.command('set_volume',{volume:Number(volume.value)}).catch(()=>{});else if(audioGain)applyWebGain();else player.volume=Number(volume.value);};
  setupMediaSession();
}

function handleWebMediaError(player){
  const failed=queue[currentIndex];if(!failed||webMediaPreparing||connectPreparing||connectRemoteActive())return;
  if(tryCompatibleSource(failed,player))return;
  const key=audioCacheKey(failed),cached=audioCache.get(key),decision=audioRecoveryDecision({usingCache:Boolean(activeBlobUrl),cachedCopy:Boolean(cached),attempted:blobFallbackTrackId===failed.id});
  if(decision!=='skip'){
    blobFallbackTrackId=failed.id;
    if(decision==='cache'){activeBlobUrl=cached;player.src=cached;}
    else{activeBlobUrl='';player.src=streamUrl(failed);audioCache.delete(key);}
    safePlay(player);return;
  }
  playbackFailures.add(failed.id);clearTimeout(playbackErrorTimer);
  playbackErrorTimer=setTimeout(()=>{if(queue[currentIndex]?.id===failed.id&&!webMediaPreparing&&!connectPreparing&&!connectRemoteActive())advanceTrack(1,true);},250);
}

function checkWebMediaStall(now=Date.now()){
  const player=document.querySelector('#player'),track=queue[currentIndex];
  const stuck=webStallGuard.check({key:track?.id+'\n'+player?.getAttribute('src'),position:Number(player?.currentTime)||0,
    active:Boolean(track?.remote&&!activeBlobUrl&&!player?.paused&&!player?.ended&&!player?.seeking&&!webMediaPreparing&&!connectPreparing&&!connectRemoteActive()),waiting:player?.readyState<3},now);
  if(!stuck)return;
  setMediaStatus('Удалённый источник не отвечает');player.pause();handleWebMediaError(player);
}

function advanceTrack(direction,automatic=false){
  if(!queue.length)return;
  const playable=(track,index)=>index!==currentIndex&&track.stream_available!==false&&!playbackFailures.has(track.id);
  if(shuffleEnabled&&queue.length>1){const available=index=>playable(queue[index],index),wrap=repeatMode==='all'||!automatic,index=direction<0?shuffleNavigator.previous(queue.length,currentIndex,available):shuffleNavigator.next(queue.length,currentIndex,available,wrap);if(index>=0)return playTrack(index,true);return;}
  const wrap=repeatMode==='all'||!automatic,index=nextPlayableIndex(queue.length,currentIndex,direction,value=>playable(queue[value],value),wrap);
  if(index>=0)return playTrack(index);
}

const streamUrl=track=>selectedMedia(track)?.stream_url||(track.external_preview||track.remote?track.stream_url:`/api/v1/tracks/${track.id}/stream`);
function tryCompatibleSource(track,player){
  const selection=selectedMedia(track);
  if(track.remote||track.external_preview||![3,4].includes(player.error?.code)||!selection?.codec||selection.codec==='aac')return false;
  if(!mediaPlaybackClient.rejectCodec(track.id,selection.codec))return false;
  const position=Math.max(0,Number(player.currentTime)||0);
  audioCache.delete(selection.cache_key);mediaSelections.delete(track.id);
  playTrack(currentIndex,true,true,{position});
  return true;
}
function toggleLocalPlayback(){
  const player=document.querySelector('#player');
  if(connectPreparing)return;
  if(webMediaPreparing){if(!webMediaPlayIntent){webMediaPlayIntent=true;document.querySelector('#toggle').textContent='❚❚';document.querySelector('#toggle').title='Отменить запуск';return;}cancelMediaPreparation();player.pause();document.querySelector('#toggle').textContent='▶';return;}
  if(!player.getAttribute('src')&&currentIndex>=0)return playTrack(currentIndex,true,true,{retry:true});
  return player.paused?safePlay(player):player.pause();
}
function safePlay(player){const attempt=player.play();if(attempt?.catch)attempt.catch(error=>{if(error?.name!=='AbortError')console.warn('Не удалось запустить воспроизведение',error);});return attempt;}
function cancelAudioPrefetch(){clearTimeout(preloadTimer);preloadTimer=null;preloadAbort?.abort();preloadAbort=null;}
function upcomingTracks(){
  if(currentIndex<0||queue.length<2)return [];
  const playable=index=>index!==currentIndex&&queue[index].stream_available!==false&&!playbackFailures.has(queue[index].id);
  if(shuffleEnabled)return shuffleNavigator.peekUpcoming(queue.length,currentIndex,playable,2,false).map(index=>queue[index]);
  const result=[];
  for(let step=1;step<queue.length&&result.length<2;step++){const candidate=currentIndex+step;if(candidate>=queue.length&&repeatMode!=='all')break;const index=candidate%queue.length;if(playable(index))result.push(queue[index]);}
  return result;
}
function scheduleAudioPrefetch(){
  cancelAudioPrefetch();
  if(queue[currentIndex]?.external_preview)return;
  if(navigator.connection?.saveData||/^(slow-2g|2g)$/.test(navigator.connection?.effectiveType||''))return;
  preloadTimer=setTimeout(async()=>{
    const player=document.querySelector('#player');if(!player||player.paused||currentIndex<0)return;
    const controller=new AbortController();preloadAbort=controller;
    const next=upcomingTracks();
    const tracks=[next[0],queue[currentIndex],next[1]];
    for(const track of tracks){
      if(controller.signal.aborted||player.paused)break;
      if(!track||track.stream_available===false||audioCache.get(audioCacheKey(track)))continue;
      try{
        // The current file stays pinned even if a derivative finishes meanwhile.
        const selection=selectedMedia(track)||await mediaPlaybackClient.resolve(track,{signal:controller.signal,waitForReady:false});
        if(!selection||controller.signal.aborted)continue;
        rememberMediaSelection(track,selection);
        await audioCache.load(selection.cache_key,selection.stream_url,controller.signal);
      }catch(error){if(error?.name!=='AbortError')console.debug('Предзагрузка аудио пропущена',error);}
    }
    if(preloadAbort===controller)preloadAbort=null;
  },1200);
}

function rememberMediaSelection(track,selection){mediaSelections.set(track.id,selection);if(mediaSelections.size>512){for(const id of mediaSelections.keys()){if(id!==queue[currentIndex]?.id){mediaSelections.delete(id);break;}}}}
function selectAudioSource(track){if(track.external_preview){activeBlobUrl='';return streamUrl(track);}const key=audioCacheKey(track);activeBlobUrl=audioCache.get(key)||'';audioCache.pin(key);return activeBlobUrl||streamUrl(track);}

function scheduleStateSave(){if(androidSettingsPortal)return;clearTimeout(stateSaveTimer);if(connectPreparing||webMediaPreparing||queue[currentIndex]?.external_preview)return;stateSaveTimer=setTimeout(()=>{if(connectPreparing||webMediaPreparing)return;const state=connectPlaybackState();api('/api/v1/playback-state',{method:'PUT',body:JSON.stringify(state)}).catch(()=>{});if(connectClient?.enabled&&!connectRemoteActive())connectClient.updateState(state).catch(()=>{});},500);}

async function playTrack(index,shuffleNavigation=false,playNow=true,options={}) {
  if(androidSettingsPortal&&playNow)location.href='familymusic-settings:preview';
  if(!queue.length || index<0||index>=queue.length||connectPreparing&&!options.connect) return false;
  if(connectRemoteActive()&&!handlingConnectCommand){if(!options.restore)connectClient.transfer(connectClient.deviceId,{...connectPlaybackState(index),playing:true}).catch(error=>alert(error.message));return false;}
  currentIndex=index;
  const track=queue[index], player=document.querySelector('#player');
  if(shuffleEnabled&&!shuffleNavigation)shuffleNavigator.reset(queue.length,index);
  if(track.remote&&track.stream_available===false){playbackFailures.add(track.id);return advanceTrack(1,true);}
  const request=mediaRequestGate.begin();webMediaPreparing=true;webMediaPlayIntent=Boolean(playNow);cancelAudioPrefetch();clearTimeout(playbackErrorTimer);
  player.pause();player.removeAttribute('src');player.load();
  setMediaStatus('Подбираем аудиоформат…');
  document.querySelector('#elapsed').textContent='0:00';document.querySelector('#total').textContent=duration(track.duration_seconds);
  document.querySelector('#seek').value='0';document.querySelector('#toggle').textContent=playNow?'❚❚':'▶';document.querySelector('#toggle').title=playNow?'Отменить запуск':'Воспроизвести после подготовки';
  document.querySelector('#now-title').textContent=track.title;
  document.querySelector('#now-artist').textContent=track.artist || 'Неизвестный исполнитель';
  const cover=document.querySelector('#now-cover');
  cover.style.backgroundImage=track.cover_url ? `url("${track.cover_url}")` : '';
  cover.textContent=track.cover_url ? '' : '♫';
  updatePlayerLike(track);
  document.querySelector('#player-bar').classList.add('active');
  try{
    const cached=selectedMedia(track);
    const selection=cached&&audioCache.get(cached.cache_key)?cached:await mediaPlaybackClient.resolve(track,{signal:request.signal,retry:Boolean(options.retry),onStatus:state=>{if(request.current()&&state==='preparing')setMediaStatus('Готовим совместимый файл…');}});
    if(!request.current()||queue[currentIndex]?.id!==track.id)return false;
    rememberMediaSelection(track,selection);webMediaPreparing=false;setMediaStatus(mediaPlaybackLabel(selection));
    document.querySelector('#toggle').title=webMediaPlayIntent?'Пауза':'Воспроизвести';
  }catch(error){
    if(!request.current()||error.name==='AbortError')return false;
    webMediaPreparing=false;setMediaStatus(error.message);document.querySelector('#toggle').textContent='▶';return false;
  }
  if(Number(options.position)>0)player.addEventListener('loadedmetadata',()=>{if(request.current()&&options.position<player.duration)player.currentTime=options.position;},{once:true});
  blobFallbackTrackId='';player.src=selectAudioSource(track);audioCache.evict();
  applyWebGain();
  if(!track.external_preview){localStorage.setItem('music-track-id',track.id);localStorage.setItem('music-position',String(Number(options.position)||0));}
  if(!androidSettingsPortal&&!options.restore&&!track.remote&&!track.external_preview)api('/api/v1/history',{method:'POST',body:JSON.stringify({track_id:track.id})}).catch(()=>{});
  scheduleStateSave();
  if(webMediaPlayIntent)safePlay(player);else{player.pause();player.load();}
  scheduleAudioPrefetch();
  updateMediaSession(track);
  renderQueue();
  updatePlayingState();
  return true;
}

async function restorePlayer(){
  if(androidSettingsPortal)return;
  const restoreGeneration=mediaRequestGate.generation;
  playerRestored=true;let state;try{state=await api('/api/v1/playback-state');}catch{}
  if(restoreGeneration!==mediaRequestGate.generation||connectRemoteActive())return;
  const id=state?.track_id||localStorage.getItem('music-track-id');if(!id)return;
  if(state?.queue?.length){let candidates=queue;try{candidates=(await api('/api/v1/tracks/resolve',{method:'POST',body:JSON.stringify({ids:state.queue})})).items;}catch{}if(restoreGeneration!==mediaRequestGate.generation||connectRemoteActive())return;const byId=new Map(candidates.map(track=>[track.id,track]));const restored=state.queue.map(id=>byId.get(id)).filter(Boolean);if(restored.length)queue=restored;}
  shuffleEnabled=Boolean(state?.shuffle);repeatMode=state?.repeat_mode||'off';document.querySelector('#shuffle').classList.toggle('active',shuffleEnabled);const repeat=document.querySelector('#repeat');repeat.classList.toggle('active',repeatMode!=='off');repeat.textContent=repeatMode==='one'?'↻1':'↻';
  const index=queue.findIndex(track=>track.id===id);if(index<0)return;
  if(shuffleEnabled)shuffleNavigator.reset(queue.length,index);
  const position=Number(state?.position_seconds??localStorage.getItem('music-position')??0);
  await playTrack(index,true,false,{position,restore:true});
}

function updatePlayerLike(track){
  const button=document.querySelector('#player-like');if(!button)return;
  button.classList.toggle('liked',Boolean(track?.liked));button.textContent=track?.liked?'♥':'♡';button.disabled=!track||Boolean(track.external_preview);button.title=track?.external_preview?'Сначала добавьте трек':'Мне нравится';
}

async function toggleCurrentLike(){
  const track=connectRemoteActive()?connectRemoteTrack:queue[currentIndex];if(!track)return;
  if(track.external_preview)return alert('Сначала добавьте трек в свою библиотеку.');
  const next=!track.liked;
  try{
    await api(track.remote?`/api/v1/federation/like?ref=${encodeURIComponent(track.remote_ref)}`:`/api/v1/tracks/${track.id}/like`,{method:next?'PUT':'DELETE'});
    queue.filter(item=>item.id===track.id).forEach(item=>item.liked=next);
    displayedTracks.filter(item=>item.id===track.id).forEach(item=>item.liked=next);
    updatePlayerLike(track);
    if(activeView==='liked'&&!next)await loadTracks();
    else document.querySelectorAll(`.track[data-id="${track.id}"] .like`).forEach(button=>{button.classList.toggle('liked',next);button.textContent=next?'♥':'♡';});
  }catch(error){alert(error.message);}
}

function setupMediaSession(){
  if(!('mediaSession' in navigator))return;
  const player=document.querySelector('#player');
  const handlers={
    play:()=>{if(connectRemoteActive())return connectClient.command('play').catch(()=>{});if(connectPreparing)return;if(webMediaPreparing){webMediaPlayIntent=true;return;}return player.getAttribute('src')?safePlay(player):playTrack(currentIndex,true);}, pause:()=>{if(connectRemoteActive())return connectClient.command('pause').catch(()=>{});cancelMediaPreparation();player.pause();}, previoustrack:()=>advanceTrack(-1), nexttrack:()=>advanceTrack(1),
    seekbackward:event=>{player.currentTime=Math.max(0,player.currentTime-(event.seekOffset||10));},
    seekforward:event=>{player.currentTime=Math.min(player.duration||Infinity,player.currentTime+(event.seekOffset||10));},
    seekto:event=>{if(Number.isFinite(event.seekTime))player.currentTime=event.seekTime;}
  };
  Object.entries(handlers).forEach(([action,handler])=>{try{navigator.mediaSession.setActionHandler(action,handler);}catch{}});
}

function updateMediaSession(track){
  if(!('mediaSession' in navigator)||!('MediaMetadata' in window))return;
  navigator.mediaSession.metadata=new MediaMetadata({title:track.title,artist:track.artist||'Неизвестный исполнитель',album:track.album||'Family Music',artwork:track.cover_url?[{src:new URL(track.cover_url,location.origin).href}]:[]});
}

function updateMediaPosition(){
  const player=document.querySelector('#player');
  if(!('mediaSession' in navigator)||!navigator.mediaSession.setPositionState||!Number.isFinite(player.duration)||player.duration<=0)return;
  try{navigator.mediaSession.setPositionState({duration:player.duration,playbackRate:player.playbackRate,position:Math.min(player.currentTime,player.duration)});}catch{}
}

function updatePlayingState() {
  const player=document.querySelector('#player');
  const currentId=queue[currentIndex]?.id;
  document.querySelectorAll('.track').forEach(row=>{
    const active=row.dataset.id===String(currentId);
    row.classList.toggle('playing',active);
    const button=row.querySelector('.play');
    const icon=button.querySelector('span');
    if(icon) icon.textContent=active&&!player.paused ? '❚❚' : '▶';
  });
  renderQueue();
}

function renderQueue(){
  const list=document.querySelector('#queue-list'),count=document.querySelector('#queue-count');
  if(!list||!count)return;
  count.textContent=queue.length?`${queue.length} треков`:'';
  if(!queue.length){list.innerHTML='<div class="queue-empty">Очередь пуста</div>';return;}
  list.innerHTML=queue.map((track,index)=>`<article class="queue-item ${index===currentIndex?'current':''}" data-index="${index}">
    <button class="queue-play" aria-label="Воспроизвести"><span class="queue-cover" ${track.cover_url?`style="background-image:url('${track.cover_url}')"`:''}>${track.cover_url?'':'♫'}</span><span class="queue-text"><strong>${escapeHtml(track.title)}</strong><small>${escapeHtml(track.artist||'Неизвестный исполнитель')}</small></span></button>
    <div class="queue-actions"><button class="queue-up" title="Выше" ${index===0?'disabled':''}>↑</button><button class="queue-down" title="Ниже" ${index===queue.length-1?'disabled':''}>↓</button><button class="queue-remove" title="Убрать">×</button></div></article>`).join('');
  list.querySelectorAll('.queue-play').forEach((button,index)=>button.onclick=()=>playTrack(index));
  list.querySelectorAll('.queue-up').forEach((button,index)=>button.onclick=()=>moveQueueItem(index,index-1));
  list.querySelectorAll('.queue-down').forEach((button,index)=>button.onclick=()=>moveQueueItem(index,index+1));
  list.querySelectorAll('.queue-remove').forEach((button,index)=>button.onclick=()=>removeQueueItem(index));
}

function moveQueueItem(from,to){
  if(to<0||to>=queue.length)return;
  const currentId=queue[currentIndex]?.id;
  const [item]=queue.splice(from,1);queue.splice(to,0,item);
  currentIndex=queue.findIndex(track=>track.id===currentId);
  renderQueue();scheduleStateSave();
}

function removeQueueItem(index){
  const player=document.querySelector('#player'),wasCurrent=index===currentIndex;
  queue.splice(index,1);
  if(!queue.length){cancelMediaPreparation();player.pause();player.removeAttribute('src');currentIndex=-1;document.querySelector('#player-bar').classList.remove('active');}
  else if(wasCurrent){currentIndex=Math.min(index,queue.length-1);playTrack(currentIndex);}
  else if(index<currentIndex)currentIndex--;
  if(shuffleEnabled&&currentIndex>=0)shuffleNavigator.reset(queue.length,currentIndex);renderQueue();updatePlayingState();scheduleAudioPrefetch();scheduleStateSave();
}

function playNext(track){
  const existing=queue.findIndex(item=>item.id===track.id);
  if(existing===currentIndex)return;
  if(existing>=0){queue.splice(existing,1);if(existing<currentIndex)currentIndex--;}
  const position=currentIndex>=0?currentIndex+1:0;
  queue.splice(position,0,track);
  if(shuffleEnabled&&currentIndex>=0)shuffleNavigator.reset(queue.length,currentIndex);renderQueue();scheduleAudioPrefetch();scheduleStateSave();
}

async function loadTracks() {
  if(activePlaylist&&!activePlaylist.title){
    try{const playlists=await api('/api/v1/playlists?limit=200&offset=0'),match=playlists.items.find(item=>item.id===activePlaylist.id);activePlaylist.title=match?.title||'Плейлист';renderActiveFilter();}catch{activePlaylist.title='Плейлист';}
  }
  const params=new URLSearchParams({sort:sortMode,limit:String(pageSize),offset:String(pageIndex*pageSize)});
  if(searchQuery)params.set('q',searchQuery); if(activeArtist)params.set('artist',activeArtist); if(activeAlbum)params.set('album',activeAlbum);
  if(activeView==='liked')params.set('liked','1'); if(activePlaylist)params.set('playlist_id',activePlaylist.id);
  const queueParams=new URLSearchParams(params);queueParams.set('queue','1');queueParams.set('limit','10000');queueParams.set('offset','0');if(activeView==='tracks'){params.set('scope',searchScope);queueParams.set('scope',searchScope);}currentQueueRequest=activeView==='liked'?`/api/v1/favorites?${queueParams}`:activeView==='tracks'?`/api/v1/library?${queueParams}`:`/api/v1/tracks?${queueParams}`;
  const data=activeView==='liked'?await api(`/api/v1/favorites?${params}`):activeView==='tracks'?await api(`/api/v1/library?${params}`):await api(`/api/v1/tracks?${params}`);
  if(activePlaylist&&pageIndex===0){try{const remote=await api(`/api/v1/playlists/${activePlaylist.id}/remote`);data.items.push(...remote.items);data.total=Number(data.total||0)+remote.items.length;}catch{}}
  renderTracks(data.items,searchQuery?'Совпадений не найдено.':'Треки не найдены.');renderPager(data,loadTracks);
}

function remoteReplicaText(track){
  if(track.replica_status==='imported')return 'Трек уже импортирован в локальную библиотеку';
  if(track.replica_status==='ready')return `Оригинал сохранён на этом сервере · ${bytes(track.replica_size_bytes||0)}`;
  if(track.replica_status==='downloading'){
    const percent=track.replica_size_bytes?Math.min(100,Math.round(Number(track.replica_received_bytes||0)*100/Number(track.replica_size_bytes))):0;
    return `Сохранение на сервер · ${percent}%`;
  }
  if(track.replica_status==='queued')return 'Оригинал поставлен в очередь сохранения';
  if(track.replica_status==='retry')return `Origin временно недоступен, повтор будет автоматически${track.replica_error?` · ${track.replica_error}`:''}`;
  return track.liked?'Локальная копия ещё не создана':'После лайка оригинал автоматически сохранится на этом сервере';
}

async function showRemoteTrack(reference){
  const dialog=document.createElement('dialog');dialog.className='stats-dialog remote-track-dialog';dialog.innerHTML='<div class="stats-shell"><div class="stats-head"><div><div class="dialog-title">Удалённый трек</div><small>Загрузка…</small></div><button class="stats-close" aria-label="Закрыть">×</button></div></div>';document.body.append(dialog);dialog.showModal();dialog.querySelector('.stats-close').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
  try{
    const track=await api(`/api/v1/federation/track?ref=${encodeURIComponent(reference)}`),shell=dialog.querySelector('.stats-shell');
    if(track.replica_status==='imported'&&track.local_track_id){const resolved=await api('/api/v1/tracks/resolve',{method:'POST',body:JSON.stringify({ids:[track.local_track_id]})});dialog.close();if(resolved.items?.[0])editTrack(resolved.items[0]);return;}
    const replicaAction=track.liked&&track.replica_status!=='imported'?`<button class="secondary remote-replica">Повторить импорт</button>`:'';
    shell.innerHTML=`<div class="stats-head"><div><div class="dialog-title">${escapeHtml(track.title)}</div><small>${escapeHtml(track.artist)}</small></div><button class="stats-close" aria-label="Закрыть">×</button></div><div class="remote-track-card"><div class="collection-cover">♫</div><div><strong>${escapeHtml(track.album||'Без альбома')}</strong><span>${track.year||'Год не указан'} · ${duration(track.duration_seconds)}</span><span>Источник: ${escapeHtml(track.source_label)}</span><span>${track.sync_error?'Источник временно недоступен':'Метаданные синхронизированы'}</span><span>${escapeHtml(remoteReplicaText(track))}</span><div class="remote-card-actions"><button class="primary remote-play">▶ Слушать</button><button class="secondary remote-like">${track.liked?'♥ В «Мне нравится»':'♡ Нравится'}</button><button class="secondary remote-playlist">＋ В плейлист</button>${replicaAction}</div></div></div><div class="settings-hint">Лайк персональный, а сохранённый оригинал один для всех пользователей домашнего сервера.</div>${track.related.length?`<div class="remote-related"><strong>Связанные треки</strong>${track.related.map(item=>`<button data-ref="${item.remote_ref}"><span>${escapeHtml(item.title)}</span><small>${escapeHtml(item.artist)}${item.album?` · ${escapeHtml(item.album)}`:''}</small></button>`).join('')}</div>`:''}`;
    shell.querySelector('.stats-close').onclick=()=>dialog.close();
    shell.querySelector('.remote-play').onclick=async()=>{await prepareRemotePlayback({...track,cover_url:null});dialog.close();};
    shell.querySelector('.remote-like').onclick=async()=>{const next=!track.liked;try{await api(`/api/v1/federation/like?ref=${encodeURIComponent(track.remote_ref)}`,{method:next?'PUT':'DELETE'});dialog.close();showRemoteTrack(reference);}catch(error){alert(error.message);}};
    shell.querySelector('.remote-replica')?.addEventListener('click',async()=>{try{await api(`/api/v1/federation/replica?ref=${encodeURIComponent(track.remote_ref)}`,{method:'POST',body:'{}'});dialog.close();showRemoteTrack(reference);}catch(error){alert(error.message);}});
    shell.querySelector('.remote-playlist').onclick=async()=>{const {items}=await api('/api/v1/playlists?limit=200');if(!items.length)return alert('Сначала создайте плейлист');const answer=prompt(items.map((item,index)=>`${index+1}. ${item.title}`).join('\n')+'\n\nВведите номер плейлиста');const playlist=items[Number(answer)-1];if(playlist){await api(`/api/v1/playlists/${playlist.id}/remote?ref=${encodeURIComponent(track.remote_ref)}`,{method:'POST',body:'{}'});alert(`Добавлено в «${playlist.title}»`);}};
    shell.querySelectorAll('.remote-related button').forEach(button=>button.onclick=()=>{dialog.close();showRemoteTrack(button.dataset.ref);});
  }catch(error){dialog.querySelector('.stats-head small').textContent=error.message;}
}

async function prepareRemotePlayback(track){
  playbackFailures.clear();
  if(track.stream_available===false)throw new Error(track.availability==='revoked'?'Доверие к исходной ноде отозвано':'Исходная нода сейчас недоступна');
  track.stream_url=`/api/v1/federation/stream?ref=${encodeURIComponent(track.remote_ref)}&quality=original`;queue=[track];playTrack(0);
}

async function loadCollection(){
  currentQueueRequest='';
  const isAlbum=Boolean(activeAlbumId||activeAlbum);
  const params=new URLSearchParams({sort:isAlbum?'album':activeArtistId?'popular':'title',queue:'1',limit:'10000'});if(activeAlbumId)params.set('album_id',activeAlbumId);else{if(activeArtistId)params.set('artist_id',activeArtistId);else if(activeArtist)params.set('artist',activeArtist);if(activeAlbum)params.set('album',activeAlbum);}
  const [trackData,artistCard,albumCard]=await Promise.all([api(`/api/v1/tracks?${params}`),!activeAlbum&&activeArtistId?api(`/api/v1/artists/${activeArtistId}`):Promise.resolve(null),activeAlbumId?api(`/api/v1/albums/${activeAlbumId}`):Promise.resolve(null)]),artistTracks=artistCard?groupArtistTracks(trackData.items):{items:trackData.items,primaryCount:trackData.items.length,featuredCount:0},items=artistTracks.items,seconds=items.reduce((sum,item)=>sum+Number(item.duration_seconds||0),0),cover=albumCard?.image_url||artistCard?.image_url||items.find(item=>item.cover_url)?.cover_url||'';
  if(albumCard){activeAlbum=albumCard.name||activeAlbum;activeArtist=albumCard.artist||activeArtist;}
  if(artistCard)activeArtist=artistCard.name||activeArtist;
  displayedTracks=items;const kind=isAlbum?'Альбом':'Исполнитель',subtitle=isAlbum?`${activeArtist}${items[0]?.year?` · ${items[0].year}`:''}`:`${items.length} ${items.length===1?'трек':'треков'}`,backView=isAlbum?'albums':'artists';
  const cardMeta=artistCard?`${artistCard.album_count} альбомов · ${artistCard.featured_count} feat. · ${artistCard.play_count} просл.`:'';
  const albumGroups=groupArtistAlbums(artistCard?.albums),albumSection=(title,albums)=>albums.length?`<section class="artist-albums-section"><div class="collection-section-head"><h3>${title}</h3></div><div class="artist-albums">${albums.map(album=>{const albumCover=album.image_url||(album.cover_track_id?`/api/v1/tracks/${album.cover_track_id}/cover`:'');return `<button class="artist-album-card" data-id="${album.id||''}" data-album="${escapeHtml(album.name)}"><span class="artist-album-cover" ${albumCover?`style="background-image:url('${albumCover}')"`:''}>${albumCover?'':'♫'}</span><span class="artist-album-name">${escapeHtml(album.name)}</span><small>${artistAlbumMeta(album)}</small></button>`;}).join('')}</div></section>`:'',artistAlbums=albumSection('Альбомы',albumGroups.albums)+albumSection('С участием',albumGroups.appearances);
  const heroClass=artistCard?'artist-hero':albumCard?'album-hero':'';
  const metaLine=albumCard?`<span><button class="collection-artist-link">${escapeHtml(activeArtist)}</button>${albumCard.year?` · ${albumCard.year}`:''} · ${items.length} ${items.length===1?'трек':'треков'} · ${longDuration(seconds)}</span>`:`<span>${escapeHtml(subtitle)} · ${longDuration(seconds)}${cardMeta?` · ${escapeHtml(cardMeta)}`:''}</span>`;
  const header=`<section class="collection-hero ${heroClass}"><button type="button" class="collection-back" aria-label="Назад" title="Назад"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m15 18-6-6 6-6"/></svg></button><div class="collection-cover" ${cover?`style="background-image:url('${cover}')"`:''}>${cover?'':'♫'}</div><div class="collection-info"><small>${kind}</small><h2>${escapeHtml(activeAlbum||activeArtist)}</h2>${metaLine}${albumCard?.bio?`<p class="artist-bio">${escapeHtml(albumCard.bio)}</p>`:''}${artistCard?.bio?`<p class="artist-bio">${escapeHtml(artistCard.bio)}</p>`:''}<div><button class="primary collection-play">▶ Слушать</button><button class="secondary collection-shuffle">Перемешать</button>${activeAlbum&&albumCard?.can_edit?'<button class="secondary collection-edit">✎ Редактировать</button>':artistCard&&sessionUser?.is_admin?'<button class="secondary artist-edit">✎ Карточка</button>':''}</div></div></section>${artistCard?`<div class="collection-section-head"><h3>${artistTracks.primaryCount?'Популярные треки':'С участием исполнителя'}</h3></div>`:albumCard?'<div class="collection-section-head"><h3>Треки</h3></div>':''}`;
  renderTracks(items,'В этой коллекции нет треков.',header);const root=document.querySelector('#catalog-content');
  if(artistCard&&artistTracks.primaryCount&&artistTracks.featuredCount){const tracks=root.querySelector('#tracks'),section=document.createElement('div');section.className='collection-section-head artist-featured-head';section.innerHTML='<h3>С участием исполнителя</h3>';tracks.insertBefore(section,tracks.querySelectorAll('.track')[artistTracks.primaryCount]);}
  if(artistCard&&!artistTracks.featuredCount&&items.length>5){const tracks=root.querySelector('#tracks'),more=document.createElement('button');tracks.classList.add('artist-tracks-collapsed');more.className='secondary artist-show-all';more.textContent=`Все треки · ${items.length}`;more.onclick=()=>{tracks.classList.remove('artist-tracks-collapsed');more.remove();};root.append(more);}
  if(artistAlbums)root.insertAdjacentHTML('beforeend',artistAlbums);
  root.querySelector('.collection-back').onclick=()=>{activeArtist='';activeArtistId=0;activeAlbum='';activeAlbumId=0;switchView(backView);};
  root.querySelector('.collection-play').onclick=()=>{if(!items.length)return;queue=[...items];playTrack(0);};
  root.querySelector('.collection-shuffle').onclick=()=>{if(!items.length)return;queue=[...items].sort(()=>Math.random()-.5);shuffleEnabled=true;document.querySelector('#shuffle').classList.add('active');playTrack(0);};
  if(activeAlbum&&albumCard?.can_edit)root.querySelector('.collection-edit').onclick=()=>editExistingAlbum(items,albumCard);
  if(albumCard)root.querySelector('.collection-artist-link').onclick=()=>setTrackFilter(activeArtist,'',albumCard.artist_id||0,0);
  if(artistCard&&sessionUser?.is_admin)root.querySelector('.artist-edit').onclick=()=>editArtistCard(artistCard);
  root.querySelectorAll('.artist-albums button').forEach(button=>button.onclick=()=>{activeAlbum=button.dataset.album;activeAlbumId=Number(button.dataset.id)||0;activeArtistId=0;syncBrowserRoute();loadCollection();});
}

async function loadHistory(){currentQueueRequest='/api/v1/history?limit=200&offset=0';const data=await api(`/api/v1/history?limit=${pageSize}&offset=${pageIndex*pageSize}`);renderTracks(data.items,'История пока пуста.');renderPager(data,loadHistory);}

function renderPager(data,reload){
  const total=Number(data.total||0),start=total?Number(data.offset||0)+1:0,end=Number(data.offset||0)+(data.items?.length||0),pages=Math.max(1,Math.ceil(total/Number(data.limit||pageSize)));
  const pager=document.createElement('div');pager.className='catalog-pager';pager.innerHTML=`<button class="secondary pager-prev" ${pageIndex<=0?'disabled':''}>‹ Назад</button><span>${start}–${end} из ${total.toLocaleString('ru-RU')} · страница ${pageIndex+1} из ${pages}</span><button class="secondary pager-next" ${data.has_more?'':'disabled'}>Далее ›</button>`;document.querySelector('#catalog-content').append(pager);
  pager.querySelector('.pager-prev').onclick=()=>{if(pageIndex>0){pageIndex--;syncBrowserRoute();reload();scrollTo({top:0,behavior:'smooth'});}};pager.querySelector('.pager-next').onclick=()=>{if(data.has_more){pageIndex++;syncBrowserRoute();reload();scrollTo({top:0,behavior:'smooth'});}};
}

function renderTracks(items,emptyMessage,header=''){
  displayedTracks = items;
  if(!queue.length)queue=[...items];
  const root=document.querySelector('#catalog-content');
  root.innerHTML=header+'<div class="tracks" id="tracks"></div>';
  const container = document.querySelector('#tracks');
  if (!items.length) { container.innerHTML = `<div class="empty">${escapeHtml(emptyMessage)}</div>`; if(!playerRestored)restorePlayer(); return; }
  container.innerHTML = items.map(track => `<article class="track ${track.stream_available===false?'unavailable':''}" data-id="${track.id}"><button class="play artwork ${track.cover_url?'has-cover':'no-cover'}" data-id="${track.id}" ${track.cover_url ? `style="background-image:url('${track.cover_url}')"` : ''} aria-label="Воспроизвести ${escapeHtml(track.title)}" ${track.stream_available===false?'disabled':''}><span>${track.stream_available===false?'!':'▶'}</span></button><div><div class="title">${escapeHtml(track.title)}</div><div class="meta">${escapeHtml(track.artist)}${track.album ? ` · ${escapeHtml(track.album)}` : ''}${track.year ? ` · ${track.year}` : ''}${track.play_count?` · ${track.play_count} просл.`:''}${track.remote?` · ${escapeHtml(track.source_label||'другая нода')}`:''}${track.availability==='offline'?' · временно недоступна':track.availability==='revoked'?' · доступ отозван':''}</div></div><button class="like ${track.liked?'liked':''}" title="Мне нравится">${track.liked?'♥':'♡'}</button><div class="muted">${duration(track.duration_seconds)}</div><button class="edit-track" title="${track.remote?'Открыть карточку':'Редактировать'}">•••</button></article>`).join('');
  container.querySelectorAll('.play').forEach((button,index) => button.onclick = async () => {
    const player=document.querySelector('#player');
    const selected=displayedTracks[index];if(queue[currentIndex]?.id===selected.id)return toggleLocalPlayback();playbackFailures.clear();
    if(currentQueueRequest){try{const data=await api(currentQueueRequest),all=data.items||[],position=all.findIndex(item=>item.id===selected.id);if(position>=0){queue=all;return playTrack(position);}}catch{}}
    queue=[...displayedTracks];playTrack(index);
  });
  container.querySelectorAll('.edit-track').forEach((button,index)=>button.onclick=async()=>{const track=displayedTracks[index];if(track.remote&&activePlaylist){if(confirm(`Убрать «${track.title}» из плейлиста?`)){await api(`/api/v1/playlists/${activePlaylist.id}/remote?ref=${encodeURIComponent(track.remote_ref)}`,{method:'DELETE'});await loadTracks();}return;}track.remote?showRemoteTrack(track.remote_ref):editTrack(track);});
  container.querySelectorAll('.like').forEach((button,index)=>button.onclick=async()=>{const track=displayedTracks[index],next=!track.liked;await api(track.remote?`/api/v1/federation/like?ref=${encodeURIComponent(track.remote_ref)}`:`/api/v1/tracks/${track.id}/like`,{method:next?'PUT':'DELETE'});track.liked=next;queue.filter(item=>item.id===track.id).forEach(item=>item.liked=next);if(queue[currentIndex]?.id===track.id)updatePlayerLike(track);if(activeView==='liked')await loadTracks();else{button.classList.toggle('liked',next);button.textContent=next?'♥':'♡';}});
  updatePlayingState();
  if(!playerRestored)restorePlayer();
}

async function loadPlaylists(){
  const data=await api(`/api/v1/playlists?limit=${pageSize}&offset=${pageIndex*pageSize}`),items=data.items;const root=document.querySelector('#catalog-content');
  root.innerHTML=`<div class="catalog-grid"><button class="catalog-card create-playlist"><div class="catalog-cover">＋</div><div class="catalog-name">Новый плейлист</div><div class="catalog-meta">Создать коллекцию</div></button>${items.map(item=>`<button class="catalog-card playlist-card" data-id="${item.id}" data-title="${escapeHtml(item.title)}"><div class="catalog-cover" ${item.cover_track_id?`style="background-image:url('/api/v1/tracks/${item.cover_track_id}/cover')"`:''}>${item.cover_track_id?'':'♫'}</div><div class="catalog-name">${escapeHtml(item.title)}</div><div class="catalog-meta">${item.track_count} треков</div></button>`).join('')}</div>`;
  root.querySelector('.create-playlist').onclick=async()=>{const title=prompt('Название плейлиста');if(!title)return;await api('/api/v1/playlists',{method:'POST',body:JSON.stringify({title})});loadPlaylists();};
  root.querySelectorAll('.playlist-card').forEach(card=>card.onclick=()=>{activePlaylist={id:card.dataset.id,title:card.dataset.title};activeView='playlist';document.querySelectorAll('.tab').forEach(tab=>tab.classList.remove('active'));syncBrowserRoute();loadCurrentView();});
  renderPager(data,loadPlaylists);
}

async function loadCatalog(view) {
  const data=await api(`/api/v1/catalog?view=${view}&limit=${pageSize}&offset=${pageIndex*pageSize}${searchQuery?`&q=${encodeURIComponent(searchQuery)}`:''}`);
  let items=data.items ?? [];
  const root=document.querySelector('#catalog-content');
  if(!items.length){root.innerHTML='<div class="empty">Ничего не найдено.</div>';return;}
  root.innerHTML=`<div class="catalog-grid">${items.map(item=>`<button class="catalog-card" data-id="${item.id||''}" data-name="${escapeHtml(item.name)}" data-artist="${escapeHtml(item.artist??item.name)}"><div class="catalog-cover" ${(item.image_url||item.cover_track_id)?`style="background-image:url('${item.image_url||`/api/v1/tracks/${item.cover_track_id}/cover`}')"`:''}>${item.image_url||item.cover_track_id?'':'♫'}</div><div class="catalog-name">${escapeHtml(item.name)}</div><div class="catalog-meta">${view==='albums'?`${escapeHtml(item.artist)} · `:''}${item.track_count} ${item.track_count===1?'трек':'треков'}${item.year?` · ${item.year}`:''}</div></button>`).join('')}</div>`;
  root.querySelectorAll('.catalog-card').forEach(card=>card.onclick=()=>setTrackFilter(card.dataset.artist,view==='albums'?card.dataset.name:'',view==='artists'?card.dataset.id:0,view==='albums'?card.dataset.id:0));
  renderPager(data,()=>loadCatalog(view));
}

function editArtistCard(artist){
  const dialog=document.createElement('dialog');dialog.innerHTML=`<form class="edit-form"><div class="dialog-title">Карточка: ${escapeHtml(artist.name)}</div><label>Описание<textarea name="bio" maxlength="5000" rows="7" placeholder="Локальное описание исполнителя">${escapeHtml(artist.bio||'')}</textarea></label><label class="secondary artist-image-select">Выбрать фото<input name="image" type="file" accept="image/*"></label><label class="settings-check"><input name="remove_image" type="checkbox"><span><strong>Удалить фото</strong><small>Будет использована обложка одного из треков</small></span></label><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary artist-card-cancel">Отмена</button><button class="primary">Сохранить</button></div></form>`;document.body.append(dialog);dialog.showModal();dialog.querySelector('.artist-card-cancel').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());dialog.querySelector('form').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget,error=form.querySelector('.error'),file=form.elements.image.files[0];try{await api(`/api/v1/artists/${artist.id}`,{method:'PATCH',body:JSON.stringify({bio:form.elements.bio.value})});if(file)await api(`/api/v1/artists/${artist.id}/image`,{method:'PUT',headers:{'Content-Type':file.type},body:file});else if(form.elements.remove_image.checked)await api(`/api/v1/artists/${artist.id}/image`,{method:'DELETE'});dialog.close();await loadCollection();}catch(problem){error.textContent=problem.message;}};
}

async function editTrack(track) {
  const [playlists,creditsData,artistsData]=await Promise.all([api('/api/v1/playlists'),api(`/api/v1/tracks/${track.id}/artists`),api('/api/v1/artists?limit=500')]);
  const dialog=document.createElement('dialog');
  const creditRow=item=>`<div class="artist-credit"><input class="artist-credit-name" list="artist-options" value="${escapeHtml(item.name||'')}" placeholder="Имя исполнителя" required><select class="artist-credit-role"><option value="primary" ${item.role!=='featured'?'selected':''}>Основной</option><option value="featured" ${item.role==='featured'?'selected':''}>feat.</option></select><button type="button" class="artist-credit-remove" title="Удалить">×</button></div>`;
  dialog.innerHTML=`<form method="dialog" class="edit-form"><div class="dialog-title">Метаданные трека</div>
    <div class="cover-editor"><div class="cover-preview ${track.cover_url?'has-image':''}" ${track.cover_url?`style="background-image:url('${track.cover_url}')"`:''}><span>${track.cover_url?'':'♫'}</span></div><div class="cover-tools"><strong>Обложка</strong><small>Выберите файл или вставьте картинку через Ctrl+V</small><div><label class="secondary cover-select">Выбрать<input class="cover-input" type="file" accept="image/*"></label><button type="button" class="secondary cover-remove">Удалить</button></div><small class="cover-status"></small></div></div>
    <label>Название<input name="title" value="${escapeHtml(track.title)}" required></label><div class="artist-editor"><div class="artist-editor-head"><strong>Исполнители</strong><button type="button" class="secondary artist-credit-add">＋ Добавить исполнителя</button></div><div class="artist-credits">${(creditsData.items.length?creditsData.items:[{name:track.artist,role:'primary'}]).map(creditRow).join('')}</div><datalist id="artist-options">${artistsData.items.map(item=>`<option value="${escapeHtml(item.name)}"></option>`).join('')}</datalist><small>Основные исполнители разделяются запятой, приглашённые будут записаны после feat.</small></div>
    <label>Альбом<input name="album" value="${escapeHtml(track.album)}"></label><div class="form-row"><label>Жанр<input name="genre" value="${escapeHtml(track.genre)}"></label><label>Год<input name="year" type="number" min="1000" max="9999" value="${track.year ?? ''}"></label></div>
    ${playlists.items.length?`<div class="playlist-add"><select name="playlist_id">${playlists.items.map(item=>`<option value="${item.id}">${escapeHtml(item.title)}</option>`).join('')}</select><button value="add-playlist" class="secondary">Добавить в плейлист</button></div>`:''}
    <div class="error"></div><div class="dialog-actions"><button value="delete" class="danger">Удалить файл</button>${activePlaylist?'<button value="remove-playlist" class="secondary">Убрать из плейлиста</button>':''}<button value="play-next" class="secondary">Играть следующим</button><span class="dialog-spacer"></span><button value="cancel" class="secondary">Отмена</button><button value="save" class="primary">Сохранить</button></div></form>`;
  document.body.append(dialog); dialog.showModal();
  const credits=dialog.querySelector('.artist-credits'),bindRemove=()=>dialog.querySelectorAll('.artist-credit-remove').forEach(button=>button.onclick=()=>{if(credits.children.length>1)button.closest('.artist-credit').remove();});bindRemove();dialog.querySelector('.artist-credit-add').onclick=()=>{credits.insertAdjacentHTML('beforeend',creditRow({name:'',role:'featured'}));bindRemove();credits.lastElementChild.querySelector('input').focus();};
  let coverFile=null,removeCover=false,previewUrl='';
  const preview=dialog.querySelector('.cover-preview'),status=dialog.querySelector('.cover-status');
  const stageCover=file=>{if(!file?.type?.startsWith('image/')){status.textContent='В буфере нет изображения';return;}if(file.size>12*1024*1024){status.textContent='Обложка больше 12 МиБ';return;}if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(file);coverFile=file;removeCover=false;preview.style.backgroundImage=`url("${previewUrl}")`;preview.classList.add('has-image');preview.querySelector('span').textContent='';status.textContent='Новая обложка будет сохранена';};
  dialog.querySelector('.cover-input').onchange=event=>stageCover(event.target.files[0]);
  dialog.querySelector('.cover-remove').onclick=()=>{coverFile=null;removeCover=true;if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl='';}preview.style.backgroundImage='';preview.classList.remove('has-image');preview.querySelector('span').textContent='♫';status.textContent='Обложка будет удалена';};
  dialog.addEventListener('paste',event=>{const image=[...(event.clipboardData?.items??[])].find(item=>item.type.startsWith('image/'));if(image){event.preventDefault();stageCover(image.getAsFile());}});
  dialog.addEventListener('close',async()=>{
    if(dialog.returnValue==='play-next'){
      playNext(track);
    } else if(dialog.returnValue==='remove-playlist'){
      try{await api(`/api/v1/playlists/${activePlaylist.id}/tracks/${track.id}`,{method:'DELETE'});await loadCurrentView();}catch(error){alert(error.message);}
    } else if(dialog.returnValue==='add-playlist'){
      const playlistId=new FormData(dialog.querySelector('form')).get('playlist_id');try{await api(`/api/v1/playlists/${playlistId}/tracks`,{method:'POST',body:JSON.stringify({track_id:track.id})});}catch(error){alert(error.message);}
    } else if(dialog.returnValue==='delete'){
      if(confirm(`Удалить «${track.title}» и исходный аудиофайл?`)){ try{ const queueIndex=queue.findIndex(item=>item.id===track.id);await api(`/api/v1/tracks/${track.id}`,{method:'DELETE'});if(queueIndex>=0)removeQueueItem(queueIndex);await loadCurrentView(); }catch(error){alert(error.message);} }
    } else if(dialog.returnValue==='save'){
      const values=Object.fromEntries(new FormData(dialog.querySelector('form')));
      delete values.password;delete values.playlist_id;
      try{
        const creditItems=[...dialog.querySelectorAll('.artist-credit')].map(row=>({name:row.querySelector('.artist-credit-name').value.trim(),role:row.querySelector('.artist-credit-role').value})).filter(item=>item.name);
        const savedCredits=await api(`/api/v1/tracks/${track.id}/artists`,{method:'PUT',body:JSON.stringify({items:creditItems})});values.artist=savedCredits.artist;
        await api(`/api/v1/tracks/${track.id}`,{method:'PATCH',body:JSON.stringify(values)});
        Object.assign(track,{title:values.title,artist:values.artist,album:values.album,genre:values.genre,year:values.year?Number(values.year):null});
        queue.filter(item=>item.id===track.id).forEach(item=>Object.assign(item,track));
        displayedTracks.filter(item=>item.id===track.id).forEach(item=>Object.assign(item,track));
        if(queue[currentIndex]?.id===track.id){document.querySelector('#now-title').textContent=track.title;document.querySelector('#now-artist').textContent=track.artist||'Неизвестный исполнитель';updateMediaSession(track);}
        if(coverFile){const result=await api(`/api/v1/tracks/${track.id}/cover`,{method:'PUT',headers:{'Content-Type':coverFile.type},body:coverFile});setTrackCover(track.id,result.cover_url);}
        else if(removeCover){await api(`/api/v1/tracks/${track.id}/cover`,{method:'DELETE'});setTrackCover(track.id,null);}
        await loadCurrentView();
      }
      catch(error){ alert(error.message); }
    }
    if(previewUrl)URL.revokeObjectURL(previewUrl);
    dialog.remove();
  });
}

function setTrackCover(trackId,coverUrl){
  [...queue,...displayedTracks].filter(item=>item.id===trackId).forEach(item=>item.cover_url=coverUrl);
  if(queue[currentIndex]?.id===trackId){const cover=document.querySelector('#now-cover');cover.style.backgroundImage=coverUrl?`url("${coverUrl}")`:'';cover.textContent=coverUrl?'':'♫';updateMediaSession(queue[currentIndex]);}
  renderQueue();
}

async function waitForUpload(uploadId,onState){
  const deadline=Date.now()+30*60*1000;
  while(Date.now()<deadline){
    const state=await api(`/api/v1/uploads/${uploadId}`);
    if(state.status==='ready')return state;
    if(state.status==='duplicate')return state;
    if(state.status==='failed')throw new Error(state.error||'Обработка завершилась ошибкой');
    onState?.(state);
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw new Error('Обработка заняла слишком много времени');
}

const audioFilePattern=/\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|wave|webm)$/i;

function enqueueUploads(files){
  const known=new Set(uploadTasks.map(task=>`${task.file.name}:${task.file.size}:${task.file.lastModified}`));
  const accepted=files.filter(file=>(file.type.startsWith('audio/')||audioFilePattern.test(file.name))&&file.size>0).filter(file=>{const key=`${file.name}:${file.size}:${file.lastModified}`;if(known.has(key))return false;known.add(key);return true;});
  const batchId=++uploadTaskSequence;
  accepted.forEach(file=>{const relative=file.webkitRelativePath||file.name,parts=relative.split('/'),group=parts.length>1?parts[0]:`Выбор ${batchId}`;uploadTasks.push({localId:++uploadTaskSequence,batchId,group,file,status:'queued',progress:0,uploadId:null,trackId:null,error:''});});
  if(!accepted.length){if(files.length)alert('В выбранном наборе нет поддерживаемых аудиофайлов.');return;}
  renderUploadQueue();runUploadQueue();
}

function uploadStatus(task){
  return {queued:'В очереди',starting:'Подготовка',uploading:`Загрузка · ${Math.round(task.progress)}%`,processing:'Читаем теги и обложку',ready:'Готово',duplicate:'Уже есть в библиотеке',failed:task.error||'Ошибка'}[task.status]||task.status;
}

function renderUploadQueue(){
  const panel=document.querySelector('#progress');if(!panel)return;
  panel.classList.toggle('on',uploadTasks.length>0);
  if(!uploadTasks.length)return;
  const finished=uploadTasks.filter(task=>['ready','duplicate'].includes(task.status)).length,failed=uploadTasks.filter(task=>task.status==='failed').length,totalBytes=uploadTasks.reduce((sum,task)=>sum+task.file.size,0),loadedBytes=uploadTasks.reduce((sum,task)=>sum+task.file.size*(task.progress/100),0);
  document.querySelector('#progress-text').textContent=finished+failed===uploadTasks.length?'Загрузка завершена':`Загружаем музыку · ${finished+failed}/${uploadTasks.length}`;
  document.querySelector('#upload-summary').textContent=`${uploadTasks.length} файлов · ${bytes(totalBytes)}${failed?` · ошибок: ${failed}`:''}`;
  document.querySelector('#progress-bar').style.width=`${totalBytes?loadedBytes/totalBytes*100:0}%`;
  document.querySelector('#retry-uploads').hidden=!failed;
  document.querySelector('#clear-uploads').hidden=!finished;
  document.querySelector('#upload-list').innerHTML=uploadTasks.map(task=>`<div class="upload-row ${task.status}" data-upload-task="${task.localId}"><div class="upload-file"><strong>${escapeHtml(task.file.webkitRelativePath||task.file.name)}</strong><small>${bytes(task.file.size)}</small></div><div class="upload-row-progress"><span style="width:${task.progress}%"></span></div><div class="upload-state">${escapeHtml(uploadStatus(task))}</div>${task.status==='failed'?'<button class="secondary retry-upload">Повторить</button>':''}</div>`).join('');
  const groups=[...new Set(uploadTasks.map(task=>task.group))].map(name=>({name,tasks:uploadTasks.filter(task=>task.group===name)})).filter(group=>!group.tasks.every(task=>task.albumDone)&&group.tasks.length>=2&&group.tasks.every(task=>['ready','duplicate','failed'].includes(task.status))&&group.tasks.filter(task=>task.status==='ready'&&task.trackId).length>=2);
  let albumActions=document.querySelector('#upload-albums');if(!albumActions){albumActions=document.createElement('div');albumActions.id='upload-albums';albumActions.className='upload-albums';document.querySelector('#upload-list').before(albumActions);}albumActions.innerHTML=groups.map((group,index)=>`<button class="secondary album-import" data-group="${index}">Оформить альбом · ${escapeHtml(group.name)} (${group.tasks.filter(task=>task.status==='ready').length})</button>`).join('');
  albumActions.querySelectorAll('.album-import').forEach(button=>button.onclick=()=>editUploadedAlbum(groups[Number(button.dataset.group)]));
  document.querySelectorAll('.retry-upload').forEach(button=>button.onclick=()=>retryUpload(Number(button.closest('[data-upload-task]').dataset.uploadTask)));
}

async function uploadOne(task){
  try{
    let upload,offset=0;
    if(task.uploadId){
      try{upload=await api(`/api/v1/uploads/${task.uploadId}`);}catch{task.uploadId=null;}
      if(upload){
        if(upload.status==='ready'||upload.status==='duplicate'){task.status=upload.status;task.trackId=upload.track_id||null;task.progress=100;return;}
        if(upload.status==='processing'){task.status='processing';task.progress=100;renderUploadQueue();const result=await waitForUpload(task.uploadId);task.status=result.status;task.trackId=result.track_id||null;return;}
        if(upload.status==='uploading')offset=Number(upload.offset)||0;else task.uploadId=null;
      }
    }
    if(!task.uploadId){upload=await api('/api/v1/uploads',{method:'POST',body:JSON.stringify({filename:task.file.name,size:task.file.size,mime_type:task.file.type||'application/octet-stream'})});task.uploadId=upload.id;offset=Number(upload.offset)||0;}
    task.status='uploading';task.error='';task.progress=offset/task.file.size*100;renderUploadQueue();
    const chunkSize=4*1024*1024;
    while(offset<task.file.size){
      const end=Math.min(offset+chunkSize,task.file.size),result=await api(`/api/v1/uploads/${task.uploadId}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','Content-Range':`bytes ${offset}-${end-1}/${task.file.size}`},body:task.file.slice(offset,end)});
      offset=Number(result.offset);task.progress=offset/task.file.size*100;renderUploadQueue();
      if(result.processing)break;
    }
    task.status='processing';task.progress=100;renderUploadQueue();
    const result=await waitForUpload(task.uploadId,()=>{task.status='processing';renderUploadQueue();});task.status=result.status;task.trackId=result.track_id||null;task.progress=100;
  }catch(error){task.status='failed';task.error=error.message;}
  finally{renderUploadQueue();}
}

function runUploadQueue(){
  while(uploadWorkers<2){const task=uploadTasks.find(item=>item.status==='queued');if(!task)break;uploadWorkers++;task.status='starting';uploadOne(task).finally(async()=>{uploadWorkers--;renderUploadQueue();if(!uploadTasks.some(item=>['queued','starting','uploading','processing'].includes(item.status)))await loadCurrentView();runUploadQueue();});}
  renderUploadQueue();
}

function retryUpload(localId){const task=uploadTasks.find(item=>item.localId===localId);if(!task)return;task.status='queued';task.error='';runUploadQueue();}
function retryFailedUploads(){uploadTasks.filter(task=>task.status==='failed').forEach(task=>{task.status='queued';task.error='';});runUploadQueue();}
function clearFinishedUploads(){uploadTasks=uploadTasks.filter(task=>!['ready','duplicate'].includes(task.status));renderUploadQueue();}

function editUploadedAlbum(group){
  const tasks=group.tasks.filter(task=>task.status==='ready'&&task.trackId).sort((a,b)=>a.discNumber&&b.discNumber?(a.discNumber-b.discNumber)||(Number(a.trackNumber||9999)-Number(b.trackNumber||9999)):(a.file.webkitRelativePath||a.file.name).localeCompare(b.file.webkitRelativePath||b.file.name,'ru',{numeric:true}));
  const rows=tasks.map((task,index)=>{const relative=task.file.webkitRelativePath||task.file.name,disc=Number(task.discNumber||relative.match(/(?:cd|disc|disk)[ _-]*(\d+)/i)?.[1]||1),tag=Number(task.trackNumber||task.file.name.match(/^(\d{1,3})[\s._-]+/)?.[1]||0);return{task,disc,track:tag||index+1};});
  const dialog=document.createElement('dialog');dialog.className='album-dialog';
  dialog.innerHTML=`<form class="edit-form"><div class="dialog-title">${group.existing?'Редактировать':'Оформить'} альбом</div><small class="album-hint">Исполнитель альбома не меняет исполнителей отдельных песен. Порядок можно изменить стрелками или номерами.</small><label>Название альбома<input name="album" value="${escapeHtml(group.name.replace(/^Выбор \d+$/,''))}" required></label><label>Исполнитель альбома<input name="artist" value="${escapeHtml(group.artist||'')}" placeholder="Исполнитель альбома"></label><label>Описание альбома<textarea name="bio" maxlength="5000" rows="4" placeholder="Необязательно">${escapeHtml(group.bio||'')}</textarea></label><div class="form-row"><label>Жанр<input name="genre" value="${escapeHtml(group.genre||'')}" placeholder="Не изменять"></label><label>Год<input name="year" type="number" min="1000" max="9999" value="${group.year||''}"></label></div><label class="secondary album-cover-select">Обложка альбома<input name="cover" type="file" accept="image/*"></label>${group.albumId?'<label class="settings-check"><input name="remove_image" type="checkbox"><span>Удалить обложку альбома</span></label>':''}<div class="album-order"></div><div class="error"></div><div class="dialog-actions"><button type="button" class="secondary album-cancel">Отмена</button><button class="primary album-save">Сохранить альбом</button></div></form>`;
  document.body.append(dialog);dialog.showModal();
  const render=()=>{dialog.querySelector('.album-order').innerHTML=rows.map((row,index)=>`<div class="album-track-row" data-index="${index}"><span title="${escapeHtml(row.task.file.name)}">${escapeHtml(row.task.file.name)}</span><label>Диск<input class="album-disc" type="number" min="1" max="99" value="${row.disc}"></label><label>№<input class="album-number" type="number" min="1" max="999" value="${row.track}"></label><button type="button" class="secondary album-up" ${index===0?'disabled':''}>↑</button><button type="button" class="secondary album-down" ${index===rows.length-1?'disabled':''}>↓</button></div>`).join('');dialog.querySelectorAll('.album-track-row').forEach((element,index)=>{element.querySelector('.album-up').onclick=()=>{[rows[index-1],rows[index]]=[rows[index],rows[index-1]];render();};element.querySelector('.album-down').onclick=()=>{[rows[index+1],rows[index]]=[rows[index],rows[index+1]];render();};});};render();
  dialog.querySelector('.album-cancel').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
  dialog.querySelector('form').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget,error=form.querySelector('.error'),save=form.querySelector('.album-save');error.textContent='';dialog.querySelectorAll('.album-track-row').forEach((element,index)=>{rows[index].disc=Number(element.querySelector('.album-disc').value)||1;rows[index].track=Number(element.querySelector('.album-number').value)||index+1;});const values=Object.fromEntries(new FormData(form));const cover=form.elements.cover.files[0],removeImage=Boolean(form.elements.remove_image?.checked);delete values.cover;delete values.remove_image;values.album_id=group.albumId||0;values.items=rows.map(row=>({id:row.task.trackId,disc_number:row.disc,track_number:row.track}));try{save.disabled=true;save.textContent='Сохраняем метаданные…';const result=await api('/api/v1/tracks/batch',{method:'POST',body:JSON.stringify(values)});const albumId=result.album_id;await api(`/api/v1/albums/${albumId}`,{method:'PATCH',body:JSON.stringify({bio:values.bio})});if(cover){save.textContent='Применяем обложку…';await api(`/api/v1/albums/${albumId}/image`,{method:'PUT',headers:{'Content-Type':cover.type},body:cover});}else if(removeImage)await api(`/api/v1/albums/${albumId}/image`,{method:'DELETE'});rows.forEach(row=>row.task.albumDone=true);dialog.close();if(group.onSaved)await group.onSaved({...values,album_id:albumId});else renderUploadQueue();alert(`Альбом «${values.album}» сохранён: ${rows.length} треков`);}catch(problem){error.textContent=problem.message;save.disabled=false;save.textContent='Сохранить альбом';}};
}

function editExistingAlbum(items,albumCard){
  if(!items.length)return;
  const same=value=>items.every(item=>(item[value]||'')===(items[0][value]||''))?(items[0][value]||''):'';
  editUploadedAlbum({existing:true,albumId:albumCard?.id||0,name:activeAlbum,artist:albumCard?.artist||activeArtist,bio:albumCard?.bio||'',genre:same('genre'),year:albumCard?.year||same('year'),tasks:items.map((track,index)=>({status:'ready',trackId:track.id,file:{name:`${track.track_number||index+1}. ${track.title}`,webkitRelativePath:''},discNumber:track.disc_number||1,trackNumber:track.track_number||index+1})),onSaved:async values=>{activeAlbum=values.album;activeArtist=values.artist||activeArtist;activeAlbumId=values.album_id;await loadCollection();}});
}

function setupUploadDropZone(){
  const zone=document.querySelector('#drop-zone');if(!zone)return;
  let depth=0;
  const active=value=>zone.classList.toggle('dragging',value);
  zone.addEventListener('dragenter',event=>{event.preventDefault();depth++;active(true);});
  zone.addEventListener('dragover',event=>event.preventDefault());
  zone.addEventListener('dragleave',()=>{depth=Math.max(0,depth-1);if(!depth)active(false);});
  zone.addEventListener('drop',async event=>{event.preventDefault();depth=0;active(false);const items=[...event.dataTransfer.items];const entries=items.map(item=>item.webkitGetAsEntry?.()).filter(Boolean);enqueueUploads(entries.length?(await Promise.all(entries.map(filesFromEntry))).flat():[...event.dataTransfer.files]);});
}

function filesFromEntry(entry){
  if(entry.isFile)return new Promise(resolve=>entry.file(file=>resolve([file]),()=>resolve([])));
  if(!entry.isDirectory)return Promise.resolve([]);
  return new Promise(resolve=>{const reader=entry.createReader(),entries=[];const read=()=>reader.readEntries(batch=>{if(batch.length){entries.push(...batch);read();}else Promise.all(entries.map(filesFromEntry)).then(groups=>resolve(groups.flat()));},()=>resolve([]));read();});
}

start().catch(error => { app.innerHTML=`<section class="auth"><div class="card"><div class="error">${escapeHtml(error.message)}</div></div></section>`; });
