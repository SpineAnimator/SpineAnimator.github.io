(function(root){
  'use strict';

  function isLayerVisible(layer,parentVisible=true){
    return parentVisible===true&&!!layer&&layer.hidden!==true;
  }

  function getLayerExclusionReason(layer,parentVisible=true,inheritedExcludedReason=null){
    if(inheritedExcludedReason)return inheritedExcludedReason;
    return isLayerVisible(layer,parentVisible)?null:'hidden-layer';
  }

  function shouldIncludeAttachment(layer,selectionOnly=false){
    return !!layer&&layer.visible===true&&(!selectionOnly||layer.selected===true);
  }

  const api=Object.freeze({isLayerVisible,getLayerExclusionReason,shouldIncludeAttachment});
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.SASourceVisibility=api;
})(typeof globalThis!=='undefined'?globalThis:this);
