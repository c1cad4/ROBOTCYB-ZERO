export function reader(){
  return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RobotCYB · Чтение</title>
<style>body{margin:8vh auto;padding:0 6%;max-width:34rem;background:#090e11;color:#effff7;font:17px/1.5 system-ui}small{color:#63ffbc;letter-spacing:.15em}textarea,button{border-radius:16px;padding:15px;font:inherit;color:inherit;background:#162226;border:1px solid #314844}textarea{width:100%;box-sizing:border-box;margin:12px 0}button:first-of-type{background:#65ffbc;color:#081313}button:disabled{opacity:.5}p{color:#c0cdca}</style>
<small>◉ ROBOTCYB</small><h1>Прочитать вслух</h1><label for="input">Вставь ответ из чата</label><textarea maxlength="3000" id="input" rows="7" autocomplete="off" spellcheck="false"></textarea>
<button id="play" disabled>Слушать</button> <button id="stop">Остановить</button><p id="status" role="status">Ищу голос на устройстве…</p>
<script>
const synth=window.speechSynthesis,box=document.querySelector('textarea'),play=document.querySelector('#play'),statusBox=document.querySelector('#status');
let voice,active;
function refresh(){
 voice=synth?.getVoices().find(v=>v.localService&&/^ru(-|$)/i.test(v.lang));
 play.disabled=!voice;
 statusBox.textContent=voice?'Локальный голос · '+voice.name:'Нет местного русского голоса. Открой страницу в системном браузере или установи голос в настройках устройства.';
}
function halt(){active=null;synth?.cancel()}
if(synth)synth.onvoiceschanged=refresh;
refresh();
play.onclick=()=>{
 halt();
 if(!box.value.trim()){box.focus();return}
 const u=active=new SpeechSynthesisUtterance(box.value);
 u.voice=voice;u.lang=voice.lang;
 u.onerror=()=>{if(active===u)statusBox.textContent='Не удалось прочитать. Попробуй короткий отрывок.'};
 u.onend=()=>{if(active===u)refresh()};
 statusBox.textContent='Читаю…';synth.speak(u);
};
document.querySelector('#stop').onclick=()=>{halt();refresh()};
window.onpagehide=()=>{halt();box.value=''};
</script></html>`,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"}});
}