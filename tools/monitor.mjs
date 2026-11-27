// Public novel statistics only. No account or private data.
import fs from 'node:fs/promises'
import { parseNovelPage, parseTicketBody, novelUrl, ticketUrl } from '../lib/parse.js'
import { fetchText } from '../lib/http.js'
const dir = 'docs/monitor'
const id = 789330
const file = dir + '/789330.ndjson'
await fs.mkdir(dir, {recursive:true})
let old = ''
try { old = await fs.readFile(file, 'utf8') } catch (e) { if(e.code !== 'ENOENT') throw e }
const detail = parseNovelPage(await fetchText(novelUrl(id), {retries:0}))
const now = new Date()
if (!detail.title || !Number.isInteger(detail.collect)) throw new Error('Novel page could not be parsed; no sample written')
let tickets = null
await new Promise(r=>setTimeout(r,1500))
try { tickets = parseTicketBody(await fetchText(ticketUrl(id), {retries:0})) } catch(e) { console.warn('Ticket count unavailable:',e.message) }
const sample = {id, sampledAt:now.toISOString(), title:detail.title, collect:detail.collect, popularity:detail.clicks, tickets, words:detail.words, likes:detail.likes, lastUpdated:detail.updatedAt || null}
const rows = old.trim().split('\n').filter(Boolean).map(x=>JSON.parse(x))
const cutoff = now.getTime() - 100*86400000
const history = [...rows.filter(x=>Date.parse(x.sampledAt)>=cutoff),sample].sort((a,b)=>a.sampledAt.localeCompare(b.sampledAt))
await fs.writeFile(file,history.map(x=>JSON.stringify(x)).join('\n')+'\n')
await fs.writeFile(dir+'/latest.json',JSON.stringify(sample,null,2)+'\n')
console.log(JSON.stringify(sample,null,2))
