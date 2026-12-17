import {createDatabase} from './server/core/database/index.ts'
const [path,id,pairs]=process.argv.slice(2)
const database=createDatabase(path)
database.write(tx=>{
let seq=tx.get('SELECT latest_sequence FROM conversations WHERE conversation_id=?',[id]).latest_sequence
const add=(kind,payload)=>tx.run("INSERT INTO conversation_events VALUES(?,?,?,?,?)",[id,++seq,kind,JSON.stringify(payload),Math.floor(Date.now()/1000)])
for(let i=0;i<Number(pairs);i++){
const tool_call_id='tree'+i
add('tool_call_started',{title:'Bash',tool_kind:'execute',tool_call_id,detail:'Inspect tree '+i})
add('tool_call_finished',{tool_call_id,tool_call_status:'completed',detail:'OK'})
}
tx.run("UPDATE conversations SET latest_sequence=? WHERE conversation_id=?",[seq,id])
console.log('seed',id,seq)
})
database.close()
