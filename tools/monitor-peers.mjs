// Fixed cohort, public statistics only. One request at a time; stop on rate limits.
import fs from 'node:fs/promises'
import {parseNovelPage, novelUrl} from '../lib/parse.js'
import {fetchText} from '../lib/http.js'
const config=JSON.parse(await fs.readFile('tools/monitor-peers.json','utf8'))
const dir='docs/monitor/peers'
await fs.mkdir(dir,{recursive:true})
const H=3600000
const batchStartedAt=new Date().toISOString()
const maxGap=0.75*H, endpointTolerance=0.375*H
const windows=[0.25,0.5,1,3,6]
const coverage=[]
const cutoff=Date.now()-100*24*H
const latest=[], failures=[], events=[], sampled=[]
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const parseUpdate=s=>{
 const m=/^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2}):(\d{2})$/.exec(s||'')
 return m?Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-8,+m[5],+m[6]):NaN
}
async function readHistory(file){
 try{return (await fs.readFile(file,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse).filter(r=>Date.parse(r.sampledAt)>=cutoff).sort((a,b)=>Date.parse(a.sampledAt)-Date.parse(b.sampledAt))}
 catch(e){if(e.code==='ENOENT')return [];throw e}
}
let blocked=false
for(const peer of config.peers){
 const file=dir+'/'+peer.id+'.ndjson'
 const rows=await readHistory(file)
 if(!blocked){
  try{
   const d=parseNovelPage(await fetchText(novelUrl(peer.id),{retries:0,timeoutMs:12000}))
   if(!d.title||!Number.isInteger(d.collect))throw Error('Public statistics not parsed')
   rows.push({id:peer.id,sampledAt:new Date().toISOString(),title:d.title,author:d.author,collect:d.collect,popularity:d.clicks,words:d.words,lastUpdated:d.updatedAt||null})
   await fs.writeFile(file,rows.map(r=>JSON.stringify(r)).join('\n')+'\n')
   sampled.push(peer.id)
  }catch(e){failures.push({id:peer.id,error:e.message});if([403,429].includes(e.status))blocked=true}
  await delay(3000)
 }else failures.push({id:peer.id,error:'Skipped after access restriction'})
 if(rows.length)latest.push({...peer,...rows.at(-1)})
 const recent=rows.filter(r=>Date.parse(r.sampledAt)>=Date.now()-24*H)
 const gaps=recent.slice(1).map((r,i)=>(Date.parse(r.sampledAt)-Date.parse(recent[i].sampledAt))/60000)
 coverage.push({id:peer.id,sampledThisRun:sampled.includes(peer.id),latestSampleAt:rows.at(-1)?.sampledAt??null,samples24h:recent.length,gapsOver22_5Minutes:gaps.filter(x=>x>22.5).length,longestGapMinutes:gaps.length?Math.round(Math.max(...gaps)*10)/10:null})
 // Each changed latest timestamp is only an observed event. Multiple releases
 // between snapshots may be hidden; never infer chapters from word count alone.
 for(let i=1;i<rows.length;i++){
  const a=rows[i-1],b=rows[i],t=parseUpdate(b.lastUpdated),ta=Date.parse(a.sampledAt),tb=Date.parse(b.sampledAt)
  if(!Number.isFinite(t)||a.lastUpdated===b.lastUpdated||t<=ta||t>tb||tb-ta>maxGap||t<Date.now()-14*24*H)continue
  const event={id:peer.id,cohort:peer.cohort,updatedAt:b.lastUpdated,hour:(new Date(t+8*H)).getUTCHours(),baselineAt:a.sampledAt,observedAt:b.sampledAt,wordsDelta:Number.isFinite(a.words)&&Number.isFinite(b.words)?b.words-a.words:null,gain:{}}
  for(const hours of windows){
   const j=rows.findIndex((r,k)=>k>=i&&Date.parse(r.sampledAt)>=t+hours*H)
   if(j<0||Date.parse(rows[j].sampledAt)>t+hours*H+endpointTolerance)continue
   if(rows.slice(i,j+1).some(r=>r.lastUpdated!==b.lastUpdated))continue
   if(rows.slice(i,j+1).some((r,k)=>k>0&&Date.parse(r.sampledAt)-Date.parse(rows[i+k-1].sampledAt)>maxGap))continue
   event.gain[hours]={collect:rows[j].collect-a.collect,popularity:Number.isFinite(rows[j].popularity)&&Number.isFinite(a.popularity)?rows[j].popularity-a.popularity:null,observedUntil:rows[j].sampledAt,actualHours:(Date.parse(rows[j].sampledAt)-t)/H}
  }
  events.push(event)
 }
}
const median=a=>{const s=[...a].sort((x,y)=>x-y);return s.length?(s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2:null}
const groups=['candidate','reference'].map(cohort=>({cohort,hours:Array.from({length:24},(_,hour)=>{
 const e=events.filter(x=>x.cohort===cohort&&x.hour===hour)
 const g=e.flatMap(x=>x.gain[3]?[x.gain[3].collect]:[])
 return {hour,observedEvents:e.length,complete3h:g.length,median3h:median(g),mean3h:g.length?g.reduce((a,b)=>a+b,0)/g.length:null}
})}))
const result={batchStartedAt,nominalIntervalMinutes:15,sampledThisRun:sampled.length,coverage,windowsHours:windows,maxGapMinutes:45,endpointToleranceMinutes:22.5,generatedAt:new Date().toISOString(),historyDays:100,analysisDays:14,timezone:'Asia/Shanghai',candidateDefinition:'Theme-matched provisional cohort; author histories and promotion exposure not fully verified.',method:'Observed changes in latest update timestamp; before/after snapshot net gains. Overlapping updates and gaps over 45 minutes excluded; endpoint must be within 22.5 minutes after target. Baseline precedes release; gain is approximate. Not causal and may miss multiple releases.',latest,failures,events,groups}
await fs.writeFile(dir+'/summary.json',JSON.stringify(result,null,2)+'\n')
console.log('Peers:',latest.length,'Failures:',failures.length,'Observed events:',events.length)
