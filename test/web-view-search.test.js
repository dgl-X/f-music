import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const switchSource = source.slice(source.indexOf('function switchView('), source.indexOf('\nfunction setTrackFilter('));

test('changing library tabs clears the query before rendering and cancels pending search', () => {
  const calls = [];
  const context = {
    activeView:'tracks', searchQuery:'Dragonborn', searchTimer:42, pageIndex:3,
    settingsSection:'', openingSettingsSection:'', unknownRoutePath:'',
    activeArtist:'', activeArtistId:0, activeAlbum:'', activeAlbumId:0, activePlaylist:null,
    toggleLibraryNavigation:()=>{},
    clearTimeout:value => calls.push(['cancel',value]),
    updateViewControls:() => calls.push(['render',context.searchQuery]),
    syncBrowserRoute:() => calls.push(['url',context.searchQuery]),
    loadCurrentView:() => calls.push(['load',context.activeView,context.searchQuery]),
  };
  vm.createContext(context);
  vm.runInContext(switchSource + '\nswitchView("albums");', context);
  assert.equal(context.searchQuery, '');
  assert.equal(context.pageIndex, 0);
  assert.deepEqual(calls, [['cancel',42],['render',''],['url',''],['load','albums','']]);
  context.searchQuery = 'Баста';
  vm.runInContext('switchView("albums");', context);
  assert.equal(context.searchQuery, 'Баста');
});
