const modes = {
  classic:['Classic','Three in a row wins.'],
  vanishing:['Vanishing','Your fourth mark removes your oldest. Three repeats draw.'],
  blitz:['Blitz','Five seconds per move. Run out of time and lose the round.'],
  ultimate:['Ultimate','Win three mini boards in a line. Your square sends the opponent to that board.'],
  infinity:['Infinity','Connect five horizontally, vertically or diagonally on a 9×9 board.'],
  power:['Power Arena','Once per round, swap two opposite marks or permanently block an empty square.']
}
const fresh = (mode='classic') => ({
  mode, board:Array(['ultimate','infinity'].includes(mode)?81:9).fill(null),
  turn:'X', queues:{X:[],O:[]}, won:Array(9).fill(null), target:null,
  used:{X:false,O:false}, seen:{}, moves:0, result:null, line:[]
})
const other = t => t==='X'?'O':'X'
function line(board, n=3, k=3) {
  for(let i=0;i<board.length;i++){
    if(!['X','O'].includes(board[i]))continue
    for(const [x,y] of [[1,0],[0,1],[1,1],[-1,1]]){
      const col=i%n+x*(k-1)
      if(col<0||col>=n||Math.floor(i/n)+y*(k-1)>=n)continue
      let a=[i]
      for(let j=1;j<k && board[i+j*(x+y*n)]===board[i];j++)a.push(i+j*(x+y*n))
      if(a.length===k)return a
    }
  }
  return []
}
function legal(s,i){
  return !s.result && Number.isInteger(i)&&i>=0&&i<s.board.length&&!s.board[i]&&
    (s.mode!=='ultimate'||(!s.won[Math.floor(i/9)]&&(s.target===null||s.target===Math.floor(i/9))))
}
function play(s,i,action='place',from=null){
  if(s.result||!['place','swap','block'].includes(action))return null
  const t=s.turn,next=other(t),board=s.board.slice(),power=action!=='place'
  if(power&&(s.mode!=='power'||s.used[t]))return null
  if(action==='swap'){
    if(!Number.isInteger(from)||!Number.isInteger(i)||board[from]!==t||board[i]!==next)return null
    board[from]=next
  }else if(!legal(s,i))return null
  const r={...s,board,turn:next,moves:s.moves+1}
  if(power)r.used={...s.used,[t]:true}
  if(s.mode==='vanishing'){
    const q=[...s.queues[t],i]
    if(q.length>3)board[q.shift()]=null
    r.queues={...s.queues,[t]:q}
    const key=JSON.stringify([next,r.queues.X,r.queues.O])
    r.seen={...s.seen,[key]:(s.seen[key]||0)+1}
    if(r.seen[key]>=3||r.moves>=150)r.result='draw'
  }
  board[i]=action==='block'?'#':t
  if(s.mode==='ultimate'){
    const m=Math.floor(i/9),mini=board.slice(m*9,m*9+9)
    r.won=s.won.slice()
    if(line(mini).length)r.won[m]=t
    else if(mini.every(Boolean))r.won[m]='#'
    r.target=r.won[i%9]?null:i%9
    r.line=line(r.won)
    if(r.line.length)r.result=t
    else if(r.won.every(Boolean))r.result='draw'
  }else{
    r.line=s.mode==='infinity'?line(board,9,5):line(board)
    if(r.line.length)r.result=board[r.line[0]]
    else if(board.every(Boolean))r.result='draw'
  }
  return r
}
function division(points){
  return ['Bronze','Silver','Gold','Platinum','Diamond','Master','Grandmaster'][[9,24,48,90,150,240].filter(n=>points>=n).length]
}
module.exports={fresh,play,modes,legal,line}
