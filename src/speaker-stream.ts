import { cosineDistance, type SpeakerTurn } from '@yourdevice/engine';

/** Approximate anonymous voices for one recording; never retain vectors across recordings. */
export class SpeakerClusters {
  private clusters: { name: string; center: Float32Array; count: number }[] = [];
  assign(vector: Float32Array, used: Set<string>): string | null {
    if (!vector.length || !vector.every(Number.isFinite) || vector.every(v => v === 0)) return null;
    const ranked = this.clusters.filter(c => c.center.length === vector.length && !used.has(c.name))
      .map(c => ({ c, d: cosineDistance(c.center, vector) })).sort((a,b) => a.d-b.d);
    const best = ranked[0];
    if (best && best.d <= 0.50) {
      const c = best.c; const weight = Math.min(c.count, 12);
      c.center = c.center.map((v,i) => (v * weight + vector[i]!) / (weight + 1)); c.count++;
      used.add(c.name); return c.name;
    }
    if (this.clusters.length >= 24) return null;
    const name = `Спикер ${this.clusters.length + 1}`;
    this.clusters.push({ name, center: vector.slice(), count: 1 }); used.add(name); return name;
  }
}
export type SpeakerSpan = { from: number; to: number; speaker: string | null };
/** Partition every sample exactly once; gaps go to nearest turn, never discard audio. */
export function speakerSpans(samples: number, turns: readonly SpeakerTurn[], names: ReadonlyMap<string,string|null>, rate=16000): SpeakerSpan[] {
  const valid = turns.filter(t=>Number.isFinite(t.start)&&Number.isFinite(t.end)&&t.end>t.start).sort((a,b)=>a.start-b.start);
  if (!valid.length) return [{from:0,to:samples,speaker:null}];
  const spans: SpeakerSpan[] = []; let from=0;
  for(let i=0;i<valid.length;i++) {
    const current=valid[i]!, next=valid[i+1];
    const to=next ? Math.max(from,Math.min(samples,Math.round((current.end+next.start)*rate/2))) : samples;
    const speaker=names.get(current.speaker)??null;
    if(to>from) {
      const prev=spans.at(-1);
      if(prev && prev.speaker===speaker) prev.to=to;
      else spans.push({from,to,speaker});
      from=to;
    }
  }
  if(from<samples) spans.push({from,to:samples,speaker:null});
  return spans.length?spans:[{from:0,to:samples,speaker:null}];
}