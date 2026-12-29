(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.SpineChatVideoPreview=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  function normalize(detail){
    const values=Array.isArray(detail)?detail:Array.isArray(detail?.videos)?detail.videos:[];
    const result=[];
    for(const item of values){
      if(!item||typeof item!=='object')continue;
      const src=[item.url,item.src,item.webmUrl,item.mp4Url,item.webmPreview,item.mp4Preview]
        .find(value=>typeof value==='string'&&value.trim())||'';
      let url;try{url=new URL(src);}catch(_){continue;}
      if(!['https:','blob:'].includes(url.protocol))continue;
      const path=url.pathname.toLowerCase();
      const format=String(item.format||(path.endsWith('.webm')?'webm':path.endsWith('.mp4')?'mp4':'')).toLowerCase();
      if(!['mp4','webm'].includes(format))continue;
      result.push({animation:String(item.animation||'animation').slice(0,120),format,
        mime:format==='webm'?'video/webm':'video/mp4',src});
    }
    return result;
  }
  function render(detail,{document,history,welcome,sourcePreview}={}){
    if(!document||!history)return null;
    const sources=normalize(detail),groups=new Map();
    for(const item of sources){if(!groups.has(item.animation))groups.set(item.animation,[]);groups.get(item.animation).push(item);}
    if(!groups.size)return null;
    const bubble=document.createElement('div');bubble.className='chat-assistant-message chat-video-message';
    const heading=document.createElement('strong');heading.textContent='Animation previews';bubble.appendChild(heading);
    const players=[];
    for(const [animation,items] of groups){
      const card=document.createElement('section');card.className='chat-video-clip';
      const label=document.createElement('div');label.className='chat-video-label';label.textContent=animation;
      const video=document.createElement('video');video.className='chat-video-player';
      video.controls=true;video.playsInline=true;video.loop=true;video.preload='metadata';
      const ordered=items.slice().sort((a,b)=>(a.format==='webm'?0:1)-(b.format==='webm'?0:1));
      for(const item of ordered){
        const source=document.createElement('source');source.src=item.src;source.type=item.mime;video.appendChild(source);
        const link=document.createElement('a');link.href=item.src;link.target='_blank';link.rel='noopener noreferrer';
        link.className='chat-video-download';link.textContent='Open '+item.format.toUpperCase()+' video';card.appendChild(link);
      }
      video.addEventListener('error',()=>{
        if(card.querySelector('.chat-video-error'))return;
        const note=document.createElement('p');note.className='chat-video-error';
        note.textContent='Inline playback failed. Use the video links below to open the file.';card.appendChild(note);
      });
      card.prepend(label,video);bubble.appendChild(card);players.push(video);
    }
    history.appendChild(bubble);
    for(const video of players)video.load();
    if(document.body?.classList)document.body.classList.add('has-chat-content');
    if(welcome)welcome.hidden=true;
    if(sourcePreview)sourcePreview.hidden=true;
    bubble.scrollIntoView?.({block:'nearest',behavior:'smooth'});
    return bubble;
  }
  return Object.freeze({normalize,render});
});
