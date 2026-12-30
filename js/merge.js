/** Combines edits made to the same project in two tabs. */
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Whatever this tab changed wins; everything else comes from the other tab. */
const pick = (base, mine, theirs) => (same(base, mine) ? theirs : mine);

function mergeFields(base, mine, theirs) {
  const out = {};
  for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const v = pick(base[k], mine[k], theirs[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** These belong to one version of a photo: a mix of two would put a cut-out on the wrong picture. */
export const VERSION_FIELDS = ['sourceBlobId', 'sourceDims', 'cutoutBlobId', 'cutoutBox', 'cutoutOk', 'cutoutCoverage', 'cutoutMethod'];

function mergeItem(base, mine, theirs) {
  const out = mergeFields(base, mine, theirs);
  const fields = [...VERSION_FIELDS, 'enhance'];
  const of = (item) => fields.map((k) => item[k]);
  const from = pick(of(base), of(mine), of(theirs));
  fields.forEach((k, i) => {
    if (from[i] === undefined) delete out[k];
    else out[k] = from[i];
  });
  return out;
}

/** base is the version both tabs started from. */
export function mergeProject(base, mine, theirs) {
  const out = mergeFields(base, mine, theirs);
  out.items = {};
  for (const id of new Set([...Object.keys(mine.items), ...Object.keys(theirs.items)])) {
    const [b, m, t] = [base.items[id], mine.items[id], theirs.items[id]];
    if (!b) out.items[id] = m || t; // added in one of the tabs
    else if (m && t) out.items[id] = mergeItem(b, m, t); // otherwise one of them deleted it
  }

  // Both may have moved or added photos: every photo must end up in exactly one section.
  out.sections = out.sections.map((s) => ({ ...s, itemIds: s.itemIds.filter((id) => out.items[id]) }));
  const placed = new Set(out.sections.flatMap((s) => s.itemIds));
  for (const from of [mine, theirs]) {
    for (const s of from.sections) {
      const missing = s.itemIds.filter((id) => out.items[id] && !placed.has(id));
      if (!missing.length) continue;
      let to = out.sections.find((x) => x.id === s.id);
      if (!to) out.sections.push((to = { ...s, itemIds: [] }));
      to.itemIds.push(...missing);
      missing.forEach((id) => placed.add(id));
    }
  }
  for (const s of out.sections) for (const id of s.itemIds) out.items[id].sectionId = s.id;
  return out;
}
