import { describe, expect, it } from 'vitest';
import { SpeakerClusters, speakerSpans } from './speaker-stream';
describe('speaker streaming',()=>{
  it('reuses anonymous voice labels across windows and prevents duplicate local labels',()=>{
    const c=new SpeakerClusters();
    expect(c.assign(Float32Array.of(1,0),new Set())).toBe('Спикер 1');
    expect(c.assign(Float32Array.of(0,1),new Set())).toBe('Спикер 2');
    const used=new Set<string>();
    expect(c.assign(Float32Array.of(.98,.01),used)).toBe('Спикер 1');
    expect(c.assign(Float32Array.of(.01,.99),used)).toBe('Спикер 2');
    expect(new SpeakerClusters().assign(Float32Array.of(0,1),new Set())).toBe('Спикер 1');
    expect(c.assign(Float32Array.of(0,0),used)).toBeNull();
  });
  it('partitions all samples without dropping text at speaker boundaries or gaps',()=>{
    const spans=speakerSpans(1000,[{start:0.5,end:3,speaker:'A'},{start:4,end:9,speaker:'B'}],new Map([['A','Спикер 1'],['B','Спикер 2']]),100);
    expect(spans).toEqual([{from:0,to:350,speaker:'Спикер 1'},{from:350,to:1000,speaker:'Спикер 2'}]);
    expect(speakerSpans(1000,[],new Map(),100)).toEqual([{from:0,to:1000,speaker:null}]);
  });
});