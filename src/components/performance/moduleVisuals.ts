import type { CompLockComponent, CompLockVariant, CompLockVisual } from '../../types/complock';

function displayable(items: CompLockVisual[]) {
  const media: CompLockVisual[] = [];
  for (const item of items) {
    if (item.clip?.mp4 || item.clip?.webm) {
      media.push(item);
    } else {
      // A catalog clip can have just a poster. Inspect it as a still, too.
      const src = item.src ?? item.clip?.poster;
      if (src) media.push(item.clip ? { ...item, src, clip: undefined } : item);
    }
  }
  return media;
}

function visualPair(items: CompLockVisual[]) {
  // The catalog can mark the side in the area field, or use a shared area
  // and label the two views by title. Never mix areas, clips and stills.
  for (const before of items) {
    const marked = before.area?.toLowerCase() === 'before';
    if (!marked && before.title?.trim().toLowerCase() !== 'before') continue;
    const after = items.find(v => !!v.clip === !!before.clip && (marked
      ? v.area?.toLowerCase() === 'after'
      : v.area === before.area && v.title?.trim().toLowerCase() === 'after'));
    if (after) return { before, after };
  }
}

export function moduleVisuals(component: CompLockComponent, variant: CompLockVariant) {
  const selected = displayable(variant.visuals);
  const common = displayable(component.visuals);
  const stills: CompLockVisual[] = [];
  if (component.before) stills.push({ area: 'before', src: component.before, alt: component.alt });
  if (component.after) stills.push({ area: 'after', src: component.after, alt: component.alt });
  const pair = visualPair(selected) ?? visualPair(stills) ?? visualPair(common);
  const media = [...selected, ...common, ...stills];
  const rest = media.filter(v => v !== pair?.before && v !== pair?.after);
  const shot = media.find(v => v.src || v.clip?.poster);
  const thumbnail = component.after ?? component.before ?? shot?.src ?? shot?.clip?.poster;
  return { pair, rest, thumbnail };
}
