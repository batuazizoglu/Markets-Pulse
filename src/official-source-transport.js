import {ProxyAgent} from 'undici';
import {captureTransportConfig} from './ad-capture-proxy.js';

const transient=new Set(['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','ETIMEDOUT','ECONNRESET','EAI_AGAIN','TIMEOUT']);
const diagnosticCodes=new Set([...transient,'ECONNREFUSED','ENOTFOUND','CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','DEPTH_ZERO_SELF_SIGNED_CERT']);
export function transientSourceError(error){
  const code=reason(error);
  return transient.has(code)?code:null;
}
function reason(error){
  if(error?.name==='TimeoutError')return 'TIMEOUT';
  const code=error?.cause?.code||error?.code;
  if(diagnosticCodes.has(code))return code;
  const http=String(error?.message||'').match(/^HTTP (\d{3})$/)?.[1];
  return http?'HTTP '+http:null;
}
function official(raw,allowedHosts){
  if(!URL.canParse(raw))return null;
  const url=new URL(raw);
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&allowedHosts.has(url.hostname)?url:null;
}
const domain=url=>url.hostname.replace(/^www\./,'');

// The registry can nominate one independently verified equivalent HTTPS page.
// A second hostname must pass its own TLS checks. Do not retry a denial, a
// parser failure or a rate limit, or infer equivalent content from aliases.
export async function withOfficialSourceTransport(source,allowedHosts,read,{env=process.env,createAgent=uri=>new ProxyAgent(uri)}={}){
  const primary=source.fetch_url||source.url;
  try{return await read(undefined,primary)}catch(error){
    const url=official(primary,allowedHosts);
    if(!url)throw error;
    const direct=reason(error);
    const alternate=official(source.fallback_urls?.[0],allowedHosts);
    const unavailable=transient.has(direct)||['HTTP 500','HTTP 502','HTTP 503','HTTP 504'].includes(direct);
    const otherHost=alternate&&alternate.hostname!==url.hostname&&
      ['ENOTFOUND','ECONNREFUSED','ERR_TLS_CERT_ALTNAME_INVALID'].includes(direct);
    let target=primary;
    if(alternate&&alternate.href!==url.href&&domain(alternate)===domain(url)&&(unavailable||otherHost)){
      target=alternate.href;
      try{
        const result=await read(undefined,target);
        return {...result,meta:{...result.meta,transport:'alternate',direct_error:direct}};
      }catch(second){
        // A certificate failure or absent DNS must never select a proxy.
        if(!transient.has(direct)||!transient.has(reason(second)))throw second;
        error=second;
      }
    }
    if(!transient.has(direct))throw error;
    const config=captureTransportConfig(env);
    if(!config.configured||!config.proxies?.length)throw error;
    const agent=createAgent(config.proxies[0].upstreamUrl);
    try{
      const result=await read(agent,target);
      return {...result,meta:{...result.meta,transport:'proxy',direct_error:direct,...(target!==primary?{alternate:true}:{})}};
    }catch(error){
      const code=reason(error);
      throw Object.assign(new Error('Resmi kaynak bağlantısı doğrudan ve proxy üzerinden tamamlanamadı'+(code?' ('+code+')':'')),{code});
    }finally{await agent.destroy().catch(()=>{})}
  }
}
