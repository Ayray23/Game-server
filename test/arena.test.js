const test=require('node:test'),assert=require('node:assert/strict')
const {fresh,play}=require('../src/arena')
test('vanishing frees oldest and terminates repetition',()=>{
 let s=fresh('vanishing')
 for(let i=0;i<40&&!s.result;i++){
  s=play(s,[0,1,2,3,7,5,6,8][i%8])
  if(i===6)assert.equal(s.board[0],null)
 }
 assert.equal(s.result,'draw')
})
test('ultimate forces destination and scores captured boards',()=>{
 const s=play(fresh('ultimate'),1)
 assert.equal(play(s,0),null)
 assert.ok(play(s,9))
 const t=fresh('ultimate');t.won[0]=t.won[1]='X';t.board[18]=t.board[19]='X'
 assert.equal(play(t,20).result,'X')
})
test('power actions are restricted',()=>{
 let s=play(fresh('power'),0);s=play(s,1)
 assert.equal(play(s,1,'swap',2),null)
 s=play(s,1,'swap',0);assert.equal(s.board[0],'O')
 s=play(s,4,'block');assert.equal(play(s,5,'block'),null)
 assert.equal(play(s,4),null)
 assert.equal(play(fresh(),1,'block'),null)
})
test('infinity requires five in a row without wrapping',()=>{
 let s=fresh('infinity');for(const i of [7,8,9,10])s.board[i]='X'
 assert.equal(play(s,11).result,null)
 s=fresh('infinity');for(const i of [8,16,24,32])s.board[i]='X'
 assert.equal(play(s,40).result,'X')
})
