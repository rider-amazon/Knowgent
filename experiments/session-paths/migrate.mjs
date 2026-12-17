import Database from 'better-sqlite3';
import {readFileSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {defaultDataRoot} from '../../src/application/data-root.ts';
import {resolveSessionReference,migrateSessionReferences} from '../../src/adapters/session-paths.ts';

// No model construction, task scheduler or credential reads. Dry run by default.
const root=resolve(process.env.TEACHER_DATA_ROOT??defaultDataRoot()),apply=process.argv.includes('--apply');
const db=new Database(join(root,'teaching.sqlite'),{readonly:!apply,fileMustExist:true});db.pragma('busy_timeout=5000');
const hash=value=>createHash('sha256').update(value).digest('hex');
const tables=['courses','routes','states','messages','reports','evidence','changes','planning','route_history','backend_objects'];
const snapshot=()=>Object.fromEntries(tables.map(table=>[table,hash(JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()))]));
const files=()=>Object.fromEntries(readdirSync(join(root,'pi','sessions')).filter(name=>name.endsWith('.jsonl')).map(name=>[name,hash(readFileSync(join(root,'pi','sessions',name)))]));
try{
 const before=snapshot(),fileHashes=files();let materialized=0,unflushed=0,changes=0;
 const records=db.prepare('SELECT data FROM sessions').all().map(row=>JSON.parse(row.data));
 for(const record of records)if(record.reference){const hasMessages=!!db.prepare('SELECT 1 FROM messages WHERE session_id=? LIMIT 1').get(record.view.id);const found=resolveSessionReference(root,record.reference,!hasMessages);changes+=Number(found.reference.file!==record.reference.file);if(found.exists)materialized++;else unflushed++;}
 const migration=apply?migrateSessionReferences(db,root):{changed:0,backup:null};
 // Rebuild each saved Pi branch WITHOUT running models or modifying transcripts.
 const managers=new Map();for(const record of records)if(record.reference){const found=resolveSessionReference(root,record.reference);if(found.exists){const manager=SessionManager.open(found.path,join(root,'pi','sessions'),join(root,'pi'));assert.equal(manager.getSessionId(),record.reference.sessionId);manager.buildSessionContext();managers.set(record.view.id,manager);}}
 let quotes=0;const reports=db.prepare('SELECT data FROM reports').all().map(row=>JSON.parse(row.data));
 for(const report of reports)for(const item of [...report.payload.criteria,...(report.payload.learningProcess??[])])for(const ref of item.evidence){
  const entry=managers.get(report.teacherId)?.getEntry(ref.entryId);const msg=entry?.type==='message'?entry.message:undefined;
  let text=msg?.role==='user'?(typeof msg.content==='string'?msg.content:msg.content.filter(p=>p.type==='text').map(p=>p.text).join('')):undefined;
  if(text===undefined){const row=db.prepare("SELECT data FROM backend_objects WHERE kind='report-evidence' AND id=?").get(report.teacherId);text=row&&JSON.parse(row.data).find(e=>e.entryId===ref.entryId)?.text;}
  assert.ok(text?.includes(ref.quote),`Report evidence missing: ${report.id}/${ref.entryId}`);quotes++;
 }
 assert.deepEqual(snapshot(),before,'Unexpected changes to learning data or settings');assert.deepEqual(files(),fileHashes,'Unexpected transcript changes');
 const after=db.prepare('SELECT data FROM sessions').all().map(row=>JSON.parse(row.data));
 for(let i=0;i<records.length;i++){const a=structuredClone(records[i]),b=structuredClone(after[i]);delete a.reference;delete b.reference;assert.deepEqual(a,b,'Session identity/context changed');}
 if(apply)assert.ok(after.every(record=>!record.reference||record.reference.file.startsWith('pi/sessions/')));
 console.log(JSON.stringify({applied:apply,candidates:changes,...migration,validatedPiFiles:materialized,unflushedEmptySessions:unflushed,verifiedReportQuotes:quotes,pendingReports:reports.filter(r=>r.status==='pending').length,learningDataUnchanged:true,transcriptsUnchanged:true}));
}finally{db.close();}
