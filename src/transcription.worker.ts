import { env, pipeline, AutoModel, AutoModelForAudioFrameClassification, AutoProcessor } from '@huggingface/transformers';
import { diarize, DEFAULT_DIARIZE_CONFIG } from '@yourdevice/engine';
import type { TranscriptionProgress, TranscriptionResult } from './transcription';
import { SpeakerClusters, speakerSpans } from './speaker-stream';

type Request =
  | { id: number; type: 'initialize'; model: string; wasmPaths?: string; offline?: boolean; localModelPath?: string }
  | { id: number; type: 'transcribe'; audio: Float32Array; diarize?: boolean; speakerSession?: string }
  | { id: number; type: 'end-speakers'; speakerSession: string };
type Runtime = { transcribe: (audio: Float32Array, progress: (p: TranscriptionProgress) => void, diarize?: boolean) => Promise<TranscriptionResult> };

let activeModel: string | null = null;
let runtime: Runtime | null = null;
let initialization: Promise<void> | null = null;
let queue = Promise.resolve();

const report = (id: number, progress: TranscriptionProgress) => self.postMessage({ id, type: 'progress', progress });

async function createRuntime(data: Extract<Request, { type: 'initialize' }>, id: number): Promise<Runtime> {
  report(id, { phase: 'checking', detail: 'Проверяем доступность модели' });
  if (data.model === 'gigaam-v3-ctc') {
    const { loadGigaam } = await import('./gigaam');
    return loadGigaam(data.offline ?? false, progress => report(id, progress));
  }
  if (data.localModelPath) {
    env.allowLocalModels = true;
    env.localModelPath = data.localModelPath;
  }
  if (data.offline) env.allowRemoteModels = false;
  if (data.wasmPaths) {
    if (!env.backends.onnx.wasm) throw new Error('ONNX WASM backend is unavailable');
    env.backends.onnx.wasm.wasmPaths = data.wasmPaths;
  }
  report(id, { phase: 'initializing', detail: 'Загружаем и запускаем Whisper' });
  const asr = await pipeline('automatic-speech-recognition', data.model || 'Xenova/whisper-small', {
    device: 'wasm',
    progress_callback: (detail: unknown) => report(id, { phase: 'initializing', detail: `Загружаем компоненты Whisper: ${String((detail as { file?: unknown })?.file ?? 'подготовка')}` }),
  });
  return {
    async transcribe(audio, progress) {
      const size = 25 * 16000;
      const segments: TranscriptionResult['segments'] = [];
      const texts: string[] = [];
      const count = Math.ceil(audio.length / size);
      progress({ phase: 'transcribing', progress: 0 });
      for (let offset = 0; offset < audio.length; offset += size) {
        const slice = audio.subarray(offset, Math.min(offset + size, audio.length));
        const output = await asr(slice, { language: 'russian', task: 'transcribe', return_timestamps: true });
        const result = output as unknown as { text: string; chunks?: Array<{ text: string; timestamp: [number | null, number | null] }> };
        const start = offset / 16000;
        const duration = slice.length / 16000;
        texts.push(result.text.trim());
        if (result.chunks?.length) {
          for (const chunk of result.chunks) {
            const from = chunk.timestamp[0] ?? 0;
            const to = chunk.timestamp[1] ?? duration;
            segments.push({ text: chunk.text.trim(), start: start + Math.max(0, Math.min(from, duration)), end: start + Math.max(0, Math.min(to, duration)), speaker: null });
          }
        } else if (result.text.trim()) {
          segments.push({ text: result.text.trim(), start, end: start + duration, speaker: null });
        }
        progress({ phase: 'transcribing', progress: Math.min(1, (Math.floor(offset / size) + 1) / count) });
      }
      return { text: texts.filter(Boolean).join(' '), segments, diarization: 'unavailable' };
    },
  };
}


type SpeakerModels = { segment: (samples:Float32Array)=>Promise<number[][]>; embed:(samples:Float32Array)=>Promise<Float32Array>; dispose:()=>Promise<void> };
async function loadSpeakerModels(): Promise<SpeakerModels> {
  const segRepo='onnx-community/pyannote-segmentation-3.0', embRepo='onnx-community/wespeaker-voxceleb-resnet34-LM';
  // Pyannote provides model.onnx; WeSpeaker provides quantized weights. All inference stays local.
  const segModel=await AutoModelForAudioFrameClassification.from_pretrained(segRepo,{device:'wasm',dtype:'fp32'});
  let embModel: Awaited<ReturnType<typeof AutoModel.from_pretrained>>|undefined;
  try {
    const segProcessor=await AutoProcessor.from_pretrained(segRepo);
    embModel=await AutoModel.from_pretrained(embRepo,{device:'wasm',dtype:'q8'});
    const embProcessor=await AutoProcessor.from_pretrained(embRepo), em=embModel;
    return {
      segment:async samples=>(await segModel(await segProcessor(samples))).logits.tolist()[0] as number[][],
      embed:async samples=>{const output=await em(await embProcessor(samples)); const tensor=output.embeddings??output.logits??Object.values(output)[0]; return Float32Array.from(tensor.tolist()[0] as number[]);},
      dispose:async()=>{await Promise.allSettled([segModel.dispose(),em.dispose()]);}
    };
  } catch(error) { await Promise.allSettled([segModel.dispose(),embModel?.dispose()]); throw error; }
}
let speakerState: { id: string; clusters: SpeakerClusters; models: Promise<SpeakerModels>; failed: boolean }|null=null;
async function clearSpeakers(session?:string) {
  if(!speakerState || (session&&speakerState.id!==session))return;
  const previous=speakerState; speakerState=null;
  try{await (await previous.models).dispose();}catch{ /* model load failed; the loader disposes partial state */ }
}
async function recognizeWithSpeakers(rt:Runtime, audio:Float32Array, progress:(p:TranscriptionProgress)=>void, session:string):Promise<TranscriptionResult>{
  if(speakerState?.id!==session){await clearSpeakers();progress({phase:'initializing',detail:'Загружаем локальные модели разделения спикеров'});speakerState={id:session,clusters:new SpeakerClusters(),models:loadSpeakerModels(),failed:false};}
  const state=speakerState; const segments:TranscriptionResult['segments']=[]; const texts:string[]=[];
  let models:SpeakerModels|undefined;
  if(!state.failed){try{models=await state.models;}catch{state.failed=true;}}
  if(!models){progress({phase:'initializing',detail:'Модели спикеров недоступны; продолжаем распознавание без них'});return rt.transcribe(audio,progress,false);}
  const windowSize=25*16000;
  let labeled=false;
  for(let offset=0;offset<audio.length;offset+=windowSize){
    const win=audio.subarray(offset,Math.min(offset+windowSize,audio.length));
    let spans= speakerSpans(win.length,[],new Map());
    if(!state.failed){
      try{
        progress({phase:'initializing',detail:'Определяем голоса в очередном фрагменте (экспериментально)'});
        const turns=await diarize(win,models.segment,models.embed,{...DEFAULT_DIARIZE_CONFIG,clusterThreshold:0.6});
        const names=new Map<string,string|null>(), used=new Set<string>();
        for(const voice of new Set(turns.map(t=>t.speaker))){
          const best=turns.filter(t=>t.speaker===voice).sort((a,b)=>(b.end-b.start)-(a.end-a.start))[0]!;
          if(best.end-best.start<1.25){names.set(voice,null);continue;}
          const start=Math.max(best.start,(best.start+best.end)/2-1.5), end=Math.min(best.end,start+3);
          const embedding=await models.embed(win.subarray(Math.floor(start*16000),Math.floor(end*16000)));
          names.set(voice,state.clusters.assign(embedding,used));
        }
        spans=speakerSpans(win.length,turns,names);
      }catch{state.failed=true;progress({phase:'initializing',detail:'Разделение спикеров прервано; сохраняем распознавание текста'});}
    }
    for(const span of spans){
      const result=await rt.transcribe(win.subarray(span.from,span.to), p=>{if(p.phase==='transcribing') progress({phase:'transcribing',progress:(offset+span.from+(span.to-span.from)*p.progress)/audio.length});else progress(p);},false);
      const base=(offset+span.from)/16000;
      for(const seg of result.segments){segments.push({...seg,start:base+seg.start,end:base+seg.end,speaker:span.speaker});if(span.speaker)labeled=true;}
      if(result.text.trim())texts.push(result.text.trim());
    }
  }
  return {text:texts.join(' '),segments,diarization:labeled?'available':'unavailable'};
}
async function handle(data: Request): Promise<void> {
  try {
    if (data.type === 'end-speakers') { await clearSpeakers(data.speakerSession); return; }
    if (data.type === 'initialize') {
      if (activeModel !== data.model) {
        runtime = null;
        activeModel = data.model;
        initialization = createRuntime(data, data.id).then(created => { runtime = created; });
      }
      if (initialization) await initialization;
      if (!runtime) throw new Error('Модель не создала runtime');
      self.postMessage({ id: data.id, type: 'ready' });
      return;
    }
    if (!(data.audio instanceof Float32Array) || !data.audio.length) throw new Error('Audio contains no samples');
    if (!runtime) throw new Error('Модель распознавания ещё не готова');
        const progress=(p:TranscriptionProgress)=>report(data.id,p);
    const session=data.speakerSession??`single-${data.id}`;
    let result:TranscriptionResult;
    try { result=data.diarize?await recognizeWithSpeakers(runtime,data.audio,progress,session):await runtime.transcribe(data.audio,progress,false); }
    finally { if(data.diarize&&!data.speakerSession)await clearSpeakers(session); }
    self.postMessage({ id: data.id, type: 'result', result });
  } catch (error) {
    if (data.type === 'initialize') { runtime = null; activeModel = null; initialization = null; }
    self.postMessage({ id: data.id, type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
}

self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(() => handle(data));
};
