import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, mkdir, copyFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const UPSTREAM = 'https://github.com/Agamnentzar/ag-psd.git';
const COMMIT = 'f34bb69701c98f2af7f6ef2255c76b46798dccb0';
const VERSION = '34.2.5';

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ' failed with exit ' + result.status);
}
function patchOnce(source, marker, replacement, label) {
  const first = source.indexOf(marker);
  if (first < 0) throw new Error('ag-psd ' + VERSION + ' source anchor missing: ' + label);
  if (source.indexOf(marker, first + marker.length) >= 0) throw new Error('Ambiguous ag-psd source anchor: ' + label);
  return source.slice(0, first) + replacement + source.slice(first + marker.length);
}

const outputFlag = process.argv.indexOf('--output');
const output = outputFlag >= 0 ? process.argv[outputFlag + 1] : null;
if (!output) throw new Error('Usage: node spine-scripts/build-ag-psd.mjs --output <bundle-path>');

const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'sa-ag-psd-'));
const checkout = path.join(tempRoot, 'ag-psd');
try {
  run('git', ['clone', '--quiet', '--no-checkout', UPSTREAM, checkout], process.cwd());
  run('git', ['checkout', '--quiet', COMMIT], checkout);
  const packageJson = JSON.parse(await readFile(path.join(checkout, 'package.json'), 'utf8'));
  assert.equal(packageJson.name, 'ag-psd');
  assert.equal(packageJson.version, VERSION, 'Pinned commit must match ag-psd version');

  const psdPath = path.join(checkout, 'src/psd.ts');
  let psdSource = await readFile(psdPath, 'utf8');
  const psdReplacement = [
    "export type LayerEffectDescriptorType = 'dropShadow' | 'innerShadow' | 'outerGlow' | 'innerGlow' | 'bevel' | 'solidFill' | 'patternOverlay' | 'gradientOverlay' | 'satin' | 'stroke';",
    'export interface LayerEffectDescriptorOrderEntry {',
    '  type: LayerEffectDescriptorType;',
    '  index: number;',
    '  descriptorKey: string;',
    '}',
    '',
    'export interface LayerEffectsInfo {',
    '\t// Non-enumerable raw descriptor metadata; not a verified Photoshop paint-order contract.',
    '\tdescriptorStackOrder?: LayerEffectDescriptorOrderEntry[];'
  ].join('\n') + '\n';
  psdSource = patchOnce(psdSource, 'export interface LayerEffectsInfo {\n', psdReplacement, 'LayerEffectsInfo');
  await writeFile(psdPath, psdSource);

  const helperSource = [
    "import { LayerEffectDescriptorOrderEntry, LayerEffectDescriptorType } from './psd';",
    '',
    'type DescriptorEffectMapping = { type: LayerEffectDescriptorType; multiple: boolean };',
    'const EFFECT_DESCRIPTOR_KEYS: { [key: string]: DescriptorEffectMapping } = {',
    "  DrSh: { type: 'dropShadow', multiple: false },",
    "  dropShadowMulti: { type: 'dropShadow', multiple: true },",
    "  IrSh: { type: 'innerShadow', multiple: false },",
    "  innerShadowMulti: { type: 'innerShadow', multiple: true },",
    "  OrGl: { type: 'outerGlow', multiple: false },",
    "  IrGl: { type: 'innerGlow', multiple: false },",
    "  ebbl: { type: 'bevel', multiple: false },",
    "  SoFi: { type: 'solidFill', multiple: false },",
    "  solidFillMulti: { type: 'solidFill', multiple: true },",
    "  patternFill: { type: 'patternOverlay', multiple: false },",
    "  GrFl: { type: 'gradientOverlay', multiple: false },",
    "  gradientFillMulti: { type: 'gradientOverlay', multiple: true },",
    "  ChFX: { type: 'satin', multiple: false },",
    "  FrFX: { type: 'stroke', multiple: false },",
    "  frameFXMulti: { type: 'stroke', multiple: true },",
    '};',
    '',
    'export function getLayerEffectDescriptorOrder(info: any): LayerEffectDescriptorOrderEntry[] {',
    '  const order: LayerEffectDescriptorOrderEntry[] = [];',
    '  for (const descriptorKey of Object.keys(info || {})) {',
    '    const mapping = EFFECT_DESCRIPTOR_KEYS[descriptorKey];',
    '    if (!mapping) continue;',
    '    const value = info[descriptorKey];',
    '    if (value === undefined || value === null) continue;',
    '    const values = mapping.multiple ? value : [value];',
    "    if (!Array.isArray(values)) throw new Error('Expected effect descriptor array for ' + descriptorKey);",
    '    for (let index = 0; index < values.length; index++) order.push({ type: mapping.type, index, descriptorKey });',
    '  }',
    '  return order;',
    '}',
    ''
  ].join('\n');
  await writeFile(path.join(checkout, 'src/effectStackOrder.ts'), helperSource);

  const additionalPath = path.join(checkout, 'src/additionalInfo.ts');
  let additionalSource = await readFile(additionalPath, 'utf8');
  additionalSource = patchOnce(additionalSource,
    "import { fromByteArray, toByteArray } from 'base64-js';\n",
    "import { fromByteArray, toByteArray } from 'base64-js';\nimport { getLayerEffectDescriptorOrder } from './effectStackOrder';\n",
    'additionalInfo helper import');
  const parseStart = additionalSource.indexOf('export function parseEffects(info: Lfx2Descriptor & LmfxDescriptor, reader: PsdReader) {');
  if (parseStart < 0) throw new Error('parseEffects anchor missing');
  const parseEnd = additionalSource.indexOf('\nfunction parseKeyList', parseStart);
  if (parseEnd < 0) throw new Error('parseEffects end anchor missing');
  let parseFunction = additionalSource.slice(parseStart, parseEnd);
  parseFunction = patchOnce(parseFunction, '\tconst effects: LayerEffectsInfo = {};',
    '\t// Snapshot raw descriptor insertion order before normalization by effect type.\n\tconst descriptorStackOrder = getLayerEffectDescriptorOrder(info);\n\tconst effects: LayerEffectsInfo = {};',
    'parseEffects capture');
  parseFunction = patchOnce(parseFunction, '\treturn effects;',
    "\tObject.defineProperty(effects, 'descriptorStackOrder', {\n\t\tvalue: descriptorStackOrder, enumerable: false, configurable: false, writable: false,\n\t});\n\treturn effects;",
    'parseEffects metadata attachment');
  additionalSource = additionalSource.slice(0, parseStart) + parseFunction + additionalSource.slice(parseEnd);
  await writeFile(additionalPath, additionalSource);

  const testSource = [
    "import { expect } from 'chai';",
    "import { getLayerEffectDescriptorOrder } from '../effectStackOrder';",
    "describe('Photoshop effect descriptor order', () => {",
    "  it('preserves two Inner Shadows followed by Bevel before normalization', () => {",
    '    const descriptor: any = {',
    "      'Scl ': {}, masterFXSwitch: true, innerShadowMulti: [{}, {}], ebbl: {}",
    '    };',
    '    expect(getLayerEffectDescriptorOrder(descriptor)).eql([',
    "      { type: 'innerShadow', index: 0, descriptorKey: 'innerShadowMulti' },",
    "      { type: 'innerShadow', index: 1, descriptorKey: 'innerShadowMulti' },",
    "      { type: 'bevel', index: 0, descriptorKey: 'ebbl' }",
    '    ]);',
    '  });',
    "  it('preserves interleaved legacy and multi-effect keys', () => {",
    '    const descriptor: any = { FrFX: {}, IrSh: {}, GrFl: {}, frameFXMulti: [{}, {}], ChFX: {} };',
    '    expect(getLayerEffectDescriptorOrder(descriptor).map(item => item.type + ":" + item.index)).eql([',
    "      'stroke:0', 'innerShadow:0', 'gradientOverlay:0', 'stroke:0', 'stroke:1', 'satin:0'",
    '    ]);',
    '  });',
    "  it('ignores non-effect fields', () => {",
    "    expect(getLayerEffectDescriptorOrder({ masterFXSwitch: true, 'Scl ': {}, numModifyingFX: 0 })).eql([]);",
    '  });',
    '});',
    ''
  ].join('\n');
  await writeFile(path.join(checkout, 'src/test/effectStackOrder.spec.ts'), testSource);

  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock'], checkout);
  run('npm', ['run', 'build'], checkout);
  run(path.join(checkout, 'node_modules/.bin/mocha'), ['--timeout', '50000', 'dist/test/effectStackOrder.spec.js'], checkout);

  const bundlePath = path.join(checkout, 'dist/bundle.js');
  const bundle = await readFile(bundlePath, 'utf8');
  assert.ok(bundle.includes('descriptorStackOrder'), 'Browser bundle lacks descriptor metadata');
  assert.ok(bundle.includes('innerShadowMulti'), 'Browser bundle lacks multi-Inner-Shadow mapping');
  assert.ok(bundle.includes("Object.defineProperty(effects, 'descriptorStackOrder'"), 'Descriptor metadata must be non-enumerable');
  const resolvedOutput = path.resolve(process.cwd(), output);
  await mkdir(path.dirname(resolvedOutput), { recursive: true });
  await copyFile(bundlePath, resolvedOutput);
  await copyFile(path.join(checkout, 'LICENSE'), resolvedOutput.replace(/\.js$/i, '.LICENSE.txt'));
  console.log(JSON.stringify({ ok: true, upstream: 'ag-psd@' + VERSION, commit: COMMIT, tests: 3, output: resolvedOutput }));
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
