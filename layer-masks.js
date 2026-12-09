(function(root){
  'use strict';

  function clampByte(value, fallback) {
    return Number.isFinite(value) ? Math.max(0, Math.min(255, value)) : fallback;
  }

  function validPixels(image, label) {
    if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
        image.width < 1 || image.height < 1 || !image.data ||
        image.data.length !== image.width * image.height * 4) {
      throw new TypeError(label + ' must contain a dimensionally valid RGBA buffer');
    }
    return image;
  }

  function densityValue(mask, key) {
    const raw = mask[key];
    if (raw === undefined || raw === null) return 1;
    if (!Number.isFinite(raw) || raw < 0) throw new RangeError(key + ' must be a non-negative density');
    return Math.max(0, Math.min(1, raw > 1 ? raw / 255 : raw));
  }

  function readMaskPixels(mask, label) {
    if (mask.imageData) return validPixels(mask.imageData, label);
    if (mask.canvas && typeof mask.canvas.getContext === 'function') {
      const canvas = mask.canvas;
      return validPixels({
        width: canvas.width,
        height: canvas.height,
        data: canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      }, label);
    }
    throw new TypeError(label + ' has no decoded RGBA imageData or canvas');
  }

  function applyRasterMask(input) {
    const { data, width, height } = input || {};
    const options = input || {};
    const mask = options.mask;
    if (!mask || mask.disabled === true) return new Uint8ClampedArray(data);
    if (Number(mask.userMaskFeather || 0) > 0) throw new Error('Raster mask feather is not supported by the current exact renderer');
    const pixels = readMaskPixels(mask, 'Raster layer mask');
    const left = Number.isFinite(mask.left) ? mask.left : 0;
    const top = Number.isFinite(mask.top) ? mask.top : 0;
    const relative = mask.positionRelativeToLayer === true;
    const offsetX = relative ? left : left - (Number(options.layerLeft) || 0);
    const offsetY = relative ? top : top - (Number(options.layerTop) || 0);
    const fallback = clampByte(mask.defaultColor, 0);
    const density = densityValue(mask, 'userMaskDensity');
    const output = new Uint8ClampedArray(data);

    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const mx = x - offsetX, my = y - offsetY;
      let coverage = fallback;
      if (mx >= 0 && my >= 0 && mx < pixels.width && my < pixels.height) {
        coverage = pixels.data[(my * pixels.width + mx) * 4];
      }
      coverage = 255 - (255 - coverage) * density;
      const p = (y * width + x) * 4;
      output[p + 3] = Math.round(output[p + 3] * coverage / 255);
    }
    return output;
  }

  function drawVectorPath(context, path, layerLeft, layerTop) {
    const knots = Array.isArray(path.knots) ? path.knots : [];
    if (path.open === true || knots.length < 2) throw new Error('Open or incomplete vector mask paths are not supported');
    const first = knots[0]?.points;
    if (!Array.isArray(first) || first.length !== 6 || !first.every(Number.isFinite))
      throw new Error('Vector mask contains an invalid Bezier knot');
    context.beginPath();
    context.moveTo(first[2] - layerLeft, first[3] - layerTop);
    for (let i = 0; i < knots.length; i++) {
      const current = knots[i].points;
      const next = knots[(i + 1) % knots.length].points;
      if (!Array.isArray(current) || current.length !== 6 || !current.every(Number.isFinite) ||
          !Array.isArray(next) || next.length !== 6 || !next.every(Number.isFinite))
        throw new Error('Vector mask contains an invalid Bezier knot');
      context.bezierCurveTo(
        current[4] - layerLeft, current[5] - layerTop,
        next[0] - layerLeft, next[1] - layerTop,
        next[2] - layerLeft, next[3] - layerTop
      );
    }
    context.closePath();
  }

  function vectorCoverage(mask, width, height, options) {
    if (mask.disabled === true) return null;
    if (Number(mask.vectorMaskFeather || 0) > 0)
      throw new Error('Vector mask feather is not supported by the current exact renderer');
    const createCanvas = options.createCanvas;
    if (typeof createCanvas !== 'function') throw new Error('Vector mask rasterization requires a canvas factory');
    const layerLeft = Number(options.layerLeft) || 0;
    const layerTop = Number(options.layerTop) || 0;
    const coverage = new Float32Array(width * height);
    coverage.fill(mask.fillStartsWithAllPixels === true ? 1 : 0);
    for (const path of (mask.paths || [])) {
      const canvas = createCanvas();
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Vector mask canvas context is unavailable');
      drawVectorPath(context, path, layerLeft, layerTop);
      context.fillStyle = '#fff';
      context.fill(path.fillRule === 'non-zero' ? 'nonzero' : 'evenodd');
      const pixels = context.getImageData(0, 0, width, height).data;
      const operation = path.operation || 'combine';
      if (!['combine', 'subtract', 'intersect', 'exclude'].includes(operation))
        throw new Error('Unsupported vector mask boolean operation: ' + operation);
      for (let i = 0; i < coverage.length; i++) {
        const next = pixels[i * 4 + 3] / 255;
        const current = coverage[i];
        if (operation === 'combine') coverage[i] = current + next - current * next;
        else if (operation === 'subtract') coverage[i] = current * (1 - next);
        else if (operation === 'intersect') coverage[i] = current * next;
        else coverage[i] = current * (1 - next) + next * (1 - current);
      }
    }
    if (mask.invert === true) for (let i = 0; i < coverage.length; i++) coverage[i] = 1 - coverage[i];
    const density = densityValue(mask, 'vectorMaskDensity');
    if (density !== 1) for (let i = 0; i < coverage.length; i++) coverage[i] = 1 - (1 - coverage[i]) * density;
    return coverage;
  }

  function applyVectorMask(data, width, height, options) {
    const mask = options.mask;
    if (!mask || mask.disabled === true) return new Uint8ClampedArray(data);
    const coverage = vectorCoverage(mask, width, height, options);
    if (!coverage) return new Uint8ClampedArray(data);
    const output = new Uint8ClampedArray(data);
    for (let i = 0; i < coverage.length; i++) output[i * 4 + 3] = Math.round(output[i * 4 + 3] * coverage[i]);
    return output;
  }

  function rasterizeLayerMasks(input) {
    const { width, height } = input || {};
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        !input.data || input.data.length !== width * height * 4) {
      throw new TypeError('Layer mask input must contain a dimensionally valid RGBA buffer');
    }
    let data = new Uint8ClampedArray(input.data);
    const applied = [];
    for (const key of ['mask', 'realMask']) {
      const mask = input[key];
      if (!mask || mask.disabled === true) continue;
      data = applyRasterMask({ ...input, data, width, height, mask });
      applied.push(key);
    }
    if (input.vectorMask && input.vectorMask.disabled !== true) {
      data = applyVectorMask(data, width, height, { ...input, mask: input.vectorMask });
      applied.push('vectorMask');
    }
    return { data, applied };
  }

  const api = { applyRasterMask, applyVectorMask, rasterizeLayerMasks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SpineLayerMasks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
