import {createDatabase} from './server/core/database/index.ts'
const [path,id,pairs,name]=process.argv.slice(2)
const database=createDatabase(path)
const {append_projection}=name==='staging'?await import('./server/conversation/views/data/writer.ts'):{append_projection:()=>{}}
const {conversation_event_payload_from_canonical_json:decode}=await import('./server/conversation/record/codec.ts')
database.write(tx=>{
let seq=tx.get('SELECT latest_sequence FROM conversations WHERE conversation_id=?',[id]).latest_sequence
const add=(kind,payload)=>{tx.run("INSERT INTO conversation_events VALUES(?,?,?,?,?)",[id,++seq,kind,JSON.stringify(payload),Math.floor(Date.now()/1000)])
append_projection(tx,[{conversation_id:id,sequence:seq,kind,payload:decode(kind,JSON.stringify(payload)),created_at:Math.floor(Date.now()/1000)}])
}
for(let i=0;i<Number(pairs);i++){
const tool_call_id='tree'+i
add('tool_call_started',{title:'Bash',tool_kind:'execute',tool_call_id,detail:'Inspect tree '+i})
add('tool_call_finished',{tool_call_id,tool_call_status:'completed',detail:'OK'})
}
tx.run("UPDATE conversations SET latest_sequence=? WHERE conversation_id=?",[seq,id])
console.log('seed',id,seq)
})
database.close()
