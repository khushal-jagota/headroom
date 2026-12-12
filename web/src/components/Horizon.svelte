<!-- A small landscape for the two places where there is no document on the desk. -->
<svg viewBox="0 0 320 116" fill="none" aria-hidden="true">
  <circle cx="204" cy="40" r="29" fill="var(--sun)" />
  <path fill="var(--surface-1)" d="M37 78 90 55 110 58 146 26 153 30 157 27 173 41 181 40 212 59 237 47 268 66 302 78Z"/>
  <g fill="currentColor">
    <path opacity=".27" d="M37 78 90 55 110 58 146 26 153 30 157 27 173 41 181 40 212 59 237 47 268 66 302 78Z"/>
    <path opacity=".65" d="M94 69 145 27 137 42 143 40 116 71ZM146 61 158 30 167 41 163 39 175 51 164 47 181 62ZM174 56 181 42 210 60 196 58 202 63Z"/>
    <path d="M12 79 53 62 76 63 89 58 140 74 152 80ZM161 80 192 70 215 68 247 55 270 65 278 64 310 80Z"/>
    {#each [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15] as i}
      <path d="M-5 0 -2 -5 -4 -5 0 -15 4 -5 2 -5 5 0Z" transform={`translate(${26+i*5} ${76-Math.min(i*1.6,13,22-i)}) scale(.8 ${.35+(i*7%11)/10})`}/>
      <path d="M-4 0 0 -13 4 0Z" transform={`translate(${218+i*4} ${71-Math.min(i,13,22-i)}) scale(.75 ${.3+(i*3%7)/9})`}/>
    {/each}
  </g>
  <g stroke="currentColor" stroke-linecap="round" stroke-width="1.5">
    <path d="M10 80h300M52 84h79m-35 5h45m-26 6h25m-11 5h24m-9 5h22m42-20h64m-81 5h51m-59 6h18m12 0h8m-53 5h38m-29 5h8" opacity=".7"/>
    <path d="M77 26q6 0 10 5 2-6 10-7m-1 14q4 0 7 3 2-4 7-5"/>
    <path d="M170 83h27m-42 5h24m-31 6h28m-17 5h4" stroke="var(--sun)" stroke-width="2.5"/>
  </g>
</svg>

<style>
  svg { width:min(100%, 300px); height:auto; color:var(--accent-bright); }
</style>
