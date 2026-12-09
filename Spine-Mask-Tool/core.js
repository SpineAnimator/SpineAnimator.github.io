// Spine Mask Tool geometry and Spine JSON adapter. Client-side only, no external services.

// Apply eyedropper color rules to the current alpha/highlight selection.
// Includes are a union; exclusions always win. Each rule uses a weighted RGB
// distance so Option/Alt-click subtracts the sampled color without mutating
// the source silhouette.
export function applyColorSelection(baseMask, imageData, selections = []) {
  if (!baseMask || typeof baseMask.length !== "number") {
    throw new TypeError("A binary base mask is required.");
  }
  const width = Number(imageData?.width), height = Number(imageData?.height);
  const pixels = imageData?.data;
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || !pixels ||
      pixels.length !== width * height * 4 ||
      baseMask.length !== width * height) {
    throw new TypeError("Color selection image dimensions do not match the base mask.");
  }
  if (!Array.isArray(selections)) {
    throw new TypeError("Color selection rules must be an array.");
  }
  const rules = selections.map((rule, index) => {
    if (!rule || !["include", "exclude"].includes(rule.mode) ||
        !Array.isArray(rule.color) || rule.color.length !== 3 ||
        !rule.color.every(value => Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 255)) {
      throw new TypeError("Invalid eyedropper color rule at index " + index + ".");
    }
    const tolerance = Math.max(0, Math.min(255, Number(rule.tolerance ?? 24)));
    if (!Number.isFinite(tolerance)) throw new TypeError("Invalid color tolerance.");
    return { mode: rule.mode, color: rule.color.map(Number), tolerance, limit: tolerance * tolerance };
  });
  const included = rules.filter(rule => rule.mode === "include");
  const excluded = rules.filter(rule => rule.mode === "exclude");
  const result = new Uint8Array(baseMask);
  if (!rules.length) return result;
  const matches = (pixel, rule) => {
    const r = pixels[pixel * 4] - rule.color[0];
    const g = pixels[pixel * 4 + 1] - rule.color[1];
    const b = pixels[pixel * 4 + 2] - rule.color[2];
    return (0.299 * r * r + 0.587 * g * g + 0.114 * b * b) <= rule.limit;
  };
  for (let i = 0; i < result.length; i++) {
    if (!result[i]) continue;
    const allowed = !included.length || included.some(rule => matches(i, rule));
    const removed = excluded.some(rule => matches(i, rule));
    if (!allowed || removed) result[i] = 0;
  }
  return result;
}

export function normalizeSpineImagePath(original) {
  if (!original || typeof original !== "object" || Array.isArray(original)) {
    throw new TypeError("A Spine skeleton JSON object is required.");
  }
  const data = JSON.parse(JSON.stringify(original));
  data.skeleton ||= {};
  // Every exported project ZIP contains its texture pages in ./images/.
  // Absolute source-machine paths are never portable to another editor.
  data.skeleton.images = "./images/";
  return data;
}

export function imageMask(image, options = {}) {
  const w = image.width, h = image.height, total = w * h;
  if (!w || !h || total > 2400000) throw Error("Image too large (max 2.4 million analysis pixels).");
  const alpha = Math.min(254, Math.max(0, Number(options.alpha ?? 24)));
  const tolerance = Math.max(1, Number(options.tolerance ?? 48));
  const minArea = Math.max(1, Math.round(Number(options.minArea ?? 3)));
  const bridgeWidth = Math.max(1, Math.min(5, Number(options.bridgeWidth ?? 1)));
  const d = image.data, mask = new Uint8Array(total);
  let transparent = false;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { transparent = true; break; }
  const corners = [0, (w - 1) * 4, (h - 1) * w * 4, (total - 1) * 4];
  const bg = [0, 1, 2].map(c => Math.round(corners.reduce((s, p) => s + d[p + c], 0) / 4));
  const sq = tolerance * tolerance * 3;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    mask[i] = transparent ? (d[p + 3] >= alpha ? 1 : 0) :
      (((d[p] - bg[0]) ** 2 + (d[p + 1] - bg[1]) ** 2 + (d[p + 2] - bg[2]) ** 2) > sq ? 1 : 0);
  }
  // AI-agent mode: infer bright face material from the image itself.
  // No slider threshold is required; 3-class histogram segmentation separates
  // the dark extrusion, mid-tones and highlights from actual image pixels.
  const highlightRequested = options.highlightFaces === true;
  const sourceMask = new Uint8Array(mask);
  const hasColorSelections = Array.isArray(options.colorSelections) && options.colorSelections.length > 0;
  let highlight = {
    applied: false,
    reason: hasColorSelections ? "explicit_color_selection" : "disabled",
    weights: null,
    cutoff: 0
  };
  // Explicit artist color samples are authoritative; automatic highlight
  // segmentation must not remove colors before their include/exclude rules run.
  if (highlightRequested && !hasColorSelections) highlight = findLightFaces(d, mask, total);
  if (highlight.applied) mask.set(highlight.binary);
  if (hasColorSelections) {
    mask.set(applyColorSelection(sourceMask, { width: w, height: h, data: d }, options.colorSelections));
  }
  const colorSelectedMask = hasColorSelections ? new Uint8Array(mask) : null;
  let comps = regions(mask, w, h, 1);
  const componentsBeforeMinimumArea = comps.length;
  let removed = 0;
  const filterBelowMinimumArea = threshold => {
    let filtered = 0;
    for (const comp of comps) if (comp.pixels.length < threshold) {
      for (const p of comp.pixels) mask[p] = 0;
      filtered++;
    }
    removed += filtered;
    comps = regions(mask, w, h, 1);
  };
  let minimumAreaApplied = minArea;
  filterBelowMinimumArea(minimumAreaApplied);
  // Color sampling can isolate many tiny antialiased flecks that are valid
  // pixels but not useful independent Spine shapes. When the 150-shape limit
  // is exceeded, raise the minimum area conservatively until the mask becomes
  // tractable. This never restores excluded pixels: filtering only removes
  // components from the explicit color-selected result.
  if (comps.length > 150 && colorSelectedMask) {
    const autoMinimumAreaLimit = Math.min(128,
      Math.max(minArea, Math.ceil(total * 0.0001)));
    while (comps.length > 150 && minimumAreaApplied < autoMinimumAreaLimit) {
      minimumAreaApplied = Math.min(autoMinimumAreaLimit,
        Math.max(minimumAreaApplied + 1, Math.ceil(minimumAreaApplied * 1.75)));
      filterBelowMinimumArea(minimumAreaApplied);
    }
    if (comps.length > 150 || !comps.length) {
      mask.set(colorSelectedMask);
      comps = regions(mask, w, h, 1);
      throw Error("Too many disconnected shapes (over 150) remain after automatically raising minimum area to " +
        minimumAreaApplied + " px. Sample a broader color region or increase minimum area.");
    }
  }
  // Highlight extraction can turn many small highlights into disconnected
  // islands even when the original alpha silhouette is one valid component.
  // Fail closed to the original silhouette instead of rejecting an otherwise
  // usable layer or manufacturing hundreds of clipping bridges.
  // Never replace an explicit eyedropper selection with the unfiltered
  // alpha silhouette. If that color selection fragments into too many
  // components, fail closed below rather than silently restoring excluded pixels.
  if (comps.length > 150 && highlight.applied && !options.colorSelections?.length) {
    mask.set(sourceMask);
    highlight = { ...highlight, applied: false, reason: "geometry_fallback", weights: null };
    comps = regions(mask, w, h, 1);
    removed = 0;
    for (const comp of comps) if (comp.pixels.length < minArea) {
      for (const p of comp.pixels) mask[p] = 0;
      removed++;
    }
    comps = regions(mask, w, h, 1);
  }
  // Alpha-based masks can contain hundreds of isolated antialiasing specks.
  // Raise the threshold only when the Spine 150-component cap is exceeded.
  // Explicit eyedropper selections use their separate fail-closed filter above.
  if (comps.length > 150 && !colorSelectedMask) {
    const autoMinimumAreaLimit = Math.max(minArea, 8);
    if (minimumAreaApplied < autoMinimumAreaLimit) {
      const unfilteredMask = new Uint8Array(mask);
      const removedBeforeAutoFilter = removed;
      minimumAreaApplied = autoMinimumAreaLimit;
      filterBelowMinimumArea(minimumAreaApplied);
      if (!comps.length) {
        // Never let noise filtering erase an image made entirely of small marks.
        mask.set(unfilteredMask);
        comps = regions(mask, w, h, 1);
        removed = removedBeforeAutoFilter;
        minimumAreaApplied = minArea;
        throw Error("Over 150 disconnected shapes are smaller than the safe automatic limit is " +
          autoMinimumAreaLimit + " px. Select fewer details or adjust the artwork.");
      }
    }
    if (comps.length > 150) {
      throw Error("Too many disconnected shapes (over 150 remain after filtering components smaller than " +
        minimumAreaApplied + " px; safe automatic limit is " + autoMinimumAreaLimit +
        " px). Remove isolated noise or refine the selection.");
    }
  }
  // Visible silhouette is captured BEFORE any connector or inner-hole slit.
  // This is the only coverage map used for rendering second images. It prevents
  // even one pixel of the invisible single-clip routing geometry from appearing.
  const visibleMask = new Uint8Array(mask);
  const visibleAlpha = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i++) {
    if (!visibleMask[i]) continue;
    const baseAlpha = transparent ? d[i * 4 + 3] : 255;
    visibleAlpha[i] = highlight.applied ? Math.round(baseAlpha * highlight.weights[i] / 255) : baseAlpha;
  }
  if (!comps.length) throw Error("No opaque artwork found. Adjust alpha/background threshold.");
  if (comps.length > 150) throw Error("Too many disconnected shapes (over 150). Increase minimum area.");
  let bridges = 0;
  // Build a minimum-cost connected tree across the foreground islands.
  if (comps.length > 1) {
    const connected = new Set([0]);
    while (connected.size !== comps.length) {
      let best = null;
      for (let a = 0; a < comps.length; a++) if (connected.has(a)) {
        for (let b = 0; b < comps.length; b++) if (!connected.has(b)) {
          const as = samples(comps[a].border, 250), bs = samples(comps[b].border, 250);
          for (const u of as) for (const v of bs) {
            const dx = u % w - v % w, dy = Math.floor(u / w) - Math.floor(v / w);
            const dist = dx * dx + dy * dy;
            if (!best || dist < best.dist) best = { a, b, u, v, dist };
          }
        }
      }
      if (!best) throw Error("Unable to connect shapes.");
      paintLine(mask, w, h, best.u % w, Math.floor(best.u / w),
        best.v % w, Math.floor(best.v / w), 1, bridgeWidth);
      connected.add(best.b);
      bridges++;
    }
  }
  // Turn every enclosed background hole into a narrow slit to the exterior.
  // A clipping attachment supports ONE simple polygon, not explicit holes.
  // Ignore only tiny enclosed antialiasing pinholes. These can also form
  // where two islands meet after the connector tree is constructed.
  // Larger openings (eg letter counters) are always preserved.
  let filledPinholes = 0;
  for (const component of regions(mask, w, h, 0)) {
    if (component.touches || component.pixels.length > 2) continue;
    for (const p of component.pixels) mask[p] = 1;
    filledPinholes++;
  }
  let slits = 0, holeSeeds = [];
  for (let attempt = 0; attempt < 4; attempt++) {
    const back = regions(mask, w, h, 0);
    const outer = new Uint8Array(total);
    const exterior = back.filter(c => c.touches);
    for (const c of exterior) for (const p of c.pixels) outer[p] = 1;
    const holes = back.filter(c => !c.touches);
    if (!holes.length) break;
    if (holes.length > 200) throw Error("Over 200 internal holes; increase threshold.");
    let progress = 0;
    for (const hole of holes) {
      if (attempt === 0) holeSeeds.push(hole.pixels[Math.floor(hole.pixels.length / 2)]);
      const cut = safeSlit(hole, mask, outer, w, h);
      if (!cut) continue;
      paintSlit(mask, w, h, cut);
      slits++; progress++;
    }
    if (!progress) throw Error("Cannot safely join inner letter contours. Adjust settings.");
  }
  const remaining = regions(mask, w, h, 0).filter(c => !c.touches);
  if (remaining.length) throw Error("Internal holes remain unconnected: " + remaining.length);
  if (regions(mask, w, h, 1).length !== 1) throw Error("The shape is disconnected after bridging; increase bridge width.");
  const loops = traceBoundary(mask, w, h);
  if (loops.length !== 1) throw Error("Expected one continuous outline, received " + loops.length + ".");
  const raw = compressCollinear(loops[0]);
  let polygon = null;
  const desiredEpsilon = Math.max(0, Math.min(3, Number(options.simplify ?? 0.55)));
  // Never sacrifice hole exclusions or polygon simplicity for aggressive reduction.
  for (const eps of [desiredEpsilon, desiredEpsilon / 2, desiredEpsilon / 4, 0]) {
    const candidate = eps ? simplifyRing(raw, eps) : raw;
    if (candidate.length < 3) continue;
    if (candidate.length > 5000 || intersects(candidate)) continue;
    if (holeSeeds.some(p => pointInPolygon((p % w) + 0.5, Math.floor(p / w) + 0.5, candidate))) continue;
    polygon = candidate;
    break;
  }
  if (!polygon) throw Error("No simple, valid single-contour polygon could be formed.");
  // 30 live mobile skeletons x 240 vertices = 7,200 total clipping
  // vertices. This is a configurable agent-side concurrency assumption,
  // never a manual slider and never a guaranteed device-independent FPS.
  const simultaneous = Math.max(1, Math.min(120, Math.round(Number(options.concurrentSkeletons ?? 30) || 30)));
  const requestedVertexBudget = Number(options.vertexBudget);
  const vertexBudget = Number.isFinite(requestedVertexBudget) && requestedVertexBudget > 0
    ? Math.max(3, Math.min(240, Math.floor(requestedVertexBudget)))
    : Math.min(320, Math.max(80, Math.floor(7200 / simultaneous)));
  let optimized = reduceContourVertices(polygon, visibleAlpha, holeSeeds, d, w, h, vertexBudget, highlight.applied);
  const smoothingRequested = options.smoothContour !== false;
  let smoothingApplied = false, smoothingDisplacementPixels = 0, smoothingReason = smoothingRequested ? "quality_gate" : "disabled";
  if (optimized.qualityPassed && smoothingRequested && polygon.length >= 6) {
    const smoothed = smoothRing(polygon, 0.16);
    smoothingDisplacementPixels = smoothed.reduce((sum, point, index) =>
      sum + Math.hypot(point[0] - polygon[index][0], point[1] - polygon[index][1]), 0) / smoothed.length;
    const baseline = contourPixels(polygon, w, h);
    const simple = smoothed.length >= 3 && !intersects(smoothed) &&
      !holeSeeds.some(p => pointInPolygon((p % w) + 0.5, Math.floor(p / w) + 0.5, smoothed));
    if (simple) {
      const candidate = reduceContourVertices(smoothed, visibleAlpha, holeSeeds, d, w, h, vertexBudget, highlight.applied);
      const parity = candidate.qualityPassed
        ? evaluateMobileMask(candidate.points, baseline, visibleAlpha, holeSeeds, d, w, h, vertexBudget, highlight.applied)
        : null;
      if (parity) {
        optimized = { ...candidate, ...parity, before: optimized.before, accepted: true };
        smoothingApplied = true;
        smoothingReason = "accepted";
      } else smoothingReason = "coverage_or_geometry_guard";
    } else smoothingReason = "simple_polygon_or_counter_guard";
  }
  if (!optimized.qualityPassed && highlight.applied && !options.colorSelections?.length) {
    // The optional light-face contour can be too detailed for the aggregate
    // mobile budget even though the original alpha silhouette is still safe.
    // Retry against the full source alpha, preserving counters and all artwork.
    // Never do this after an explicit eyedropper choice: that would restore
    // pixels the artist deliberately excluded.
    const fallback = imageMask(image, { ...options, highlightFaces: false });
    fallback.stats.highlightRequested = true;
    fallback.stats.highlightApplied = false;
    fallback.stats.highlightReason = "mobile_quality_fallback";
    return fallback;
  }
  if (!optimized.qualityPassed) {
    throw Error("Mobile clipping budget (" + vertexBudget +
      " vertices at " + simultaneous + " skeletons) cannot preserve the selected shape safely. " +
      (optimized.optimizationTimedOut
        ? "Contour optimization reached its " + optimized.optimizationTimeLimitMs + " ms safety limit."
        : "No valid contour passed the light-face, silhouette and hole-preservation checks."));
  }
  polygon = optimized.points;
  return {
    points: polygon, analysisWidth: w, analysisHeight: h, binary: mask,
    visibleMask, visibleAlpha,
    stats: { vertices: polygon.length, mobileVertexBudget: vertexBudget,
      concurrentSkeletons: simultaneous, totalSceneClippingVertices: polygon.length * simultaneous,
      verticesBeforeOptimization: optimized.before,
      optimizationTimeLimitMs: optimized.optimizationTimeLimitMs,
      optimizationElapsedMs: optimized.optimizationElapsedMs,
      optimizationTimedOut: optimized.optimizationTimedOut,
      adaptiveSimplificationEpsilon: optimized.adaptiveSimplificationEpsilon || 0,
      vertexReductionPercent: Math.round(100 * (1 - polygon.length / optimized.before)),
      contourDriftPixels: optimized.drift, optimizationAccepted: optimized.accepted,
      darkLeakPixels: optimized.dark, darkLeakPercent: optimized.darkPercent,
      missingLightPixels: optimized.missing, missingLightPercent: optimized.missingPercent,
      innerHolesPreserved: optimized.holesPreserved, mobileQualityPassed: optimized.qualityPassed,
      shapes: comps.length, bridges, slits, filledPinholes, ignored: removed, transparent,
      componentsBeforeMinimumArea, minimumAreaRequested: minArea, minimumAreaApplied,
      minimumAreaFiltered: removed,
      smoothingRequested, smoothingApplied, smoothingDisplacementPixels: +smoothingDisplacementPixels.toFixed(4), smoothingReason,
      highlightRequested, highlightApplied: highlight.applied, highlightReason: highlight.reason, highlightCutoff: highlight.cutoff }
  };
}
// Mobile performance profile. 30 simultaneously visible skeletons share a
// 7,200 clipping-vertex budget. Geometry is optimized once at authoring time;
// no manual sliders or repeated per-frame optimization are added.
function contourPixels(points,w,h){
  const out=new Uint8Array(w*h);
  for(let y=0;y<h;y++){
    const yy=y+.5,xs=[];
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const a=points[i],b=points[j];
      if((a[1]>yy)===(b[1]>yy))continue;
      xs.push(a[0]+(yy-a[1])*(b[0]-a[0])/(b[1]-a[1]));
    }
    xs.sort((a,b)=>a-b);
    for(let j=0;j+1<xs.length;j+=2){
      const left=Math.max(0,Math.ceil(xs[j]-.5));
      const right=Math.min(w-1,Math.floor(xs[j+1]-.5));
      if(right>=left)out.fill(1,y*w+left,y*w+right+1);
    }
  }
  return out;
}
function optimizeMobilePolygon(base,visibleAlpha,holeSeeds,rgba,w,h,limit,darkWeight,protectHighlights,timeLimitMs){
  const n=base.length,prev=new Int32Array(n),next=new Int32Array(n);
  const alive=new Uint8Array(n).fill(1),versions=new Uint32Array(n);
  for(let i=0;i<n;i++){prev[i]=(i+n-1)%n;next[i]=(i+1)%n;}
  const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const holes=holeSeeds.map(t=>[t%w+.5,Math.floor(t/w)+.5]);
  const coverage=contourPixels(base,w,h);
  const isDark=new Uint8Array(w*h),isOpaque=new Uint8Array(w*h);
  for(let i=0;i<w*h;i++){
    const p=i*4;
    if(rgba[p+3]<=20)continue;
    isOpaque[i]=1;
    if(protectHighlights&&.2126*rgba[p]+.7152*rgba[p+1]+.0722*rgba[p+2]<50)isDark[i]=1;
  }
  const score=(i,covered)=>{
    if(covered){
      if(isDark[i])return darkWeight;
      if(visibleAlpha[i]>0)return -6;
      return isOpaque[i]?4:.15;
    }
    return visibleAlpha[i]>0?10:0;
  };
  const intersectsSegment=(a,b,c,d)=>{
    if(Math.max(a[0],b[0])<Math.min(c[0],d[0])||
      Math.max(c[0],d[0])<Math.min(a[0],b[0])||
      Math.max(a[1],b[1])<Math.min(c[1],d[1])||
      Math.max(c[1],d[1])<Math.min(a[1],b[1]))return false;
    const x=cross(a,b,c),y=cross(a,b,d),z=cross(c,d,a),t=cross(c,d,b);
    return (x>=0&&y<=0||x<=0&&y>=0)&&(z>=0&&t<=0||z<=0&&t>=0);
  };
  let count=n;
  function validChord(i){
    const l=prev[i],r=next[i],a=base[l],b=base[r],c=base[i];
    if(l===r||Math.abs(cross(a,c,b))<1e-7)return false;
    const det=cross(a,c,b);
    // Protect every real letter counter from being filled over.
    for(const p of holes){
      const u=cross(a,c,p)/det,v=cross(c,b,p)/det,t=cross(b,a,p)/det;
      if(u>=-1e-8&&v>=-1e-8&&t>=-1e-8)return false;
    }
    for(let j=0;j<n;j++){
      if(!alive[j])continue;
      const k=next[j];
      if(j===l||j===i||j===r||k===l||k===i||k===r)continue;
      if(intersectsSegment(a,b,base[j],base[k]))return false;
    }
    return true;
  }
  function trianglePixels(i,fn){
    const a=base[prev[i]],b=base[i],c=base[next[i]];
    const x0=Math.max(0,Math.ceil(Math.min(a[0],b[0],c[0])-.5));
    const x1=Math.min(w-1,Math.floor(Math.max(a[0],b[0],c[0])-.5));
    const y0=Math.max(0,Math.ceil(Math.min(a[1],b[1],c[1])-.5));
    const y1=Math.min(h-1,Math.floor(Math.max(a[1],b[1],c[1])-.5));
    const det=cross(a,b,c);
    if(Math.abs(det)<1e-8)return;
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      const point=[x+.5,y+.5];
      const u=cross(a,b,point)/det,v=cross(b,c,point)/det,t=cross(c,a,point)/det;
      if(u>1e-8&&v>1e-8&&t>1e-8)fn(y*w+x);
    }
  }
  const heap=[];
  function push(item){
    if(!item)return;
    let k=heap.length;heap.push(item);
    while(k>0){const p=(k-1)>>1;if(heap[p].cost<=item.cost)break;heap[k]=heap[p];k=p;}
    heap[k]=item;
  }
  function pop(){
    if(!heap.length)return null;
    const top=heap[0],last=heap.pop();
    if(!heap.length)return top;
    let k=0;
    while(k*2+1<heap.length){
      let child=k*2+1;
      if(child+1<heap.length&&heap[child+1].cost<heap[child].cost)child++;
      if(heap[child].cost>=last.cost)break;
      heap[k]=heap[child];k=child;
    }
    heap[k]=last;
    return top;
  }
  function candidate(i){
    if(!alive[i]||count<=3||!validChord(i))return null;
    let delta=0,pixels=0;
    trianglePixels(i,t=>{
      delta+=score(t,!coverage[t])-score(t,!!coverage[t]);
      pixels++;
    });
    return {i,cost:delta+Math.abs(cross(base[prev[i]],base[i],base[next[i]]))*.018,
      pixels,version:versions[i]};
  }
  for(let i=0;i<n;i++)push(candidate(i));
  const started=Date.now();
  while(count>limit&&heap.length&&Date.now()-started<timeLimitMs){
    const item=pop();
    if(!item||!alive[item.i]||versions[item.i]!==item.version)continue;
    const fresh=candidate(item.i);
    if(!fresh)continue;
    if(fresh.pixels!==item.pixels||Math.abs(fresh.cost-item.cost)>1e-5){
      versions[item.i]++;push(candidate(item.i));continue;
    }
    const i=item.i,l=prev[i],r=next[i];
    trianglePixels(i,t=>{coverage[t]^=1;});
    alive[i]=0;next[l]=r;prev[r]=l;count--;
    for(const j of [l,r,prev[l],next[r]]){
      if(alive[j]){versions[j]++;push(candidate(j));}
    }
  }
  const polygon=[];
  if(count>=3){
    let start=alive.indexOf(1),pos=start;
    do{
      polygon.push(base[pos]);
      pos=next[pos];
    }while(pos!==start&&polygon.length<=n);
  }
  const elapsedMs=Date.now()-started;
  return {points:polygon,elapsedMs,
    timedOut:count>limit&&heap.length>0&&elapsedMs>=timeLimitMs};
}
function evaluateMobileMask(polygon,baseline,visibleAlpha,holeSeeds,rgba,w,h,budget,protectHighlights){
  if(polygon.length>budget||polygon.length<3||intersects(polygon)||
     holeSeeds.some(t=>pointInPolygon(t%w+.5,Math.floor(t/w)+.5,polygon)))return null;
  const pixels=contourPixels(polygon,w,h);
  let darkTotal=0,dark=0,missing=0,extra=0,drift=0,lightTotal=0;
  for(let i=0;i<w*h;i++){
    const p=i*4,opaque=rgba[p+3]>20,highlight=visibleAlpha[i]>0;
    const low=protectHighlights&&opaque&&(.2126*rgba[p]+.7152*rgba[p+1]+.0722*rgba[p+2]<50);
    if(low)darkTotal++;
    if(highlight){lightTotal++;if(!pixels[i])missing++;}
    if(pixels[i]&&low)dark++;
    if(pixels[i]&&!highlight&&opaque&&!low)extra++;
    if(pixels[i]!==baseline[i])drift++;
  }
  const darkPct=darkTotal?dark/darkTotal*100:0;
  const missingPct=lightTotal?missing/lightTotal*100:0;
  if(darkPct>3||missingPct>7||extra>Math.ceil(lightTotal*.045)||
     drift>Math.ceil(w*h*.056))return null;
  return {points:polygon,dark,missing,drift,darkPercent:+darkPct.toFixed(2),
    missingPercent:+missingPct.toFixed(2),holesPreserved:true};
}
function reduceContourVertices(base,alpha,holeSeeds,rgba,w,h,budget,protectHighlights){
  const before=base.length;
  const initial=contourPixels(base,w,h);
  // High-detail contours need more than the former fixed 2.5 s to simplify.
  // Scale the one-shot, user-triggered optimizer with contour size, but cap
  // the synchronous work at 8 s to keep pathological inputs bounded.
  const timeLimitMs=Math.min(8000,Math.max(2500,Math.ceil(before*1.5)));
  const optimizationStarted=Date.now();
  if(before>budget){
    // Retry a few coarser simple polygons before vertex-by-vertex pruning.
    // Every candidate must pass the original raster parity, hole, highlight,
    // and self-intersection checks; no tolerance is accepted on geometry alone.
    for(const epsilon of [0.75,1,1.4,2,2.8,3.8,5,6.5,8,10,12,16]){
      const candidate=simplifyRing(base,epsilon);
      if(candidate.length>budget||candidate.length<3)continue;
      const evaluation=evaluateMobileMask(candidate,initial,alpha,holeSeeds,rgba,w,h,budget,protectHighlights);
      if(evaluation)return {
        ...evaluation,before,accepted:true,qualityPassed:true,
        adaptiveSimplificationEpsilon:epsilon,
        optimizationTimeLimitMs:timeLimitMs,
        optimizationElapsedMs:Date.now()-optimizationStarted,
        optimizationTimedOut:false
      };
    }
  }
  if(before<=budget){
    const accepted=evaluateMobileMask(base,initial,alpha,holeSeeds,rgba,w,h,budget,protectHighlights);
    return {points:base,before,drift:0,dark:accepted?.dark??0,
      darkPercent:accepted?.darkPercent??0,missing:accepted?.missing??0,
      missingPercent:accepted?.missingPercent??0,holesPreserved:!!accepted,
      qualityPassed:!!accepted,accepted:false,adaptiveSimplificationEpsilon:0,optimizationTimeLimitMs:timeLimitMs,
      optimizationElapsedMs:0,optimizationTimedOut:false};
  }
  // Cost: very high for including shadow pixels, high for removing a bright
  // face, moderate for including other opaque pixels, negligible outside alpha.
  // Try progressively stricter shadow penalties only when a candidate fails
  // the automatic visual-quality gate. All attempts share one total deadline.
  let lastOptimization={elapsedMs:0,timedOut:false};
  for(const darkWeight of (protectHighlights?[80,120,200]:[0])){
    const remaining=Math.max(0,timeLimitMs-(Date.now()-optimizationStarted));
    if(!remaining)break;
    const candidate=optimizeMobilePolygon(base,alpha,holeSeeds,rgba,w,h,budget,darkWeight,protectHighlights,remaining);
    lastOptimization=candidate;
    const evaluation=evaluateMobileMask(candidate.points,initial,alpha,holeSeeds,rgba,w,h,budget,protectHighlights);
    if(evaluation)return {...evaluation,before,accepted:true,qualityPassed:true,
      adaptiveSimplificationEpsilon:0,optimizationTimeLimitMs:timeLimitMs,optimizationElapsedMs:Date.now()-optimizationStarted,
      optimizationTimedOut:false};
  }
  const elapsedMs=Date.now()-optimizationStarted;
  return {points:base,before,drift:0,dark:0,darkPercent:0,missing:0,
    missingPercent:0,holesPreserved:false,accepted:false,qualityPassed:false,
    adaptiveSimplificationEpsilon:0,optimizationTimeLimitMs:timeLimitMs,optimizationElapsedMs:elapsedMs,
    optimizationTimedOut:lastOptimization.timedOut||elapsedMs>=timeLimitMs};
}
// Histogram-driven segmentation; all image processing takes place in browser
// memory. This function does not upload or retain source pixels.
function findLightFaces(rgba, foreground, count) {
  const hist = new Uint32Array(256);
  const strength = new Uint8Array(count);
  let used = 0;
  for (let i = 0; i < count; i++) {
    if (!foreground[i]) continue;
    const p = i*4, r=rgba[p], g=rgba[p+1], b=rgba[p+2];
    const luminance=0.2126*r + 0.7152*g + 0.0722*b;
    // Green-channel contribution distinguishes illuminated gold faces from
    // red-brown extrusion while remaining compatible with grayscale lettering.
    const value = Math.min(255, Math.max(0, Math.round(0.62*luminance+0.38*g)));
    strength[i] = value; hist[value]++; used++;
  }
  if (used < 32) return {applied:false, reason:"insufficient_foreground"};
  let low=0, high=255;
  while (low<255&&!hist[low])low++;
  while (high>0&&!hist[high])high--;
  if (high-low<28) return {applied:false, reason:"uniform_light"};
  const weight=new Float64Array(256), sum=new Float64Array(256);
  let w=0, s=0;
  for(let i=0;i<256;i++){w+=hist[i];s+=hist[i]*i;weight[i]=w;sum[i]=s;}
  // Optimal three-class thresholds, a parameter-free multi-Otsu partition.
  let best=-Infinity, tDark=low, tLight=high;
  for(let a=low+3;a<high-7;a++){
    const wa=weight[a];if(wa<used*.015)continue;
    const sa=sum[a];
    for(let b=a+5;b<high-2;b++){
      const wb=weight[b]-wa,wc=used-weight[b];
      if(wb<used*.025 || wc<used*.025)continue;
      const sb=sum[b]-sa,sc=s-sum[b];
      const score=(sa*sa/wa)+(sb*sb/wb)+(sc*sc/wc);
      if(score>best){best=score;tDark=a;tLight=b;}
    }
  }
  if(!Number.isFinite(best))return {applied:false,reason:"low_contrast"};
  const cutoff=Math.max(0,Math.min(254,Math.round(tDark+(tLight-tDark)*.10)));
  const binary=new Uint8Array(count),weights=new Uint8Array(count);
  let selected=0;
  for(let i=0;i<count;i++){
    if(!foreground[i])continue;
    const v=strength[i];
    if(v<=cutoff)continue;
    binary[i]=1;selected++;
    // 4-unit soft boundary reduces jagged edge flicker without admitting
    // dark-shadow regions or allowing any alpha on routing bridges.
    weights[i]=Math.min(255,Math.round(255*(v-cutoff)/5));
  }
  if(selected<Math.max(24,used*.12))return {applied:false,reason:"low_highlight_coverage"};
  if(selected>used*.985)return {applied:false,reason:"already_bright"};
  return {applied:true,reason:"auto_three_class",binary,weights,cutoff};
}
function samples(a, max) {
  if (a.length <= max) return a;
  const out = []; for (let i = 0; i < max; i++) out.push(a[Math.floor(i * a.length / max)]);
  return out;
}
function regions(pixels, w, h, wanted) {
  const seen = new Uint8Array(w * h), found = [], n = pixels.length;
  for (let start = 0; start < n; start++) {
    if (seen[start] || pixels[start] !== wanted) continue;
    const q = [start]; seen[start] = 1;
    let touches = false;
    const border = [];
    for (let k = 0; k < q.length; k++) {
      const p = q[k], x = p % w, y = (p / w) | 0;
      if (!x || !y || x === w - 1 || y === h - 1) touches = true;
      const neighbors = [];
      if (x) neighbors.push(p - 1);
      if (x < w - 1) neighbors.push(p + 1);
      if (y) neighbors.push(p - w);
      if (y < h - 1) neighbors.push(p + w);
      if (neighbors.length < 4 || neighbors.some(t => pixels[t] !== wanted)) border.push(p);
      for (const t of neighbors) if (!seen[t] && pixels[t] === wanted) { seen[t] = 1; q.push(t); }
    }
    found.push({ pixels: q, border, touches });
  }
  return found;
}
function paintLine(mask, w, h, x1, y1, x2, y2, value, width) {
  let x = x1, y = y1, dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
  const sx = x1 < x2 ? 1 : -1, sy = y1 < y2 ? 1 : -1;
  let err = dx - dy;
  const radius = width / 2;
  while (true) {
    for (let yy = Math.max(0, Math.floor(y - radius)); yy <= Math.min(h - 1, Math.ceil(y + radius)); yy++)
      for (let xx = Math.max(0, Math.floor(x - radius)); xx <= Math.min(w - 1, Math.ceil(x + radius)); xx++)
        if ((xx - x) ** 2 + (yy - y) ** 2 <= Math.max(0.26, radius * radius + 0.25)) mask[yy * w + xx] = value;
    if (x === x2 && y === y2) break;
    const e2 = err * 2;
    let horizontal = false;
    if (e2 > -dy) { err -= dy; x += sx; horizontal = true; }
    if (e2 < dx) {
      // One-pixel bridges must remain 4-connected even on diagonal routes.
      if (horizontal && x >= 0 && x < w && y >= 0 && y < h) mask[y * w + x] = value;
      err += dx; y += sy;
    }
  }
}
export function safeSlit(hole, mask, outside, w, h) {
  const candidates = [], seen = new Set();
  // First try cheap cardinal cuts. Every candidate is validated against
  // foreground connectivity before it can be used.
  for (const p of samples(hole.border, 650)) {
    const x = p % w, y = (p / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let xx = x + dx, yy = y + dy, solid = 0;
      while (xx >= 0 && xx < w && yy >= 0 && yy < h && solid < 350) {
        const index = yy * w + xx;
        if (!mask[index]) {
          if (outside[index] && solid) {
            const key = [x, y, xx, yy].join(":");
            if (!seen.has(key)) {
              seen.add(key);
              candidates.push({ x1: x, y1: y, x2: xx, y2: yy, solid });
            }
          }
          break;
        }
        solid++; xx += dx; yy += dy;
      }
    }
  }
  candidates.sort((a, b) => a.solid - b.solid);
  for (const cut of candidates) {
    const trial = new Uint8Array(mask);
    paintLine(trial, w, h, cut.x1, cut.y1, cut.x2, cut.y2, 0, 1);
    if (regions(trial, w, h, 1).length === 1) return cut;
  }

  // A straight ray is not always available: counters can sit behind curved
  // letter strokes or other enclosed cavities. Search a 4-connected route
  // through the foreground instead. A route is accepted only if removing it
  // leaves the entire foreground connected, so narrow glyph joins are not cut.
  const total = w * h;
  const previous = new Int32Array(total);
  previous.fill(-1);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  for (const p of samples(hole.border, 2048)) {
    const x = p % w, y = (p / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
      const index = yy * w + xx;
      if (mask[index] && previous[index] === -1) {
        previous[index] = -2;
        queue[tail++] = index;
      }
    }
  }
  let visited = 0, testedGoals = 0;
  const visitLimit = Math.min(total, 400000);
  const goalLimit = 96;
  while (head < tail && visited < visitLimit && testedGoals < goalLimit) {
    const current = queue[head++];
    visited++;
    const x = current % w, y = (current / w) | 0;
    let reachesOutside = false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && xx < w && yy >= 0 && yy < h && outside[yy * w + xx]) {
        reachesOutside = true;
        break;
      }
    }
    if (reachesOutside) {
      const path = [];
      for (let at = current; at >= 0; at = previous[at]) path.push(at);
      const trial = new Uint8Array(mask);
      for (const pixel of path) trial[pixel] = 0;
      testedGoals++;
      if (regions(trial, w, h, 1).length === 1) {
        const first = path[path.length - 1], last = path[0];
        return {
          x1: first % w, y1: (first / w) | 0,
          x2: last % w, y2: (last / w) | 0,
          solid: path.length, path
        };
      }
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
      const next = yy * w + xx;
      if (mask[next] && previous[next] === -1) {
        previous[next] = current;
        queue[tail++] = next;
      }
    }
  }
  return null;
}
function paintSlit(mask, w, h, cut) {
  if (Array.isArray(cut.path)) {
    for (const pixel of cut.path) mask[pixel] = 0;
    return;
  }
  paintLine(mask, w, h, cut.x1, cut.y1, cut.x2, cut.y2, 0, 1);
}
function traceBoundary(mask, w, h) {
  const edges = [], starts = new Map();
  function add(x, y, xx, yy, dir) {
    const e = { x, y, xx, yy, dir }, idx = edges.push(e) - 1;
    const key = y * (w + 1) + x;
    if (!starts.has(key)) starts.set(key, []);
    starts.get(key).push(idx);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!mask[p]) continue;
    if (!y || !mask[p - w]) add(x, y, x + 1, y, 0);
    if (x === w - 1 || !mask[p + 1]) add(x + 1, y, x + 1, y + 1, 1);
    if (y === h - 1 || !mask[p + w]) add(x + 1, y + 1, x, y + 1, 2);
    if (!x || !mask[p - 1]) add(x, y + 1, x, y, 3);
  }
  const used = new Uint8Array(edges.length), loops = [];
  for (let k = 0; k < edges.length; k++) {
    if (used[k]) continue;
    let at = k, loop = [], steps = 0;
    while (true) {
      const e = edges[at]; used[at] = 1; loop.push([e.x, e.y]);
      if (e.xx === edges[k].x && e.yy === edges[k].y) break;
      const opts = (starts.get(e.yy * (w + 1) + e.xx) || []).filter(t => !used[t]);
      opts.sort((a, b) => ((edges[a].dir - e.dir + 4) % 4) - ((edges[b].dir - e.dir + 4) % 4));
      if (!opts.length) throw Error("Found an open boundary; modify bridge width.");
      at = opts[0];
      if (++steps > edges.length) throw Error("Boundary traversal overflow.");
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}
function compressCollinear(a) {
  const out = [];
  for (let i = 0; i < a.length; i++) {
    const p = a[(i + a.length - 1) % a.length], q = a[i], r = a[(i + 1) % a.length];
    if ((q[0] - p[0]) * (r[1] - q[1]) !== (q[1] - p[1]) * (r[0] - q[0])) out.push(q);
  }
  return out;
}

// A conservative cyclic Laplacian pass removes pixel-scale stair-stepping.
// The caller accepts it only after polygon, counter and raster-coverage checks.
function smoothRing(points, strength = 0.16) {
  if (!Array.isArray(points) || points.length < 6) return points;
  const amount = Math.max(0, Math.min(0.2, Number(strength) || 0));
  if (!amount) return points.map(point => point.slice());
  return points.map((point, index) => {
    const previous = points[(index + points.length - 1) % points.length];
    const next = points[(index + 1) % points.length];
    return [
      point[0] * (1 - 2 * amount) + (previous[0] + next[0]) * amount,
      point[1] * (1 - 2 * amount) + (previous[1] + next[1]) * amount
    ];
  });
}
function simplifyRing(points, eps) {
  if (points.length < 6) return points;
  const half = Math.floor(points.length / 2);
  const left = rdp(points.slice(0, half + 1), eps);
  const right = rdp(points.slice(half).concat([points[0]]), eps);
  return left.slice(0, -1).concat(right.slice(0, -1));
}
function rdp(points, eps) {
  if (points.length <= 2) return points;
  const [ax, ay] = points[0], [bx, by] = points[points.length - 1];
  const l2 = (bx - ax) ** 2 + (by - ay) ** 2;
  let largest = -1, idx = -1;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l2)) : 0;
    const distance = Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay));
    if (distance > largest) { largest = distance; idx = i; }
  }
  if (largest <= eps) return [points[0], points[points.length - 1]];
  return rdp(points.slice(0, idx + 1), eps).slice(0, -1).concat(rdp(points.slice(idx), eps));
}
function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++)
    if (((points[i][1] > y) !== (points[j][1] > y)) &&
        x < (points[j][0] - points[i][0]) * (y - points[i][1]) / (points[j][1] - points[i][1]) + points[i][0])
      inside = !inside;
  return inside;
}
function intersects(points) {
  const n = points.length;
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = points[j], d = points[(j + 1) % n];
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) ||
          Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
          Math.max(a[1], b[1]) < Math.min(c[1], d[1]) ||
          Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
      const c1 = cross(a,b,c), c2 = cross(a,b,d), c3 = cross(c,d,a), c4 = cross(c,d,b);
      if ((c1 === 0 && c2 === 0 && c3 === 0 && c4 === 0) ||
          ((c1 >= 0 && c2 <= 0 || c1 <= 0 && c2 >= 0) &&
           (c3 >= 0 && c4 <= 0 || c3 <= 0 && c4 >= 0))) return true;
    }
  }
  return false;
}
// Resolve Spine region paths against imported image filenames. Exact matches
// take precedence; * and ? are supported for wildcard paths. Ambiguous patterns
// fail closed so the tool never masks a different attachment by accident.
function normalizedTextureName(value) {
  const leaf = String(value ?? "").trim().replaceAll("\\", "/").split("/").pop();
  const dot = leaf.lastIndexOf(".");
  const extension = dot >= 0 ? leaf.slice(dot).toLowerCase() : "";
  const imageExtensions = [".png", ".jpg", ".jpeg", ".webp"];
  return (imageExtensions.includes(extension) ? leaf.slice(0, dot) : leaf).toLowerCase();
}
function textureGlobRegex(pattern) {
  const regexMeta = new Set([".", "+", "^", "$", "(", ")", "|", "{", "}", "[", "]", "\\"]);
  let expression = "";
  for (const character of pattern) {
    if (character === "*") expression += ".*";
    else if (character === "?") expression += ".";
    else expression += regexMeta.has(character) ? "\\" + character : character;
  }
  return new RegExp("^" + expression + "$", "i");
}
export function findSpineTextureIndex(choice, textureNames) {
  if (!choice || typeof choice !== "object" || !Array.isArray(textureNames))
    throw new TypeError("A Spine region and an array of imported texture names are required.");
  const files = textureNames.map((value, index) => {
    const name = String(typeof value === "string" ? value : value?.name ?? "");
    return { index, name, key: normalizedTextureName(name) };
  }).filter(file => file.name && file.key);
  const patterns = [...new Set([choice.path, choice.attachment]
    .filter(value => typeof value === "string" && value.trim()))];

  // Prefer exact path/attachment matches before interpreting glob characters.
  for (const value of patterns) {
    const key = normalizedTextureName(value);
    const matches = files.filter(file => file.key === key);
    if (matches.length > 1)
      throw new Error('Multiple imported textures have the same Spine region name "' + value + '": ' +
        matches.map(file => file.name).join(", "));
    if (matches.length === 1) return matches[0].index;
  }

  for (const value of patterns) {
    const pattern = normalizedTextureName(value);
    if (!pattern.includes("*") && !pattern.includes("?")) continue;
    const regex = textureGlobRegex(pattern);
    const matches = files.filter(file => regex.test(file.key));
    if (matches.length > 1)
      throw new Error('Spine texture path pattern "' + value + '" matches multiple imported textures: ' +
        matches.map(file => file.name).join(", ") + ". Import the exact region image or choose a specific texture.");
    if (matches.length === 1) return matches[0].index;
  }
  return -1;
}

export function availableRegions(json) {
  const result = [];
  if (!json || !Array.isArray(json.slots)) return result;
  const skins = Array.isArray(json.skins) ? json.skins :
    Object.entries(json.skins || {}).map(([name, attachments]) => ({ name, attachments }));
  for (const skin of skins) for (const [slot, names] of Object.entries(skin.attachments || {}))
    for (const [attachment, data] of Object.entries(names || {}))
      if (!data.type || data.type === "region") result.push({
        skin: skin.name || "default", slot, attachment, path: data.path || attachment, data
      });
  return result;
}

// Return an index only when the selection has exactly one well-formed region.
// Accept both raw region objects and the { choiceIndex, choice } tree entries
// used by the UI; multiple regions always require an explicit user choice.
export function getUnambiguousRegionIndex(regions) {
  if (!Array.isArray(regions) || regions.length !== 1) return -1;
  const region = regions[0]?.choice || regions[0];
  if (!region ||
      typeof region.slot !== "string" || !region.slot.trim() ||
      typeof region.attachment !== "string" || !region.attachment.trim() ||
      typeof region.path !== "string" || !region.path.trim()) return -1;
  return 0;
}
export function maskVertices(points, sourceW, sourceH, region = {}) {
  const width = Number(region.width) || sourceW, height = Number(region.height) || sourceH;
  const x = Number(region.x) || 0, y = Number(region.y) || 0;
  const sx = Number(region.scaleX ?? 1), sy = Number(region.scaleY ?? 1);
  const r = (Number(region.rotation) || 0) * Math.PI / 180;
  const c = Math.cos(r), s = Math.sin(r), out = [];
  for (const [px, py] of points) {
    const lx = (px / sourceW - 0.5) * width * sx;
    const ly = (0.5 - py / sourceH) * height * sy;
    out.push(round(x + c * lx - s * ly), round(y + s * lx + c * ly));
  }
  return out;
}
const round = n => Math.round(n * 10000) / 10000;

// Remove only validated tool-owned auto_mask slots from a cloned Spine export.
// All original data is preserved; ambiguous prefix matches fail closed.
function removeGeneratedMasks(data) {
  const slots = Array.isArray(data.slots) ? data.slots : [];
  const generated = slots.map((slot, index) => ({ slot, index }))
    .filter(({ slot }) => slot.name?.startsWith("auto_mask_"));
  if (!generated.length) return [];

  const skins = Array.isArray(data.skins)
    ? data.skins
    : Object.values(data.skins || {}).map(attachments => ({ attachments }));
  const attachmentsFor = skin => skin.attachments || skin;

  for (const { slot, index } of generated) {
    if (slot.attachment !== "clip")
      throw Error("A generated-mask slot is not a clipping attachment; refusing unsafe cleanup.");
    let found = false, endName = null;
    for (const skin of skins) {
      const entry = attachmentsFor(skin)?.[slot.name];
      if (!entry) continue;
      const keys = Object.keys(entry);
      if (keys.length !== 1 || keys[0] !== "clip" || entry.clip?.type !== "clipping")
        throw Error("A generated-mask slot contains non-clipping or user attachments; refusing unsafe cleanup.");
      const end = String(entry.clip.end || "");
      const targetIndex = slots.findIndex(candidate => candidate.name === end);
      // The slot name records the intended target even when a previous export
      // accidentally changed clip.end to a different valid slot (legacy
      // hotspot repair). Verify the suffix against an actual non-generated
      // project slot, not against the possibly corrupted clip.end value.
      const generatedNameMatches = slot.name === "auto_mask_multi" ||
        slots.some(candidate => {
          if (!candidate?.name || candidate.name === slot.name ||
              candidate.name.startsWith("auto_mask_")) return false;
          const base = "auto_mask_" + candidate.name.replace(/[^a-zA-Z0-9_]/g, "_");
          return slot.name === base || slot.name.startsWith(base + "_");
        });
      if (!end || targetIndex <= index || !generatedNameMatches)
        throw Error("A generated-mask attachment does not match a later target slot; refusing unsafe cleanup.");
      if (endName !== null && endName !== end)
        throw Error("Generated-mask skin variants target different slots; refusing unsafe cleanup.");
      endName = end;
      found = true;
    }
    if (!found)
      throw Error("A generated clipping attachment is missing from skins; refusing unsafe cleanup.");
  }

  const oldSlots = slots.slice();
  const removed = new Set(generated.map(({ index }) => index));
  const retained = oldSlots.filter((_, index) => !removed.has(index));
  if (!retained.length)
    throw Error("Cannot replace generated masks because the project has no original target slots.");

  const removedBefore = index => {
    let count = 0;
    for (const removedIndex of removed) if (removedIndex < index) count++;
    return count;
  };
  const mapPosition = index => Math.max(0,
    Math.min(retained.length - 1, index - removedBefore(index)));

  for (const skin of skins) {
    const attachments = attachmentsFor(skin);
    for (const { slot } of generated) delete attachments[slot.name];
  }
  slots.splice(0, slots.length, ...retained);

  for (const animation of Object.values(data.animations || {})) {
    for (const frame of animation.drawOrder || animation.draworder || []) {
      if (!Array.isArray(frame.offsets)) continue;
      const remapped = [];
      for (const offset of frame.offsets) {
        const from = oldSlots.findIndex(slot => slot.name === offset.slot);
        if (from < 0 || removed.has(from)) continue;
        const delta = Number(offset.offset ?? 0);
        if (!Number.isInteger(delta))
          throw Error("A draw-order animation has a non-integer offset; refusing unsafe mask cleanup.");
        const destination = from + delta;
        if (destination < 0 || destination >= oldSlots.length)
          throw Error("A draw-order animation points outside the slot list; refusing unsafe mask cleanup.");
        remapped.push({
          ...offset,
          offset: mapPosition(destination) - mapPosition(from)
        });
      }
      frame.offsets = remapped;
    }
  }
  return generated.map(({ slot }) => slot.name);
}

export function exportJson(original, target, points, sourceW, sourceH) {
  const data = original ? normalizeSpineImagePath(original) : {
    skeleton: { spine: "4.3.26", x: -sourceW / 2, y: -sourceH / 2, width: sourceW, height: sourceH, images: "./images/" },
    bones: [{ name: "root" }],
    slots: [{ name: "image", bone: "root", attachment: "image" }],
    skins: [{ name: "default", attachments: {
      image: { image: { type: "region", path: "image", width: sourceW, height: sourceH } }
    }}]
  };
  if (!Array.isArray(data.slots) || !data.slots.length) throw Error("Skeleton has no slots.");
  const selected = target || { slot: "image", attachment: "image", skin: "default", data: { width: sourceW, height: sourceH } };
  removeGeneratedMasks(data);
  const ix = data.slots.findIndex(s => s.name === selected.slot);
  if (ix < 0) throw Error("Selected slot does not exist.");
  const slot = data.slots[ix];
  const base = "auto_mask_" + selected.slot.replace(/[^a-zA-Z0-9_]/g, "_");
  let name = base, suffix = 1;
  while (data.slots.some(s => s.name === name)) name = base + "_" + (suffix++);
  const values = maskVertices(points, sourceW, sourceH, selected.data);
  data.slots.splice(ix, 0, { name, bone: slot.bone, attachment: "clip" });
  const clip = { type: "clipping", end: selected.slot, vertexCount: points.length,
    vertices: values, color: "ff9911ff" };
  if (Array.isArray(data.skins)) {
    let skin = data.skins.find(s => s.name === selected.skin);
    if (!skin) { skin = { name: selected.skin || "default", attachments: {} }; data.skins.push(skin); }
    skin.attachments ||= {}; skin.attachments[name] = { clip };
    if (skin.name !== "default") {
      let def = data.skins.find(s => s.name === "default");
      if (def) { def.attachments ||= {}; def.attachments[name] = { clip }; }
    }
  } else {
    data.skins ||= {}; data.skins[selected.skin || "default"] ||= {};
    data.skins[selected.skin || "default"][name] = { clip };
  }
  return { json: data, slot: name };
}


// Build one clipping attachment spanning the first through last manually selected draw-order slot.
// Vertices are already expressed in the selected common ancestor bone's local space.
export function exportLocalEditorMultiMask(original, selectedSlots, points, clipBone, firstSlot, lastSlot, weightedVertices = null) {
  if(!original||!Array.isArray(selectedSlots)||!selectedSlots.length||
     !Array.isArray(points)||points.length<3||points.length>2500)
    throw Error("A project, selected objects and a valid mask are required.");
  const json=normalizeSpineImagePath(original);
  const boneNames=new Set((json.bones||[]).map(b=>b.name));
  if(!boneNames.has(clipBone))throw Error("Common parent bone is missing.");
  const wanted=[...new Set(selectedSlots)];
  const slots=json.slots||[];
  if(points.some(p=>!Array.isArray(p)||p.length!==2||!Number.isFinite(p[0])||!Number.isFinite(p[1])))
    throw Error("Clipping vertices must be finite coordinate pairs.");
  if(weightedVertices!==null){
    const bones=json.bones||[];
    if(!Array.isArray(weightedVertices)||weightedVertices.length!==points.length)
      throw Error("Weighted clipping vertices must match the polygon vertex count.");
    for(const vertex of weightedVertices){
      const influences=vertex?.influences;
      if(!Array.isArray(influences)||influences.length<1||influences.length>4)
        throw Error("Each weighted clipping vertex must have 1–4 bone influences.");
      let total=0;
      for(const influence of influences){
        if(!Number.isInteger(influence.boneIndex)||influence.boneIndex<0||influence.boneIndex>=bones.length||
           !Number.isFinite(influence.x)||!Number.isFinite(influence.y)||
           !Number.isFinite(influence.weight)||influence.weight<=0||influence.weight>1)
          throw Error("Invalid weighted clipping vertex influence.");
        total+=influence.weight;
      }
      if(Math.abs(total-1)>0.001)throw Error("Clipping vertex bone weights must sum to 1.");
    }
  }
  for(const name of wanted)if(!slots.some(s=>s.name===name))
    throw Error("A selected slot no longer exists.");
  for(const name of wanted){
    const slot=slots.find(s=>s.name===name);
    let bone=(json.bones||[]).find(b=>b.name===slot.bone),valid=false;
    while(bone){if(bone.name===clipBone){valid=true;break;}bone=bone.parent?(json.bones||[]).find(b=>b.name===bone.parent):null;}
    if(!valid)throw Error("The clipping bone must be a common ancestor of every selected slot.");
  }
  const first=slots.findIndex(s=>s.name===firstSlot);
  const last=slots.findIndex(s=>s.name===lastSlot);
  if(first<0||last<first)throw Error("Invalid clipping range.");
  // Spine clips every slot in this draw-order interval. Geometry is built only from selected attachments.
  // Replace every previously generated clip before placing this range mask.
  removeGeneratedMasks(json);
  let maskName="auto_mask_multi";
  const startIndex=json.slots.findIndex(s=>s.name===firstSlot);
  const endIndex=json.slots.findIndex(s=>s.name===lastSlot);
  const encodedVertices=weightedVertices
    ? weightedVertices.flatMap(vertex=>[
        vertex.influences.length,
        ...vertex.influences.flatMap(influence=>[
          influence.boneIndex,round(influence.x),round(influence.y),round(influence.weight)
        ])
      ])
    : points.flatMap(([x,y])=>[round(x),round(y)]);
  const clip={type:"clipping",end:lastSlot,vertexCount:points.length,vertices:encodedVertices};
  const base="auto_mask_multi";
  let n=1;
  while(json.slots.some(s=>s.name===maskName))maskName=base+"_"+(++n);
  json.slots.splice(startIndex,0,{name:maskName,bone:clipBone,attachment:"clip"});
  for(const animation of Object.values(json.animations||{})){
    for(const frame of animation.drawOrder||animation.draworder||[]){
      for(const offset of frame.offsets||[]){
        const shiftedFrom=json.slots.findIndex(s=>s.name===offset.slot);
        if(shiftedFrom<0)continue;
        const from=shiftedFrom>=startIndex?shiftedFrom-1:shiftedFrom;
        const dest=from+offset.offset;
        const mappedFrom=from>=startIndex?from+1:from;
        const mappedTo=dest>=startIndex?dest+1:dest;
        offset.offset=mappedTo-mappedFrom;
      }
    }
  }
  const skins=Array.isArray(json.skins)?json.skins:
    Object.entries(json.skins||{}).map(([name,attachments])=>({name,attachments}));
  if(!skins.length)throw Error("Project has no skins.");
  for(const skin of skins){
    skin.attachments ||= {};
    skin.attachments[maskName]={clip:JSON.parse(JSON.stringify(clip))};
  }
  if(!Array.isArray(json.skins)){
    for(const skin of skins)json.skins[skin.name]=skin.attachments;
  }
  return {json,clippingSlot:maskName,firstSlot,lastSlot,clipBone};
}


// Export independent clipping attachments for independently selected Spine slots.
// Every clip ends at exactly one target slot: clips never overlap a draw-order range,
// so Spine's intersection semantics cannot accidentally intersect unrelated masks.
export function exportLocalEditorSlotMasks(original, masks) {
  if (!original || !Array.isArray(masks) || !masks.length)
    throw Error("A Spine project and at least one slot mask are required.");
  const json = normalizeSpineImagePath(original);
  removeGeneratedMasks(json);
  const slots = json.slots || [];
  const bones = json.bones || [];
  const boneNames = new Set(bones.map(bone => bone.name));
  if (!slots.length) throw Error("Skeleton has no slots.");
  const skins = Array.isArray(json.skins)
    ? json.skins
    : Object.entries(json.skins || {}).map(([name, attachments]) => ({ name, attachments }));
  if (!skins.length) throw Error("Project has no skins.");
  const bySlot = new Map();
  const seen = new Set();
  let totalVertices = 0;
  for (const mask of masks) {
    const slotName = String(mask?.slot || "");
    const skinName = String(mask?.skin || "default");
    const slot = slots.find(item => item.name === slotName);
    const skin = skins.find(item => item.name === skinName);
    if (!slot) throw Error("A selected slot no longer exists: " + slotName);
    if (!skin) throw Error("Selected skin does not exist: " + skinName);
    if (!mask.attachment || !skin.attachments?.[slotName]?.[mask.attachment])
      throw Error("Selected attachment is missing from skin " + skinName + ": " + slotName);
    if (!Array.isArray(mask.points) || mask.points.length < 3 || mask.points.length > 240)
      throw Error("Each slot mask must contain 3–240 clipping vertices.");
    const key = slotName + "\u0000" + skinName;
    if (seen.has(key)) throw Error("Duplicate mask for slot and skin: " + slotName + "/" + skinName);
    seen.add(key);
    const clipBone = String(mask.clipBone || "");
    if (!boneNames.has(clipBone)) throw Error("Clipping bone is missing: " + clipBone);
    let bone = bones.find(item => item.name === slot.bone), ancestor = false;
    while (bone) {
      if (bone.name === clipBone) { ancestor = true; break; }
      bone = bone.parent ? bones.find(item => item.name === bone.parent) : null;
    }
    if (!ancestor) throw Error("The clipping bone must be an ancestor of target slot " + slotName + ".");
    if (mask.points.some(point => !Array.isArray(point) || point.length !== 2 ||
        !Number.isFinite(point[0]) || !Number.isFinite(point[1])))
      throw Error("Clipping vertices must be finite coordinate pairs.");
    const weighted = mask.weightedVertices ?? null;
    let encoded;
    if (weighted !== null) {
      if (!Array.isArray(weighted) || weighted.length !== mask.points.length)
        throw Error("Weighted vertices must match the polygon vertex count.");
      encoded = weighted.flatMap(vertex => {
        const influences = vertex?.influences;
        if (!Array.isArray(influences) || influences.length < 1 || influences.length > 4)
          throw Error("Each weighted vertex must have 1–4 bone influences.");
        let sum = 0;
        const values = influences.flatMap(influence => {
          if (!Number.isInteger(influence.boneIndex) || influence.boneIndex < 0 ||
              influence.boneIndex >= bones.length || !Number.isFinite(influence.x) ||
              !Number.isFinite(influence.y) || !Number.isFinite(influence.weight) ||
              influence.weight <= 0 || influence.weight > 1)
            throw Error("Invalid weighted clipping vertex influence.");
          sum += influence.weight;
          return [influence.boneIndex, round(influence.x), round(influence.y), round(influence.weight)];
        });
        if (Math.abs(sum - 1) > 0.001) throw Error("Clipping vertex bone weights must sum to 1.");
        return [influences.length, ...values];
      });
    } else encoded = mask.points.flatMap(([x, y]) => [round(x), round(y)]);
    totalVertices += mask.points.length;
    if (totalVertices > 240)
      throw Error("Combined mobile clipping budget exceeded: selected slots may use at most 240 vertices total.");
    if (!bySlot.has(slotName)) bySlot.set(slotName, { slot, clipBone, skins: new Map() });
    const group = bySlot.get(slotName);
    if (group.clipBone !== clipBone)
      throw Error("All skin variants of one slot must use the same clipping bone.");
    group.skins.set(skinName, {
      type: "clipping", end: slotName, vertexCount: mask.points.length, vertices: encoded
    });
  }
  const insertions = [...bySlot.entries()].map(([slotName, group]) => ({
    slotName, ...group, originalIndex: slots.findIndex(slot => slot.name === slotName)
  })).sort((a, b) => b.originalIndex - a.originalIndex);
  const clippingSlots = {};
  for (const insertion of insertions) {
    const { slotName, slot, clipBone, skins: clips, originalIndex } = insertion;
    let name = "auto_mask_" + slotName.replace(/[^a-zA-Z0-9_]/g, "_"), suffix = 2;
    while (json.slots.some(item => item.name === name)) name = "auto_mask_" +
      slotName.replace(/[^a-zA-Z0-9_]/g, "_") + "_" + suffix++;
    const previousSlots = json.slots.slice();
    json.slots.splice(originalIndex, 0, { name, bone: clipBone, attachment: "clip" });
    for (const animation of Object.values(json.animations || {})) {
      for (const frame of animation.drawOrder || animation.draworder || []) {
        for (const offset of frame.offsets || []) {
          const from = previousSlots.findIndex(item => item.name === offset.slot);
          if (from < 0) continue;
          const destination = from + offset.offset;
          const mappedFrom = from >= originalIndex ? from + 1 : from;
          const mappedDestination = destination >= originalIndex ? destination + 1 : destination;
          offset.offset = mappedDestination - mappedFrom;
        }
      }
    }
    for (const skin of skins) {
      const clip = clips.get(skin.name);
      if (!clip) continue;
      skin.attachments ||= {};
      skin.attachments[name] = { clip: JSON.parse(JSON.stringify(clip)) };
    }
    clippingSlots[slotName] = name;
  }
  if (!Array.isArray(json.skins)) {
    for (const skin of skins) json.skins[skin.name] = skin.attachments;
  }
  return { json, clippingSlots, selectedSlots: [...bySlot.keys()], totalVertices };
}

// Merge a new clipping+overlay pair into an EXISTING Spine skeleton.
// The original target region, animation, mesh data and draw order are retained.
// The mask clips only the NEW overlay, not the original artwork.
// A native Spine clipping attachment directly clips the ORIGINAL target slot.
// No overlay slot or replacement image is created. Slot order is changed only
// by inserting one nonrendering clipping slot immediately before its target.
export function exportLocalEditorMask(original,target,points,sourceW,sourceH) {
  if(!original||!target||!Array.isArray(points)||points.length<3)
    throw Error("Existing Spine JSON, target image and valid mask required.");
  if(points.length>2500)throw Error("Clipping mask exceeds 2500 vertices.");
  const json=normalizeSpineImagePath(original);
  removeGeneratedMasks(json);
  const index=json.slots?.findIndex(s=>s.name===target.slot);
  if(index===undefined||index<0)throw Error("Target Spine slot not found.");
  const originalSlot=json.slots[index];
  const slotsBeforeInsert=json.slots.slice();
  const vertices=maskVertices(points,sourceW,sourceH,target.data);
  const base="auto_mask_"+target.slot.replace(/[^a-zA-Z0-9_]/g,"_");
  let clippingSlot=base,n=2;
  while(json.slots.some(s=>s.name===clippingSlot))clippingSlot=base+"_"+n++;
  const clip={type:"clipping",end:target.slot,vertexCount:points.length,
    vertices};
  json.slots.splice(index,0,{name:clippingSlot,bone:originalSlot.bone,attachment:"clip"});
  const skins=Array.isArray(json.skins)?json.skins:
    Object.entries(json.skins||{}).map(([name,attachments])=>({name,attachments}));
  const matching=skins.filter(s=>s.attachments?.[target.slot]?.[target.attachment]);
  if(!matching.length)throw Error("Selected Spine image missing from skins.");
  for(const skin of matching){
    skin.attachments[clippingSlot]={clip:JSON.parse(JSON.stringify(clip))};
  }
  if(!Array.isArray(json.skins)){
    for(const skin of skins)json.skins[skin.name]=skin.attachments;
  }
  // Existing draw-order animation offsets refer to skeleton slot indices.
  // Adjust only their numeric offsets when the inserted clipping slot is
  // crossed; preserve every original slot, keyframe and attachment.
  for(const animation of Object.values(json.animations||{})){
    for(const frame of animation.drawOrder||animation.draworder||[]){
      for(const offset of frame.offsets||[]){
        const originalIndex=slotsBeforeInsert.findIndex(s=>s.name===offset.slot);
        if(originalIndex<0)continue;
        const dest=originalIndex+offset.offset;
        const mappedFrom=originalIndex>=index?originalIndex+1:originalIndex;
        const mappedTo=dest>=index?dest+1:dest;
        offset.offset=mappedTo-mappedFrom;
      }
    }
  }
  return {json,clippingSlot,targetSlot:target.slot};
}

// Parse Spine atlas pages so region attachments can be resolved from packed
// page textures without requiring one standalone PNG for every slot.
const atlasCleanPath = value => String(value ?? "").replace(/\\/g, "/")
  .replace(/^\.\//, "").replace(/\/+/g, "/").replace(/\/+$/, "").toLowerCase();
const atlasWithoutExtension = value => atlasCleanPath(value).replace(/\.[^/.]+$/, "");
const atlasBasename = value => atlasWithoutExtension(value).split("/").at(-1) || "";
const atlasNumbers = value => String(value ?? "").split(/[ ,]+/).map(Number).filter(Number.isFinite);
function atlasProperty(line) {
  const match = /^\s*([^:]+):\s*(.*?)\s*$/.exec(line);
  return match ? [match[1].trim().toLowerCase(), match[2]] : null;
}

export function parseSpineAtlas(source) {
  const lines = String(source ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const pages = [];
  let page = null, region = null;
  const nextMeaningful = start => {
    for (let i = start + 1; i < lines.length; i++) if (lines[i].trim()) return lines[i];
    return "";
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i], trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const prop = atlasProperty(raw);
    if (indent === 0 && !prop) {
      const next = nextMeaningful(i);
      const nextIndent = next.length - next.trimStart().length;
      const nextProp = atlasProperty(next);
      const startsPage = !page || (nextIndent === 0 && nextProp &&
        ["size", "format", "filter", "repeat", "pma", "scale"].includes(nextProp[0]));
      if (startsPage) {
        page = { name: trimmed, regions: [], size: null, format: null, filter: null, repeat: null };
        pages.push(page);
        region = null;
      } else {
        if (!page) throw new Error("Spine atlas region appears before a page header.");
        region = {
          name: trimmed, page, rotate: 0, x: null, y: null, width: null, height: null,
          originalWidth: null, originalHeight: null, offsetX: 0, offsetY: 0
        };
        page.regions.push(region);
      }
      continue;
    }
    if (!prop) continue;
    const [key, value] = prop;
    const target = indent > 0 && region ? region : page;
    if (!target) continue;
    if (key === "size") {
      const [w, h] = atlasNumbers(value);
      if (target === page) target.size = [w, h]; else { target.width = w; target.height = h; }
    } else if (key === "xy") {
      [target.x, target.y] = atlasNumbers(value);
    } else if (key === "bounds") {
      const [x, y, w, h] = atlasNumbers(value);
      target.x = x; target.y = y; target.width = w; target.height = h;
    } else if (key === "orig") {
      [target.originalWidth, target.originalHeight] = atlasNumbers(value);
    } else if (key === "offset") {
      [target.offsetX, target.offsetY] = atlasNumbers(value);
    } else if (key === "offsets") {
      const [ox, oy, ow, oh] = atlasNumbers(value);
      target.offsetX = ox; target.offsetY = oy; target.originalWidth = ow; target.originalHeight = oh;
    } else if (key === "rotate") {
      const v = value.toLowerCase();
      target.rotate = v === "true" ? 90 : v === "false" ? 0 : (Number(v) || 0);
    } else if (key === "format" || key === "filter" || key === "repeat") {
      target[key] = value;
    }
  }
  return { pages, regions: pages.flatMap(p => p.regions) };
}

export function findAtlasRegion(atlases, choice) {
  const exactPaths = [choice?.path].filter(Boolean).map(atlasWithoutExtension);
  const attachmentNames = [choice?.attachment].filter(Boolean).map(atlasWithoutExtension);
  const targets = [...exactPaths, ...attachmentNames];
  if (!targets.length) return null;
  const all = [];
  for (const atlas of atlases || []) for (const region of atlas?.parsed?.regions || atlas?.regions || []) {
    const full = atlasWithoutExtension(region.name), base = atlasBasename(region.name);
    let score = 0;
    if (exactPaths.includes(full)) score = 100;
    else if (attachmentNames.includes(full)) score = 75;
    else if (targets.some(target => atlasBasename(target) === base)) score = 50;
    if (score) all.push({ atlas, region, score });
  }
  if (!all.length) return null;
  const bestScore = Math.max(...all.map(x => x.score));
  const best = all.filter(x => x.score === bestScore);
  if (best.length !== 1) {
    const names = best.map(x => x.region.name + " (" + (x.atlas.file?.name || "atlas") + ")");
    throw new Error("Ambiguous Spine atlas region for " + (choice.path || choice.attachment) + ": " + names.join(", "));
  }
  return best[0];
}
