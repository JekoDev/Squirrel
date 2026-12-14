const player = document.querySelector('video');
if (location.protocol==='file:') {
  const live=document.querySelector('.live');
  if (live.href.endsWith('/demo/')) live.href+='index.html';
}
const choices = document.querySelectorAll('.choices a');
for (const link of choices) link.addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  for (const other of choices) other.removeAttribute('aria-current');
  link.setAttribute('aria-current','true');
  player.setAttribute('aria-label',link.querySelector('strong').textContent);
  player.poster = link.dataset.poster;
  player.src = link.href;
  player.play().catch(() => { /* Keep native controls available. */ });
  if (matchMedia('(max-width: 800px)').matches) player.scrollIntoView({block:'center'});
});
