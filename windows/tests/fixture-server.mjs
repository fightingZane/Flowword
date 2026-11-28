import { createServer } from 'node:http';
// 原生版端到端检查用的本机测试页：/ 是一段英文；/video.html 是会动的「视频」画面 + 英文字幕 + 一段可划词的英文，并播放一段几乎无声的音频，让浏览器向系统报告「正在播放」
const page = '<!doctype html><title>FlowWord fixture</title><body style="font:24px Georgia;padding:40px"><p id="p">Engineers take it for granted that thermal design must balance weight, cost and comfort.</p></body>';
const video = `<!doctype html><title>FlowWord video fixture</title>
<body style="margin:0;background:#111;color:#eee;font:22px Georgia">
<div id="stage" style="position:relative;width:960px;height:540px;margin:24px auto 0;overflow:hidden;background:#203040">
  <canvas id="c" width="960" height="540" style="position:absolute;inset:0"></canvas>
  <div style="position:absolute;left:0;right:0;bottom:44px;text-align:center"><span id="cap" style="background:rgba(0,0,0,.75);color:#fff;font:600 34px Arial,sans-serif;padding:4px 12px">We should take advantage of this opportunity</span></div>
</div>
<p id="para" style="width:900px;margin:22px auto;line-height:1.6">The committee will carefully evaluate every proposal before making a final decision.</p>
<button id="start-timeline" hidden>Start caption timeline fixture</button>
<audio id="a" loop></audio>
<script>
const c = document.getElementById('c').getContext('2d'); let t = 0;
(function draw() { t += 1; for (let i = 0; i < 12; i++) { c.fillStyle = 'hsl(' + ((t * 3 + i * 30) % 360) + ',55%,' + (30 + i * 3) + '%)'; c.fillRect(((t * 7 + i * 80) % 1040) - 80, i * 45, 120, 45); } requestAnimationFrame(draw); })();
// 生成 60 秒几乎无声的音频（振幅极小），浏览器会把它当作正在播放的媒体
const rate = 8000, seconds = 60, n = rate * seconds, buffer = new ArrayBuffer(44 + n * 2), view = new DataView(buffer);
const text = (o, s) => [...s].forEach((ch, i) => view.setUint8(o + i, ch.charCodeAt(0)));
text(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, n * 2, true);
for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 3) * 6), true);
const audio = document.getElementById('a'); audio.src = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' })); audio.volume = 0.05;
const run = new URLSearchParams(location.search).get('run');
if (run) document.title += ' ' + run;
navigator.mediaSession.metadata = new MediaMetadata({ title: document.title });
navigator.mediaSession.setActionHandler('seekto', ({ seekTime }) => { audio.currentTime = seekTime; });
audio.addEventListener('timeupdate', () => {
  if (Number.isFinite(audio.duration)) navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate });
});
if (location.hash === '#input') {
  const button = document.getElementById('start-timeline');
  const labels = [
    'We should take advantage of this opportunity', 'The engineers discuss the new design',
    'A quiet room is better for studying', 'The museum is closed on Monday',
    'Please remember to bring the tickets', 'The bridge connects the two villages',
    'Learning together makes the work easier', 'The train arrives before noon',
  ];
  const caption = document.getElementById('cap');
  button.hidden = false;
  button.addEventListener('click', () => {
    audio.currentTime = 0;
    const render = () => caption.textContent = labels[Math.min(labels.length - 1, Math.floor(audio.currentTime / 4.3))];
    render(); audio.addEventListener('timeupdate', render, { passive: true });
    void audio.play();
  }, { once: true });
}
audio.play().catch(() => document.title = 'autoplay blocked');
window.state = () => ({ paused: audio.paused, time: audio.currentTime });
if (location.hash === '#select') getSelection().selectAllChildren(document.getElementById('para'));   // 自动化检查读取选区用
</script></body>`;
const vtt = `WEBVTT

00:00:00.000 --> 00:00:03.200
So I bought more

00:00:03.250 --> 00:00:06.800
than we originally planned.

00:00:07.200 --> 00:00:11.500
We should take advantage of this opportunity.
`;
const trackPage = `<!doctype html><title>FlowWord track video fixture</title>
<body style="margin:0;background:#111;color:#eee;font:20px Georgia">
<video id="v" controls width="960" height="540" style="display:block;margin:20px auto;background:#000">
  <track kind="subtitles" srclang="en" label="English" src="/fixture.vtt" default>
</video>
</body>`;
createServer((request, response) => {
  if (request.url?.startsWith('/fixture.vtt')) {
    response.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' });
    response.end(vtt);
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(request.url?.startsWith('/video-track') ? trackPage : request.url?.startsWith('/video') ? video : page);
}).listen(18631, '127.0.0.1', () => console.log('fixture ready'));
