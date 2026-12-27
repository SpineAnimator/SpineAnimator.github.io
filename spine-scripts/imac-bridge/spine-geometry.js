(() => {
  'use strict';
  function localMatrix(x=0,y=0,rotation=0,scaleX=1,scaleY=1,shearX=0,shearY=0){
    const angle=(rotation+shearX)*Math.PI/180;
    const second=(rotation+90+shearY)*Math.PI/180;
    return{a:Math.cos(angle)*scaleX,b:Math.sin(angle)*scaleX,
      c:Math.cos(second)*scaleY,d:Math.sin(second)*scaleY,tx:x,ty:y};
  }
  function multiply(parent,local){
    return{a:parent.a*local.a+parent.c*local.b,b:parent.b*local.a+parent.d*local.b,
      c:parent.a*local.c+parent.c*local.d,d:parent.b*local.c+parent.d*local.d,
      tx:parent.a*local.tx+parent.c*local.ty+parent.tx,
      ty:parent.b*local.tx+parent.d*local.ty+parent.ty};
  }
  function attachmentTransform(slot,attachment,bones,meta){
    const byName=new Map(bones.map(b=>[b.name,b])),cache=new Map(),visiting=new Set();
    function world(name){
      if(cache.has(name))return cache.get(name);
      if(visiting.has(name))throw new Error('Spine bone hierarchy contains a cycle.');
      visiting.add(name);
      const bone=byName.get(name);
      if(!bone)throw new Error('Spine JSON references a missing bone: '+name);
      const local=localMatrix(Number(bone.x)||0,Number(bone.y)||0,Number(bone.rotation)||0,
        bone.scaleX===undefined?1:Number(bone.scaleX),bone.scaleY===undefined?1:Number(bone.scaleY),
        Number(bone.shearX)||0,Number(bone.shearY)||0);
      const result=bone.parent?multiply(world(bone.parent),local):local;
      visiting.delete(name);cache.set(name,result);return result;
    }
    const bone=world(slot.bone);
    const local=localMatrix(Number(attachment.x)||0,Number(attachment.y)||0,
      Number(attachment.rotation)||0,attachment.scaleX===undefined?1:Number(attachment.scaleX),
      attachment.scaleY===undefined?1:Number(attachment.scaleY));
    const matrix=multiply(bone,local),width=Number(attachment.width),height=Number(attachment.height);
    if(!(width>0&&height>0))throw new Error('Spine attachment dimensions are invalid: '+slot.name);
    return{matrix,center:{x:meta.layoutCenterX+matrix.tx,y:meta.layoutCenterY-matrix.ty},width,height};
  }
  function attachmentBounds(slot,attachment,bones,meta){
    const transform=attachmentTransform(slot,attachment,bones,meta),m=transform.matrix,w=transform.width,h=transform.height;
    const xs=[],ys=[];
    for(const x of [-w/2,w/2])for(const y of [-h/2,h/2]){
      const worldX=m.a*x+m.c*y+m.tx,worldY=m.b*x+m.d*y+m.ty;
      xs.push(meta.layoutCenterX+worldX);ys.push(meta.layoutCenterY-worldY);
    }
    const left=Math.min(...xs),top=Math.min(...ys),right=Math.max(...xs),bottom=Math.max(...ys);
    return{x:left,y:top,width:right-left,height:bottom-top};
  }
  const api=Object.freeze({attachmentBounds,attachmentTransform});
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(typeof globalThis!=='undefined')globalThis.SASpineGeometry=api;
})();
