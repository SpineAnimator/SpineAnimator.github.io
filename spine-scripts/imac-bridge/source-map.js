(() => {
  'use strict';
  const normalize=value=>String(value||'').replace(/\[(?:bone|folder):([^\]]+)\]/gi,'$1').replace(/\[[^\]]+\]/g,'').replace(/\.png$/i,'').trim().toLowerCase();
  function resolveSourceRecord(slot,attachmentName,attachment,records,used=new Set(),targetBounds=null){
    const rawPath=String(attachment.path||attachmentName);
    const basename=rawPath.split('/').pop().replace(/\.png$/i,'');
    const copyMatch=/__copy(\d+)$/i.exec(basename)||/__copy(\d+)$/i.exec(attachmentName)||/__copy(\d+)$/i.exec(slot.name);
    const copyNumber=copyMatch?Number(copyMatch[1]):1;
    const names=[slot.name,attachmentName,basename].map(normalize);
    let candidates=records.filter(record=>!used.has(record.sourceIndex)&&record.kind!=='group'&&record.kind!=='ignored'&&names.includes(normalize(record.sourceName)));
    if(!candidates.length)candidates=records.filter(record=>{
      if(used.has(record.sourceIndex)||record.kind==='group'||record.kind==='ignored')return false;
      const sourceName=normalize(record.sourceName);
      return names.some(name=>name.endsWith('__'+sourceName));
    });
    if(candidates.length>1&&targetBounds){
      const scored=candidates.filter(record=>record.bounds&&
        [record.bounds.x,record.bounds.y,record.bounds.width,record.bounds.height].every(Number.isFinite))
        .map(record=>({record,score:
          Math.abs(record.bounds.x-targetBounds.x)+Math.abs(record.bounds.y-targetBounds.y)+
          Math.abs(record.bounds.width-targetBounds.width)+Math.abs(record.bounds.height-targetBounds.height)}))
        .sort((a,b)=>a.score-b.score);
      if(scored.length>1&&scored[0].score+1<scored[1].score)return scored[0].record;
    }
    if(candidates.length>1){
      const grouped=candidates.filter(record=>{
        const sourceName=normalize(record.sourceName),slotName=normalize(slot.name).replace(/__copy\d+$/i,'');
        const prefix=slotName.endsWith('__'+sourceName)?slotName.slice(0,-sourceName.length-2):'';
        const groupPath=Array.isArray(record.groupPath)?record.groupPath.map(normalize).join('__'):normalize(record.groupPath);
        return prefix&&groupPath&&(groupPath===prefix||groupPath.endsWith('__'+prefix)||prefix.endsWith('__'+groupPath));
      });
      if(grouped.length)candidates=grouped;
    }
    if(candidates.length>1){
      const groupPaths=new Set(candidates.map(record=>Array.isArray(record.groupPath)?record.groupPath.map(normalize).join('/'):normalize(record.groupPath)));
      if(groupPaths.size>1&&!copyMatch)throw new Error('Ambiguous source-layer mapping for '+slot.name+'/'+attachmentName);
      candidates.sort((a,b)=>Number(b.sourceIndex)-Number(a.sourceIndex));
      if(copyNumber<=candidates.length)return candidates[copyNumber-1];
    }
    if(candidates.length!==1)throw new Error('Cannot map iMac attachment to one source record: '+slot.name+'/'+attachmentName);
    return candidates[0];
  }
  const api=Object.freeze({resolveSourceRecord});
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(typeof globalThis!=='undefined')globalThis.SAImacSourceMap=api;
})();
