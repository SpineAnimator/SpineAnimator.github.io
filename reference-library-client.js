'use strict';
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.SAReferenceLibrary=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  const DEFAULT_ENDPOINT='https://raw.githubusercontent.com/vladleopold/spine/sa-reference-index/sa-reference-index.json';
  function safeText(value,max=180){return typeof value==='string'?value.slice(0,max):'';}
  function queryTerms(query){
    const stop=new Set(['a','an','the','make','create','generate','animation','animated','animate','please','with','for','and','of','to','in','on','style','like','my','this']);
    return String(query||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().split(/\s+/)
      .filter(term=>term.length>1&&!stop.has(term)).slice(0,8);
  }
  function termVariants(term){
    const variants={winning:['winning','win','victory'],win:['win','winning','victory'],
      victory:['victory','win','winning'],success:['success','win','victory'],
      celebrate:['celebrate','celebration'],celebrating:['celebrating','celebration','celebrate']};
    return variants[term]||[term];
  }
  function sanitizeEntry(entry){
    const s=entry?.summary||{};
    return {
      id:safeText(entry?.id,180),title:safeText(entry?.title,180),
      collection:safeText(entry?.collection,40),projectPath:safeText(entry?.projectPath,500),
      uploadedAt:safeText(entry?.uploadedAt,40),sourceRepository:safeText(entry?.sourceRepository,120),
      sourceCommit:safeText(entry?.sourceCommit,64),skeletonPath:safeText(entry?.skeletonPath,700),
      atlasPath:safeText(entry?.atlasPath,700),
      texturePaths:Array.isArray(entry?.texturePaths)?entry.texturePaths.slice(0,64).map(x=>safeText(x,700)):[],
      previewUrl:safeText(entry?.previewUrl,1200),posterUrl:safeText(entry?.posterUrl,1200),
      previews:Array.isArray(entry?.previews)?entry.previews.slice(0,32).map(p=>({
        kind:safeText(p?.kind,16),format:safeText(p?.format,12),path:safeText(p?.path,700),url:safeText(p?.url,1200)
      })):[],
      projectCompleteness:entry?.projectCompleteness==='complete'?'complete':'incomplete',
      summary:{
        spineVersion:safeText(s.spineVersion,32),boneCount:Number(s.boneCount)||0,slotCount:Number(s.slotCount)||0,
        skinCount:Number(s.skinCount)||0,ikConstraintCount:Number(s.ikConstraintCount)||0,
        transformConstraintCount:Number(s.transformConstraintCount)||0,pathConstraintCount:Number(s.pathConstraintCount)||0,
        physicsConstraintCount:Number(s.physicsConstraintCount)||0,attachmentCount:Number(s.attachmentCount)||0,
        meshCount:Number(s.meshCount)||0,weightedMeshCount:Number(s.weightedMeshCount)||0,
        clippingAttachmentCount:Number(s.clippingAttachmentCount)||0,
        animations:Array.isArray(s.animations)?s.animations.slice(0,100).map(x=>safeText(x,180)):[],
        animationCount:Number(s.animationCount)||0,keyframeCount:Number(s.keyframeCount)||0
      },
      rights:{status:'unverified',trainingEligible:false,sourceReuseAllowed:false}
    };
  }
  function createReferenceLibraryAdapter(options={}){
    const endpoint=options.endpoint||DEFAULT_ENDPOINT,fetchImpl=options.fetchImpl||root.fetch;
    const timeoutMs=Math.max(1000,Number(options.timeoutMs)||8000);
    async function search({query='',animation='',limit=6,scene=null}={}){
      if(typeof fetchImpl!=='function')return {status:'unavailable',entries:[],reason:'fetch-unavailable'};
      let url;
      try{url=new URL(endpoint);}catch(_){return {status:'unavailable',entries:[],reason:'invalid-endpoint'};}
      const boundedLimit=Math.max(1,Math.min(20,Number(limit)||6));
      if(endpoint.includes('/api/')){
        if(query)url.searchParams.set('q',String(query).slice(0,180));
        if(animation)url.searchParams.set('animation',String(animation).slice(0,120));
        url.searchParams.set('limit',String(boundedLimit));
      }
      const controller=typeof AbortController==='function'?new AbortController():null;
      const timer=controller&&typeof root.setTimeout==='function'?root.setTimeout(()=>controller.abort(),timeoutMs):null;
      try{
        const response=await fetchImpl(url.href,{method:'GET',mode:'cors',credentials:'omit',redirect:'error',
          headers:{accept:'application/json'},...(controller?{signal:controller.signal}:{})});
        if(!response.ok)return {status:'unavailable',entries:[],reason:'http-'+response.status};
        const data=await response.json();
        let entries=[],total=0,generatedAt='',sourceCommit='';
        if(data?.schema==='sa.reference-library-search'&&data.version===1&&Array.isArray(data.entries)){
          entries=data.entries;total=Number(data.total)||0;generatedAt=data.generatedAt;sourceCommit=data.sourceCommit;
        }else if(data?.schema==='sa.reference-library-index'&&data.version===1&&Array.isArray(data.projects)){
          const terms=queryTerms(query);
          const clip=String(animation||'').toLowerCase();
          const matches=data.projects.map(entry=>{
            const summary=entry.summary||{};
            if(clip&&!(summary.animations||[]).some(name=>String(name).toLowerCase().includes(clip)))return null;
            const title=String(entry.title||'').toLowerCase();
            const id=String(entry.id||'').toLowerCase();
            const animations=(summary.animations||[]).map(name=>String(name).toLowerCase());
            const score=terms.reduce((n,term)=>{
              const variants=termVariants(term);
              const titleHit=variants.some(value=>title.includes(value));
              const animationHit=animations.some(name=>variants.some(value=>name.includes(value)));
              const idHit=variants.some(value=>id.includes(value));
              return n+(titleHit?4:0)+(animationHit?5:0)+(idHit?1:0);
            },0)+(entry.projectCompleteness==='complete'?2:0)+(entry.previews?.length?1:0);
            return score>0||!terms.length?{entry,score}:null;
          }).filter(Boolean)
            .sort((a,b)=>b.score-a.score||String(b.entry.uploadedAt||'').localeCompare(String(a.entry.uploadedAt||'')));
          total=matches.length;entries=matches.slice(0,boundedLimit).map(x=>x.entry);
          generatedAt=data.generatedAt;sourceCommit=data.sourceCommit;
        }else return {status:'unavailable',entries:[],reason:'invalid-response'};
        return {status:'ready',total,generatedAt:safeText(generatedAt,40),
          sourceCommit:safeText(sourceCommit,64),entries:entries.slice(0,boundedLimit).map(sanitizeEntry),scene};
      }catch(error){
        return {status:'unavailable',entries:[],reason:error?.name==='AbortError'?'timeout':'network-error'};
      }finally{if(timer!==null)root.clearTimeout(timer);}
    }
    return Object.freeze({search});
  }
  function attachToPlannerRequest(body,result){
    if(typeof body!=='string')throw new Error('Reference Library: planner request must be JSON text');
    let request;
    try{request=JSON.parse(body);}catch(_){throw new Error('Reference Library: planner request must be valid JSON');}
    if(!result||result.status!=='ready'||!Array.isArray(result.entries)||!result.entries.length)return body;
    const entries=result.entries.slice(0,6).map(entry=>({
      title:safeText(entry?.title||entry?.id,140),
      spineVersion:safeText(entry?.summary?.spineVersion,32),
      boneCount:Number(entry?.summary?.boneCount)||0,
      slotCount:Number(entry?.summary?.slotCount)||0,
      ikConstraintCount:Number(entry?.summary?.ikConstraintCount)||0,
      meshCount:Number(entry?.summary?.meshCount)||0,
      animations:Array.isArray(entry?.summary?.animations)?entry.summary.animations.slice(0,12).map(x=>safeText(x,120)):[],
      projectCompleteness:entry?.projectCompleteness==='complete'?'complete':'incomplete',
      rightsStatus:'unverified',trainingEligible:false,sourceReuseAllowed:false
    })).filter(entry=>entry.title);
    if(!entries.length)return body;
    request.referenceExamples=entries;
    request.referenceLibraryStatus='ready';
    request.instructions=String(request.instructions||'')+
      '\n\nRetrieved public Reference Library metadata for inspiration and structural comparison only. '+
      'Rights are unverified: do not copy source assets, exact animation sequences or project files, and do not use references for model training. '+
      'Use only the supplied counts, version and animation names to inform an original motion plan.';
    const output=JSON.stringify(request);
    if(output.length>19*1024*1024)throw new Error('Reference Library context exceeds the planner request limit');
    return output;
  }
  function toGeneratorEvidence(result){
    if(!result||result.status!=='ready'||!Array.isArray(result.entries))
      return {status:'unavailable',total:0,sourceCommit:null,entries:[],reason:safeText(result?.reason||'reference-search-unavailable',80)};
    return {
      status:'ready',total:Number(result.total)||result.entries.length,
      sourceCommit:safeText(result.sourceCommit,64),
      entries:result.entries.slice(0,6).map(entry=>({
        id:safeText(entry?.id,180),title:safeText(entry?.title||entry?.id,180),
        projectCompleteness:entry?.projectCompleteness==='complete'?'complete':'incomplete',
        sourceRepository:safeText(entry?.sourceRepository,120),
        summary:{
          spineVersion:safeText(entry?.summary?.spineVersion,32),
          boneCount:Number(entry?.summary?.boneCount)||0,
          slotCount:Number(entry?.summary?.slotCount)||0,
          animations:Array.isArray(entry?.summary?.animations)?entry.summary.animations.slice(0,12).map(x=>safeText(x,120)):[]
        }
      }))
    };
  }
  const defaultAdapter=createReferenceLibraryAdapter();
  return Object.freeze({DEFAULT_ENDPOINT,sanitizeEntry,createReferenceLibraryAdapter,attachToPlannerRequest,toGeneratorEvidence,search:defaultAdapter.search});
});
