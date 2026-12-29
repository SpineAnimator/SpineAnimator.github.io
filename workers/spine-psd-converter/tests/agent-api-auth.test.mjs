import test from 'node:test';
import assert from 'node:assert/strict';
import { isAgentAuthorized, isAllowedUploadCaller, uploadOwnerMatches } from '../../workers/spine-psd-converter/worker.mjs';

const env={ALLOWED_ORIGIN:'https://spineanimator.github.io',SA_AGENT_API_TOKEN:'agent-secret-token-that-is-long-enough-123456'};
const request=(headers={})=>new Request('https://worker.example/api/uploads',{headers});

test('SA Agent bearer token authorizes server-side upload calls without browser Origin',()=>{
 assert.equal(isAgentAuthorized(request({authorization:'Bearer '+env.SA_AGENT_API_TOKEN}),env),true);
 assert.equal(isAgentAuthorized(request({authorization:'Bearer wrong-token'}),env),false);
 assert.equal(isAgentAuthorized(request(),env),false);
});

test('upload API accepts either the official site Origin or the server token',()=>{
 assert.equal(isAllowedUploadCaller(request({origin:env.ALLOWED_ORIGIN}),env),true);
 assert.equal(isAllowedUploadCaller(request({authorization:'Bearer '+env.SA_AGENT_API_TOKEN}),env),true);
 assert.equal(isAllowedUploadCaller(request({origin:'https://evil.example'}),env),false);
});

test('agent authorization does not depend on an IP address changing between chunk requests',()=>{
 const upload={ip:'198.51.100.1'};
 assert.equal(uploadOwnerMatches(request({authorization:'Bearer '+env.SA_AGENT_API_TOKEN}),upload,env),true);
 assert.equal(uploadOwnerMatches(request({'cf-connecting-ip':'203.0.113.2'}),upload,env),false);
 assert.equal(uploadOwnerMatches(request({'cf-connecting-ip':'198.51.100.1'}),upload,env),true);
});
