const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('../core.js');
test('normalize absolute word timestamps with invalid numbers',()=>{
 const [line]=C.normalizeLines([{time:10000,dynamicLyric:[{word:'a',time:10100,duration:200},{word:'b',time:500,duration:NaN}]}]);
 assert.equal(line.words[0].time,10100);assert.equal(line.words[1].time,500);
 assert.equal(line.words[1].duration,1);assert.equal(C.finite(Infinity),0);
});
test('RNP interlude markers and durations survive normalization without replacing literal punctuation',()=>{
 const lines=C.normalizeLines([{time:0,duration:6000,originalLyric:'',isInterlude:true},
  {time:6000,originalLyric:'。。。'}, {time:9000,text:'…',isInterlude:true},
  {time:12000,originalLyric:'',dynamicLyric:[{word:'word',time:12000,duration:500}],translatedLyric:'translation'}]);
 assert.equal(lines[0].isInterlude,true);assert.equal(lines[0].text,'');assert.equal(lines[0].duration,6000);
 assert.equal(lines[1].isInterlude,false);assert.equal(lines[1].text,'。。。');
 assert.equal(lines[2].isInterlude,true);assert.equal(lines[3].isInterlude,false);
 assert.equal(lines[3].words[0].text,'word');assert.equal(lines[3].translation,'translation');
});
test('Player metadata keeps local identity, online alias and artwork',()=>{
 const m=C.metadata({trackId:'local-id',ncmId:123,songName:'Local',authorName:'Artist',cover:{url:'https://example.test/a'},duration:30000});
 assert.equal(m.id,'local-id');assert.equal(m.ncmId,'123');assert.equal(m.title,'Local');assert.equal(m.duration,30000);assert.equal(m.cover,'https://example.test/a');
 assert.equal(C.metadata({trackId:'local-only',ncmId:0}).ncmId,'');assert.equal(C.metadata(null),null);
});
test('limits visual node data and tolerates null lyric input',()=>{
 assert.deepEqual(C.normalizeLines(null),[]);
 assert.equal(C.normalizeLines([{dynamicLyric:new Array(600).fill({word:'x',time:0})}])[0].words.length,500);
});
 test('malformed provider entries do not break normalization or metadata',()=>{
 const lines=C.normalizeLines([null,undefined,'bad',{time:0,text:'valid',dynamicLyric:[null,false,{time:0,word:'valid',duration:100}]}]);
 assert.equal(lines.length,1);assert.equal(lines[0].words.length,1);
 assert.equal(C.metadata(null),null);
 assert.equal(C.metadata({trackId:'a',authorName:'Artist'}).artist,'Artist');
});
test('wellFormed replaces lone UTF-16 surrogates while preserving valid emoji pairs',()=>{
 assert.equal(C.wellFormed('hi\uD83D!\uDC00🎵'), 'hi\uFFFD!\uFFFD🎵');
 const [line]=C.normalizeLines([{time:0,text:'bad\uD83Dline 🎵',translation:'tr\uDC00',dynamicLyric:[{word:'w\uD83D',time:0,duration:100}]}]);
 assert.equal(line.text,'bad\uFFFDline 🎵');assert.equal(line.translation,'tr\uFFFD');assert.equal(line.words[0].text,'w\uFFFD');
 const meta=C.metadata({trackId:'id\uD83D',songName:'Song 🎵\uDC00',authorName:'A\uD800'});
 assert.equal(meta.id,'id\uFFFD');assert.equal(meta.title,'Song 🎵\uFFFD');assert.equal(meta.artist,'A\uFFFD');
});
test('parseLrc reads timestamps, drops metadata tags and expands repeated stamps',()=>{
 const lines=C.parseLrc('[ti:Title]\n[by:someone]\n[offset:0]\n[00:01.50]First\n[01:02.345][02:03.5]Shared\n[00:03.00]\n');
 assert.deepEqual(lines.map(l=>[l.time,l.text]),[[1500,'First'],[62345,'Shared'],[123500,'Shared']]);
});
test('mergeLyrics aligns translations by timestamp and tolerates missing ones',()=>{
 const merged=C.mergeLyrics('[00:01.00]Hello\n[00:05.00]World','[00:01.00]你好\n[00:20.00]无用');
 assert.deepEqual(merged,[{time:1000,text:'Hello',translation:'你好'},{time:5000,text:'World',translation:''}]);
 assert.deepEqual(C.mergeLyrics('','[00:01.00]仅翻译'),[]);
 const normalized=C.normalizeLines(merged);
 assert.equal(normalized[0].translation,'你好');assert.equal(normalized.length,2);
});
test('parseYrc keeps absolute word timing and ignores mixed JSON credit lines',()=>{
 const yrc='{"t":0,"c":[{"tx":"作词: "}]}\n[1000,500](1000,250,0)难(1250,250,0)忘\n[2000,1000]\n';
 const lines=C.parseYrc(yrc);
 assert.equal(lines.length,2);
 assert.deepEqual(lines[0].words.map(w=>[w.text,w.time,w.duration]),[['难',1000,250],['忘',1250,250]]);
 assert.equal(lines[0].text,'难忘');assert.equal(lines[1].text,'');assert.equal(lines[1].duration,1000);
});
test('decodeLyrics prefers yrc, aligns translations and keeps word timing',()=>{
 const data={yrc:{lyric:'[1000,500](1000,250,0)你(1250,250,0)好\n[2000,0](2000,300,0)世(2300,200,0)界\n'},
  ytlrc:{lyric:'[1000,500](1000,250,0)你(1250,250,0)好\n'}};
 const lines=C.decodeLyrics(data);
 assert.equal(lines.length,2);assert.equal(lines[0].translation,'你好');assert.equal(lines[0].words[1].time,1250);
 assert.equal(lines[1].duration,0);
});
test('decodeLyrics collapses instrumental credits to one placeholder at zero',()=>{
 const data={lrc:{lyric:'[00:00.00] 作曲 : A\n[00:01.00] 编曲 : B\n[00:05.00]纯音乐，请欣赏\n[02:55.29] OP : C\n'}};
 const lines=C.decodeLyrics(data);
 assert.deepEqual(lines,[{time:0,duration:0,text:'纯音乐，请欣赏',translation:'',words:[]}]);
 assert.deepEqual(C.decodeLyrics({lrc:{lyric:'[00:00.00] 作曲 : A\n[00:01.00] 编曲 : B\n'}}),[],'credits without music tag mean no lyrics');
 const vocal=C.decodeLyrics({lrc:{lyric:'[00:00.00] 作曲 : A\n[00:05.00]First line\n'}});
 assert.equal(vocal.length,2,'vocal songs keep their rows');
});
test('decodeLyrics falls back to LRC and derives line durations',()=>{
 const data={lrc:{lyric:'{"t":0,"c":[{"tx":"作词: "}]}\n[00:01.00]First\n[00:03.50]Second\n'},tlyric:{lyric:'[00:01.00]第一'}};
 const lines=C.decodeLyrics(data);
 assert.deepEqual(lines.map(l=>l.text),['First','Second']);
 assert.equal(lines[0].duration,2500);assert.equal(lines[0].translation,'第一');
});
