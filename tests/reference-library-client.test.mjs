import test from 'node:test';
import assert from 'node:assert/strict';
import Library from '../reference-library-client.js';

const index = {
  schema: 'sa.reference-library-index',
  version: 1,
  generatedAt: '2026-12-30T00:00:00Z',
  sourceCommit: 'a'.repeat(40),
  projects: [
    { id: 'victory-01', title: 'Victory celebration', projectCompleteness: 'complete',
      uploadedAt: '2026-12-29T00:00:00Z', summary: { spineVersion: '4.3.26', boneCount: 12,
        slotCount: 8, animations: ['win', 'idle'], animationCount: 2 } },
    { id: 'idle-02', title: 'Idle loop', projectCompleteness: 'incomplete',
      summary: { spineVersion: '4.3.26', boneCount: 4, slotCount: 3, animations: ['idle'] } }
  ]
};

test('search retrieves and sanitizes reference metadata without downloading project assets', async () => {
  let request;
  const adapter = Library.createReferenceLibraryAdapter({
    fetchImpl: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify(index), { status: 200,
        headers: { 'content-type': 'application/json' } });
    }
  });
  const result = await adapter.search({ query: 'victory', limit: 6 });
  assert.equal(result.status, 'ready');
  assert.equal(result.total, 1);
  assert.equal(result.entries[0].id, 'victory-01');
  assert.equal(result.entries[0].rights.sourceReuseAllowed, false);
  assert.equal(result.entries[0].rights.trainingEligible, false);
  assert.equal(request.init.credentials, 'omit');
  assert.equal(request.init.method, 'GET');
});

test('reference results are added to planner context as metadata-only inspiration', () => {
  const body = JSON.stringify({ description: 'make a victory animation', instructions: 'Preserve source layers.' });
  const result = { status: 'ready', total: 1, sourceCommit: 'a'.repeat(40), entries: [
    { id: 'victory-01', title: 'Victory celebration', projectCompleteness: 'complete',
      summary: { spineVersion: '4.3.26', boneCount: 12, slotCount: 8, animations: ['win', 'idle'] },
      skeletonPath: 'private/project.json', texturePaths: ['private/image.png'] }
  ] };
  const attached = JSON.parse(Library.attachToPlannerRequest(body, result));
  assert.equal(attached.referenceExamples.length, 1);
  assert.equal(attached.referenceExamples[0].title, 'Victory celebration');
  assert.match(attached.instructions, /rights are unverified/i);
  assert.match(attached.instructions, /do not copy source assets/i);
  assert.equal(JSON.stringify(attached.referenceExamples).includes('private/project.json'), false);
  assert.equal(JSON.stringify(attached.referenceExamples).includes('private/image.png'), false);
});

test('unavailable or empty reference search leaves planner request unchanged', () => {
  const body = JSON.stringify({ description: 'animate' });
  assert.equal(Library.attachToPlannerRequest(body, { status: 'unavailable', entries: [] }), body);
  assert.equal(Library.attachToPlannerRequest(body, { status: 'ready', entries: [] }), body);
});

test('reference result handoff is bounded and rejects malformed planner JSON', () => {
  const body = JSON.stringify({ description: 'animate' });
  const entries = Array.from({ length: 10 }, (_, i) => ({
    id: 'ref-' + i, title: 'Reference ' + i,
    summary: { animations: ['idle'], boneCount: 1, slotCount: 1 }
  }));
  const attached = JSON.parse(Library.attachToPlannerRequest(body, { status: 'ready', entries }));
  assert.equal(attached.referenceExamples.length, 6);
  assert.throws(() => Library.attachToPlannerRequest('{bad', { status: 'ready', entries }), /valid JSON/);
});

test('generator receives only compact reference metadata, never private project paths or assets', () => {
  const evidence = Library.toGeneratorEvidence({ status: 'ready', total: 1, sourceCommit: 'b'.repeat(40), entries: [
    { id: 'victory-01', title: 'Victory celebration', sourceRepository: 'vladleopold/spine',
      projectCompleteness: 'complete', skeletonPath: 'private/project.json',
      texturePaths: ['private/image.png'], previewUrl: 'https://example.test/preview.mp4',
      summary: { spineVersion: '4.3.26', boneCount: 12, slotCount: 8, animations: ['win'] } }
  ]});
  assert.equal(evidence.status, 'ready');
  assert.equal(evidence.entries[0].summary.animations[0], 'win');
  assert.equal(JSON.stringify(evidence).includes('private/project.json'), false);
  assert.equal(JSON.stringify(evidence).includes('private/image.png'), false);
  assert.equal(JSON.stringify(evidence).includes('preview.mp4'), false);
});

test('natural-language animation prompts match useful references after removing stopwords and applying motion synonyms', async () => {
  const adapter = Library.createReferenceLibraryAdapter({
    fetchImpl: async () => new Response(JSON.stringify(index), { status: 200 })
  });
  const result = await adapter.search({ query: 'create a winning animation', limit: 6 });
  assert.equal(result.status, 'ready');
  assert.equal(result.entries[0].id, 'victory-01');
});
