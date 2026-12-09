(function(root){
  'use strict';
  function premultipliedChannel(value, alpha, mode){
    return mode === 'premultiplied' ? value : value * alpha;
  }
  function compareRGBA(reference,candidate,options={}){
    if(!reference||!candidate||reference.length!==candidate.length||reference.length===0||reference.length%4!==0)
      throw new TypeError('RGBA pixel buffers must be non-empty and equal length');
    const meanTolerance=Number.isFinite(options.meanTolerance)?options.meanTolerance:0.02;
    const pixelTolerance=Number.isFinite(options.pixelTolerance)?options.pixelTolerance:0.02;
    const channelTolerance=Number.isFinite(options.channelTolerance)?options.channelTolerance:12;
    const referenceAlphaMode=options.referenceAlphaMode||'straight';
    const candidateAlphaMode=options.candidateAlphaMode||'straight';
    if(!['straight','premultiplied'].includes(referenceAlphaMode)||
       !['straight','premultiplied'].includes(candidateAlphaMode))
      throw new TypeError('RGBA alpha mode must be straight or premultiplied');
    let total=0,changed=0;
    const pixels=reference.length/4;
    for(let i=0;i<reference.length;i+=4){
      let max=0;
      const alphaA=reference[i+3]/255,alphaB=candidate[i+3]/255;
      for(let c=0;c<3;c++){
        const channelA=premultipliedChannel(reference[i+c],alphaA,referenceAlphaMode);
        const channelB=premultipliedChannel(candidate[i+c],alphaB,candidateAlphaMode);
        const delta=Math.abs(channelA-channelB);
        total+=delta;
        if(delta>max)max=delta;
      }
      const alphaDelta=Math.abs(reference[i+3]-candidate[i+3]);
      total+=alphaDelta;
      if(alphaDelta>max)max=alphaDelta;
      if(max>channelTolerance)changed++;
    }
    const meanAbsoluteError=total/(reference.length*255);
    const changedPixelRatio=changed/pixels;
    return {equivalent:meanAbsoluteError<=meanTolerance&&changedPixelRatio<=pixelTolerance,
      meanAbsoluteError,changedPixelRatio,pixels};
  }
  function describeLayerEffects(layers){
    return (Array.isArray(layers)?layers:[]).filter(layer=>
      (Array.isArray(layer.effects)&&layer.effects.length)||(Array.isArray(layer.masks)&&layer.masks.length)
    ).map(layer=>{
      const details=[];
      if(layer.effects?.length)details.push('effects: '+layer.effects.join(', '));
      if(layer.masks?.length)details.push('masks: '+layer.masks.join(', '));
      return String(layer.name||layer.id||'unnamed layer')+' ['+details.join('; ')+']';
    });
  }
  function inspectLayerRendering(layers){
    const blockedLayers=[];
    for(const layer of Array.isArray(layers)?layers:[]){
      if(layer?.renderingBaked===true) continue;
      const effects=Array.isArray(layer?.effects)?layer.effects:[];
      const masks=Array.isArray(layer?.masks)?layer.masks:[];
      if(effects.length||masks.length){
        const details=[];
        if(effects.length)details.push('effects: '+effects.join(', '));
        if(masks.length)details.push('masks: '+masks.join(', '));
        blockedLayers.push(String(layer.name||layer.id||'unnamed layer')+' ['+details.join('; ')+']');
      }
    }
    return {ready:blockedLayers.length===0,blockedLayers};
  }
  const api={compareRGBA,describeLayerEffects,inspectLayerRendering};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(root)root.SpineSourceComposition=api;
})(typeof globalThis!=='undefined'?globalThis:this);
