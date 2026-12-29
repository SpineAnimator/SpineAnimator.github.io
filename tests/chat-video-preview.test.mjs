import test from 'node:test';
import assert from 'node:assert/strict';
import Preview from '../chat-video-preview.js';

function element(tag){
  return {tag,children:[],style:{},classList:{add(){}},appendChild(node){this.children.push(node);},
    append(...nodes){this.children.push(...nodes);},prepend(...nodes){this.children.unshift(...nodes);},
    addEventListener(name,fn){this.listeners??={};this.listeners[name]=fn;},load(){this.loaded=true;},
    scrollIntoView(){this.scrolled=true;},querySelector(){return null;}};
}
function dom(){
  const document={body:{classList:{add(){}}},createElement:element};
  const history=element('history');
  return {document,history};
}
test('normalizes MP4 and WebM results while rejecting unsafe or unknown URLs',()=>{
  const videos=Preview.normalize({videos:[
    {animation:'win',format:'mp4',url:'https://cdn.example/win.mp4'},
    {animation:'win',format:'webm',url:'https://cdn.example/win.webm?sig=abc'},
    {animation:'bad',format:'mp4',url:'javascript:alert(1)'},
    {animation:'bad',format:'gif',url:'https://cdn.example/win.gif'}
  ]});
  assert.deepEqual(videos.map(v=>v.format),['mp4','webm']);
  assert.deepEqual(videos.map(v=>v.mime),['video/mp4','video/webm']);
});
test('renders playable MP4/WebM sources in the chat bubble after it is attached',()=>{
  const {document,history}=dom();
  const bubble=Preview.render([
    {animation:'win',format:'mp4',url:'https://cdn.example/win.mp4'},
    {animation:'win',format:'webm',url:'https://cdn.example/win.webm'}
  ],{document,history});
  assert.ok(bubble);
  assert.equal(history.children.length,1);
  const card=bubble.children[1];
  const video=card.children[1];
  assert.equal(video.tag,'video');
  assert.equal(video.controls,true);
  assert.equal(video.playsInline,true);
  assert.equal(video.children.length,2);
  assert.equal(video.loaded,true);
  assert.equal(card.children.filter(x=>x.tag==='a').length,2);
});
test('returns null when the renderer provides no safe playable format',()=>{
  const {document,history}=dom();
  assert.equal(Preview.render([{format:'mp4',url:'http://insecure.example/video.mp4'}],{document,history}),null);
  assert.equal(history.children.length,0);
});
