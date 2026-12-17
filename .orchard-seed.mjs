import {createDatabase} from './server/core/database/index.ts'
import {conversation_event_payload_from_canonical_json as decode} from './server/conversation/record/codec.ts'
const [path,id,shape,ticket,name]=process.argv.slice(2)
if(process.env.PLAN_TEST_MODE!=='1'||process.env.PLAN_DB_PATH!==path)throw Error('test host only')
const database=createDatabase(path)
const {append_projection}=name==='stored'?await import('./server/conversation/views/data/writer.ts'):{}
const {build_facts_batch}=name==='candidate'?await import('./server/conversation/record/data/rebuild_facts.ts'):{}
const n=shape==='short'?5000:Number(shape)
const sender={kind:'ticket',id:ticket},recipient={kind:'owner',id:'owner'}
const now=Number(new Date(process.env.PLAN_FAKE_NOW))/1000
database.write(tx=>{
 let seq=tx.get('SELECT latest_sequence FROM conversations WHERE conversation_id=?',[id]).latest_sequence
 if(seq!==1)throw Error('seed '+seq)
 const add=(kind,payload)=>{
  const raw=JSON.stringify(payload)
  tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)',[id,++seq,kind,raw,now])
  append_projection?.(tx,[{conversation_id:id,sequence:seq,kind,payload:decode(kind,raw),created_at:now}])
 }
 const start=tool_call_id=>add('tool_call_started',{title:'Bash',tool_kind:'execute',tool_call_id,detail:'Inspect tree '+seq})
 const finish=tool_call_id=>add('tool_call_finished',{tool_call_id,tool_call_status:'completed',detail:'OK'})
 const reply=()=>add('message_to_owner',{content:[{piece:'text',text:'Row '+seq+' has healthy leaves.'}],sender,recipient,sender_label:'Orchard review'})
 if(shape==='short'){
  for(let i=0;i<999;i++){
   start('tree'+i)
   if(i<10)reply();else finish('tree'+i)
   reply()
   add('turn_ended',{ending:'completed'})
   add('prompt',{content:[{piece:'text',text:'Check the next row.'}],sender:recipient,recipient:sender,sender_label:'owner',mode:'queue'})
  }
  reply()
 }else{
  for(let i=0;i<10;i++){start('tree'+i);reply()}
  while(seq<n-3){
   if(seq%19===0||seq===n-4)reply()
   else {const call='tree'+seq;start(call);finish(call)}
  }
 }
 if(seq!==n-3)throw Error('seed end '+seq)
 tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?',[seq,id])
})
if(build_facts_batch)while(database.write(tx=>build_facts_batch(tx,id))){}
database.close()
