import { Readable } from 'node:stream';

function providerErrorStatus(error, operation) {
  if (error.code === 'openvk_disabled') return 404;
  if (error.code === 'openvk_unauthorized') return 401;
  if (error.code === 'openvk_track_unavailable') return 404;
  if (error.code === 'invalid_openvk_id' || error.code === 'invalid_openvk_range') return 400;
  if (operation === 'import' && error.code === 'openvk_too_large') return 413;
  return 502;
}

export function createOpenVkHttpController({ db, provider, readJson, sendJson, readableFromWeb = Readable.fromWeb, source = 'openvk' }) {
  const reply = (res, status, value) => { sendJson(res,status,value); return true; };

  async function handle(req, res, url, user) {
    if (source === 'openvk' && url.pathname === '/api/admin/openvk-settings' && req.method === 'GET') {
      if (!user.is_admin) return reply(res,403,{error:'Доступно только администратору'});
      const state=await provider.settings();
      return reply(res,200,{enabled:state.enabled,token_configured:Boolean(state.token)});
    }
    if (source === 'openvk' && url.pathname === '/api/admin/openvk-settings' && req.method === 'PUT') {
      if (!user.is_admin) return reply(res,403,{error:'Доступно только администратору'});
      const body=await readJson(req);
      const state=await provider.updateSettings({enabled:Boolean(body.enabled),accessToken:body.access_token});
      return reply(res,200,{enabled:state.enabled,token_configured:Boolean(state.token)});
    }
    if (url.pathname === `/api/${source}/search` && req.method === 'GET') {
      try {
        const result=await provider.search(url.searchParams.get('q'),url.searchParams.get('limit'),url.searchParams.get('offset'));
        const sourceIds=result.items.map(item=>item.source_id);
        const imported=sourceIds.length?await db.prepare("SELECT source_id,track_id FROM track_sources WHERE source=? AND source_id=ANY(?::text[])").all(source,sourceIds):[];
        const bySource=new Map(imported.map(item=>[item.source_id,item.track_id]));
        return reply(res,200,{...result,items:result.items.map(item=>({...item,local_track_id:bySource.get(item.source_id)||null}))});
      } catch(error) { return reply(res,providerErrorStatus(error,'search'),{error:error.message}); }
    }
    if (url.pathname === `/api/${source}/stream` && req.method === 'GET') {
      try {
        const upstream=await provider.preview(url.searchParams.get('source_id'),req.headers.range);
        const headers={
          'Content-Type':upstream.headers.get('content-type')||'audio/mpeg',
          'Accept-Ranges':upstream.headers.get('accept-ranges')||'bytes',
          'Cache-Control':'private, no-store',
        };
        for(const name of ['content-length','content-range']){const value=upstream.headers.get(name);if(value)headers[name]=value;}
        res.writeHead(upstream.status,headers);
        const body=readableFromWeb(upstream.body);
        res.once?.('close',()=>body.destroy());
        body.on('error',()=>{if(!res.destroyed)res.destroy();});
        body.pipe(res);
        return true;
      } catch(error) { return reply(res,providerErrorStatus(error,'stream'),{error:error.message}); }
    }
    if (url.pathname === `/api/${source}/import` && req.method === 'POST') {
      try {
        const result=await provider.importTrack({sourceId:(await readJson(req)).source_id,userId:user.id});
        return reply(res,result.status==='queued'?202:200,result);
      } catch(error) { return reply(res,providerErrorStatus(error,'import'),{error:error.message}); }
    }
    return false;
  }

  return { handle };
}
