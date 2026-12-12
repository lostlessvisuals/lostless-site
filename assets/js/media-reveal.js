// Run in the head so cached embeds cannot finish before the load listener.
(() => {
  if (!('IntersectionObserver' in window) || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return;

  const frameReady = event => {
    if (event.target.tagName === 'IFRAME') event.target.classList.add('media-ready');
  };
  document.addEventListener('load', frameReady, true);
  document.addEventListener('error', frameReady, true);

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      target.classList.add('in-view');

      const media = target.querySelector('img, video[poster], iframe');
      if (!media || media.classList.contains('media-ready')) continue;

      // Keep text accessible while media loads. Never strand a blocked player.
      const show = () => media.classList.add('media-ready');
      const timeout = setTimeout(show, 6000);
      if (media.tagName === 'IFRAME') continue;

      // A native video with preload="none" won't emit loadeddata until play.
      // Decode its poster independently, without fetching or starting the video.
      let preview = media;
      if (media.tagName === 'VIDEO') {
        preview = new Image();
        preview.src = media.poster;
      }
      const ready = () => {
        clearTimeout(timeout);
        show();
      };
      if (preview.decode) preview.decode().then(ready, ready);
      else ready();
    }
  }, { rootMargin: '0px 0px 60px' });

  document.addEventListener('readystatechange', () => {
    document.querySelectorAll('[data-reveal]').forEach(item => observer.observe(item));
  }, { once: true });
  document.documentElement.classList.add('fade-media');
})();
