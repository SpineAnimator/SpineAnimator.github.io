(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SpinePixelData = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function toRgba(source, widthValue, heightValue, layerName) {
    const label = String(layerName || 'unnamed layer');
    const width = Number(widthValue), height = Number(heightValue);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
        width < 1 || height < 1 || !source || !Number.isSafeInteger(source.length)) {
      throw Error('Invalid PSD pixel dimensions or data for ' + label + '.');
    }
    if (ArrayBuffer.isView(source) && source.BYTES_PER_ELEMENT !== 1) {
      throw Error('Unsupported PSD pixel sample depth for ' + label +
        ': expected 8-bit channel data.');
    }

    const pixelCount = width * height;
    const sampleCount = source.length;
    const channels = sampleCount / pixelCount;
    if (!Number.isSafeInteger(pixelCount) || ![1, 2, 3, 4].includes(channels)) {
      throw Error('Invalid PSD pixel buffer for ' + label + ': ' + sampleCount +
        ' bytes for ' + width + '×' + height +
        '; expected RGBA, RGB, grayscale-alpha or grayscale.');
    }

    const rgba = new Uint8ClampedArray(pixelCount * 4);
    if (channels === 4) {
      rgba.set(source);
      return rgba;
    }
    for (let pixel = 0; pixel < pixelCount; pixel++) {
      const input = pixel * channels, output = pixel * 4;
      if (channels === 3) {
        rgba[output] = source[input];
        rgba[output + 1] = source[input + 1];
        rgba[output + 2] = source[input + 2];
        rgba[output + 3] = 255;
      } else {
        const gray = source[input];
        rgba[output] = gray;
        rgba[output + 1] = gray;
        rgba[output + 2] = gray;
        rgba[output + 3] = channels === 2 ? source[input + 1] : 255;
      }
    }
    return rgba;
  }

  return Object.freeze({ toRgba });
});
