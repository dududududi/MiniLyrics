/* MiniLyrics, GPL-3.0-or-later. Pure normalization shared by plugin and tests. */
(function (root) {
  'use strict';
  const finite = (x, fallback = 0) => Number.isFinite(Number(x)) ? Number(x) : fallback;
  const wellFormed = value => {
    const s = String(value);
    return typeof s.toWellFormed === 'function'
      ? s.toWellFormed()
      : s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
  };
  function normalizeLines(input, options = {}) {
    if (!Array.isArray(input)) return [];
    const lines = input.slice(0, 5000).filter(l => l && typeof l==='object').map(l => {
      const time = Math.max(0, finite(l.time ?? l.startTime ?? l.start));
      let text = wellFormed(l.originalLyric ?? l.lyric ?? l.text ?? l.content ?? '');
      const wordSource = Array.isArray(l.dynamicLyric) ? l.dynamicLyric : (Array.isArray(l.words) ? l.words : []);
      const words = wordSource.slice(0, 500).filter(w => w && typeof w==='object').map(w => {
        const t = finite(w.time);
        return {text: wellFormed(w.word ?? w.text ?? ''), time: options.wordTiming === 'relative' ? time + t : t,
          duration: Math.max(1, finite(w.duration, 1))};
      });
      if (!text) text = words.map(w => w.text).join('');
      const translation = wellFormed(l.translatedLyric ?? l.translation ?? '');
      return {time, duration: Math.max(0, finite(l.duration)), text, isInterlude: !!l.isInterlude || (!text && !translation),
        translation, words};
    });
    return options.unsynced ? lines : lines.sort((a,b) => a.time-b.time);
  }
  function metadata(info) {
    if(!info || typeof info!=='object') return null;
    const ncmId=finite(info.ncmId);
    const id=wellFormed(info.trackId??(ncmId>0?ncmId:''));
    if(!id)return null;
    return {id,ncmId:ncmId>0?String(ncmId):'',title:wellFormed(info.songName??''),
      artist:wellFormed(info.authorName??''),cover:wellFormed(info.cover?.url??''),
      duration:Math.max(0,finite(info.duration))};
  }
  // Reconcile a stale provider pause flag only after sustained, real-time progress.
  // A seek sample cannot establish motion, and every explicit state event starts fresh.
  function createPlaybackState(){
    let reported=null,output=false,inferred=false,point=null,run=null,lastMotionAt=-Infinity;
    const parse=value=>{
      if(value===true||value===false)return value;
      if(value==null)return null;
      const text=String(value).toLowerCase();
      return text==='playing'?true:['paused','stopped','ended'].includes(text)?false:null;
    };
    function reset(){reported=null;output=false;inferred=false;point=null;run=null;lastMotionAt=-Infinity;}
    function report(value,force=false){
      const next=parse(value);
      if(next!==null&&(force||next!==reported)){
        reported=next;output=next;inferred=false;point=null;run=null;lastMotionAt=-Infinity;
      }
      return output;
    }
    function sample(position,now,status,discontinuous=false){
      report(status);
      const next={position,at:now};
      if(reported===true){point=next;run=null;output=true;return output;}
      if(discontinuous){point=next;run=null;}
      else if(!point)point=next;
      else if(position!==point.position){
        const delta=position-point.position,elapsed=now-point.at;
        const continuous=elapsed>=100&&elapsed<=2500&&delta>0&&delta<=1500
          &&Math.abs(delta-elapsed)<=Math.max(250,elapsed*.25);
        if(continuous){
          if(!run)run={at:point.at,steps:0};
          run.steps++;
          if(run.steps>=2&&now-run.at>=800)inferred=true;
          if(inferred)lastMotionAt=now;
        }else run=null;
        point=next;
      }
      if(inferred&&now-lastMotionAt>=2000){inferred=false;run=null;}
      output=inferred;return output;
    }
    return {sample,event:value=>report(value,true),reset,resetProgress:()=>{point=null;run=null;inferred=false;lastMotionAt=-Infinity;output=reported===true;},
      current:()=>output,snapshot:()=>({reportedPlaying:reported,playing:output,inferredFromProgress:inferred,
        progressSamples:run?.steps??0})};
  }
  // Minimal LRC reader used only as a fallback when RNP exposes no lyrics
  // (e.g. NetEase sitting in its tray/mini player). Metadata tags are ignored.
  function parseLrc(text){
    const out=[],seen=new Set(),head=/^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
    for(const raw of String(text??'').split(/\r?\n/)){
      let rest=raw,times=[],m;
      while((m=head.exec(rest))){
        times.push(((+m[1])*60+(+m[2]))*1000+(m[3]?Number((m[3]+'000').slice(0,3)):0));
        rest=rest.slice(m[0].length);
      }
      const body=rest.trim();
      if(!times.length||!body)continue;
      for(const time of times){
        const key=time+'|'+body;
        if(seen.has(key))continue;
        seen.add(key);out.push({time,text:body});
      }
    }
    return out.sort((a,b)=>a.time-b.time);
  }
  // Merge the original and translated LRC by their timestamps.
  function mergeLyrics(text,translatedText){
    const translated=new Map();
    for(const line of parseLrc(translatedText)){
      const key=Math.round(line.time/10);
      if(!translated.get(key))translated.set(key,line.text);
    }
    return parseLrc(text).map(line=>({time:line.time,text:line.text,translation:translated.get(Math.round(line.time/10))||''}));
  }
  // NetEase word-level (YRC) lines: [start,duration](wordStart,wordDuration,0)word...
  // Non-YRC lines (JSON credits mixed into the same payload) are ignored.
  function parseYrc(text){
    const out=[],seen=new Set(),head=/^\[(\d{1,10}),(\d{1,10})\]/;
    for(const raw of String(text??'').split(/\r?\n/)){
      let rest=raw.trim(),times=[],m;
      while((m=head.exec(rest))){
        times.push([+m[1],+m[2]]);
        rest=rest.slice(m[0].length).trim();
      }
      if(!times.length)continue;
      const words=[];let plain='';
      const word=/\((\d{1,10}),(\d{1,10}),\d+\)([^()]*)/g;
      let w;
      while((w=word.exec(rest))){
        const wordText=w[3];
        if(!wordText)continue;
        words.push({text:wordText,time:+w[1],duration:Math.max(1,+w[2])});
        plain+=wordText;
      }
      if(!plain)plain=rest.replace(/\(\d+,\d+,\d+\)/g,'');
      for(const [time,duration] of times){
        const key=time+'|'+plain;
        if(seen.has(key))continue;
        seen.add(key);
        out.push({time,duration:Math.max(0,duration),text:plain,words:words.map(word=>({...word}))});
      }
    }
    return out.sort((a,b)=>a.time-b.time);
  }
  // Line duration is required by the row/interlude animation; derive it from
  // the next timestamp when the provider only ships start times.
  function fillDurations(lines){
    for(let i=0;i<lines.length;i++){
      if(lines[i].duration>0)continue;
      const next=lines[i+1];
      lines[i].duration=next?Math.max(0,next.time-lines[i].time):0;
    }
    return lines;
  }
  // NetEase ships instrumental tracks as production credits plus a
  // "纯音乐，请欣赏" marker a few seconds in. Collapsing them to a single
  // line at 0 prevents a bogus prelude-dot intro (and credit line flashing).
  const creditTag=/^(作词|作曲|编曲|制作人|出品|监制|混音|母带|录音|和声|吉他|贝斯|鼓|键盘|弦乐|发行|词|曲|OP|SP)\s*[:：]/i;
  const instrumentalTag=/纯音乐|请欣赏|instrumental/i;
  function collapseInstrumental(lines){
    const real=lines.filter(line=>line.text||line.translation||line.words.length);
    if(!real.length||real.some(line=>line.words.length))return null;
    const texted=real.filter(line=>line.text);
    if(!texted.length||!texted.every(line=>creditTag.test(line.text)||instrumentalTag.test(line.text)))return null;
    const marker=texted.find(line=>instrumentalTag.test(line.text));
    return marker?[{time:0,duration:0,text:marker.text,translation:marker.translation||'',words:[]}]:[];
  }
  // Decode the NetEase lyric payload: prefer word-level yrc, then plain LRC.
  function decodeLyrics(data){
    if(!data||typeof data!=='object')return [];
    const yrc=typeof data.yrc?.lyric==='string'?data.yrc.lyric:'';
    const lrc=typeof data.lrc?.lyric==='string'?data.lrc.lyric:'';
    const tlyric=typeof data.tlyric?.lyric==='string'?data.tlyric.lyric:'';
    const ytlrc=typeof data.ytlrc?.lyric==='string'?data.ytlrc.lyric:'';
    let lines=yrc?parseYrc(yrc):[];
    if(!lines.length)lines=parseLrc(lrc).map(line=>({time:line.time,duration:0,text:line.text,words:[]}));
    const translated=new Map();
    for(const line of (ytlrc?parseYrc(ytlrc):[]))if(line.text)translated.set(Math.round(line.time/10),line.text);
    if(!translated.size)for(const line of parseLrc(tlyric))if(line.text&&!translated.has(Math.round(line.time/10)))translated.set(Math.round(line.time/10),line.text);
    const merged=lines.map(line=>({time:line.time,duration:line.duration,text:line.text,words:line.words,
      translation:translated.get(Math.round(line.time/10))||''}));
    const instrumental=collapseInstrumental(merged);
    if(instrumental!==null)return instrumental;
    fillDurations(merged);
    return merged;
  }
  const api={finite, wellFormed, normalizeLines, metadata, createPlaybackState, parseLrc, mergeLyrics, parseYrc, fillDurations, decodeLyrics};
  if(typeof module!=='undefined') module.exports=api; else root.MiniLyricsCore=api;
})(typeof window!=='undefined'?window:globalThis);
