import {createDatabaseFromSeed,createDatabase} from './server/core/database/index.ts'
import {seed_home_machine_row} from './server/environments/bootstrap.ts'
import {readFileSync,writeFileSync} from 'node:fs'
import {conversation_event_payload_from_canonical_json as decode} from './server/conversation/record/codec.ts'
const [path,id,turns,name]=process.argv.slice(2)
const database=createDatabase(path),n=Number(turns)
const {append_projection}=name==='staging'?await import('./server/conversation/views/data/writer.ts'):{append_projection:()=>{}}
database.write(tx=>{
let i=tx.get('SELECT latest_sequence FROM conversations WHERE conversation_id=?',[id]).latest_sequence
function add(kind,p){
const payload=JSON.stringify(p)
tx.run("INSERT INTO conversation_events VALUES(?,?,?,?,?)",[id,++i,kind,payload,i])
append_projection(tx,[{conversation_id:id,sequence:i,kind,payload:decode(kind,payload),created_at:i}])
}
for(let j=0;j<n;j++){
add('prompt',{content:[{piece:'text',text:'Check work '+j}],mode:'queue',sender_label:'Owner',sender:{kind:'owner',id:'owner'}})
for(const status of ['pending','in_progress','completed'])add('plan_updated',{entries:[{text:'Check work '+j,status}]})
for(const tool of ['Read','Bash','Edit','Verify']){
const tool_call_id=tool+j
add('tool_call_started',{tool_call_id,title:tool,tool_kind:'execute',detail:'Synthetic input '+j})
add('tool_call_finished',{tool_call_id,tool_call_status:'completed',detail:'Synthetic result '+j})
}
add('message_to_owner',{content:[{piece:'text',text:'Checked work '+j}],sender_label:'chief',sender:{kind:'chief',id:'chief'},recipient:{kind:'owner',id:'owner'}})
add('turn_ended',{ending:'completed',error_summary:null})
}
tx.run("UPDATE conversations SET latest_sequence=? WHERE conversation_id=?",[i,id])
})
database.close()
