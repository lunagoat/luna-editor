// Cloudflare static assets normally return a whole video even for a Range request.
// Serve single byte ranges for players that seek or probe the file header.
export default {
  async fetch(request,env){
    const url=new URL(request.url)
    if(!/[/]uploads[/][a-f0-9]{24}\.(mp4|webm)$/.test(url.pathname) || !['HEAD','GET'].includes(request.method)){
      return env.ASSETS.fetch(request)
    }
    const range=request.headers.get('Range')?.match(/^bytes=(\d*)-(\d*)$/i)
    const full=new Request(request)
    full.headers.delete('Range')
    const asset=await env.ASSETS.fetch(full)
    if(asset.status!==200)return asset
    const headers=new Headers(asset.headers)
    headers.set('Accept-Ranges','bytes')
    const ifRange=request.headers.get('If-Range')
    if(!range||request.method==='HEAD'||(!range[1]&&!range[2])||
       (ifRange && ifRange!==headers.get('ETag') && ifRange!==headers.get('Last-Modified'))){
      return new Response(asset.body,{headers})
    }
    const bytes=await asset.arrayBuffer()
    const size=bytes.byteLength
    const start=range[1]?Number(range[1]):Math.max(0,size-Number(range[2]))
    const end=range[1]&&range[2]?Math.min(size-1,Number(range[2])):size-1
    if(start>end || start>=size)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}})
    headers.set('Content-Range','bytes '+start+'-'+end+'/'+size)
    headers.set('Content-Length',String(end-start+1))
    return new Response(new Uint8Array(bytes,start,end-start+1),{status:206,headers})
  }
}
