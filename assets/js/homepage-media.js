(() => {
  const main = document.querySelector('main');
  if (!main) {
    return;
  }

  const fadeClass = 'lazy-fade';
  const loadedClass = 'is-loaded';
  const boundClass = 'lazy-fade-bound';
  const videoLoadedFlag = 'videoLoaded';
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const preferMp4 = window.matchMedia('(pointer: coarse)').matches;
  const viewer = document.querySelector('#gallery-viewer');
  const hasViewer = typeof viewer?.showModal === 'function';
  const videoStates = new Map();
  const previewVideos = new WeakMap();
  const revealOnNextPaint = (node) => {
    if (!node || node.classList.contains(loadedClass)) {
      return;
    }

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        node.classList.add(loadedClass);
      });
    });
  };

  const whenImageReady = (image, reveal) => {
    if (typeof image.decode === 'function') {
      image.decode().then(reveal, reveal);
    } else if (image.complete) {
      reveal();
    } else {
      image.addEventListener('load', reveal, { once: true });
      image.addEventListener('error', reveal, { once: true });
    }
  };

  const loadVideoPoster = (video) => {
    if (!video.getAttribute('poster') && video.dataset.poster) {
      video.setAttribute('poster', video.dataset.poster);
    }
    if (video.getAttribute('poster')) video.classList.add(loadedClass);
  };

  const removeMotionFallback = (state) => {
    if (!state.motionFallback) return;
    state.motionFallback.remove();
    state.motionFallback = null;
    if (state.startButton) state.startButton.hidden = true;
  };

  const showMotionFallback = (video, state) => {
    if (!preferMp4 || state.motionFallback || !video.poster || !video.parentElement) return;
    if (!state.surface) {
      const surface = document.createElement('div');
      surface.className = 'video-preview-surface';
      video.before(surface);
      surface.appendChild(video);
      state.surface = surface;
      previewVideos.set(surface, video);
      playbackObserver.unobserve(video);
      playbackObserver.observe(surface);
    }

    const cover = document.createElement('picture');
    cover.className = 'video-preview-cover';
    cover.setAttribute('aria-hidden', 'true');
    const image = document.createElement('img');
    image.alt = '';
    const preview = prefersReducedMotion ? '' : video.dataset.motionPreview;
    const mp4 = !prefersReducedMotion && !state.nativeControls &&
      video.querySelector('source[type="video/mp4"][data-src]')?.dataset.src;
    if (preview || mp4) {
      const source = document.createElement('source');
      source.type = preview ? 'image/webp' : 'video/mp4';
      source.srcset = preview || mp4;
      image.addEventListener('error', () => {
        source.remove();
        image.src = video.poster;
      }, { once: true });
      cover.appendChild(source);
    }
    image.src = video.poster;
    cover.appendChild(image);
    state.surface.appendChild(cover);
    state.motionFallback = cover;
    if (state.startButton) state.startButton.hidden = false;
  };

  const loadVideoSources = (video) => {
    if (!video || video.dataset[videoLoadedFlag] === 'true') {
      return;
    }

    loadVideoPoster(video);
    const sources = [...video.querySelectorAll('source[data-src]')];
    // H.264 MP4 is the dependable choice on mobile Safari and older phones.
    // Keep WebM first on computers because it is substantially lighter there.
    if (preferMp4) {
      sources.sort((a, b) => {
        const aIsMp4 = a.type === 'video/mp4' ? 0 : 1;
        const bIsMp4 = b.type === 'video/mp4' ? 0 : 1;
        return aIsMp4 - bIsMp4;
      });
    }
    if (preferMp4) sources.forEach(source => video.appendChild(source));
    video.dataset[videoLoadedFlag] = 'true';
    sources.forEach((source) => {
      if (!source.src) {
        source.src = source.dataset.src;
      }
    });

    if (sources.length > 0) {
      video.load();
    }
  };

  const handleImage = (img) => {
    if (!img || img.classList.contains(boundClass) || img.closest('.video-preview-cover')) {
      return;
    }

    if (img.dataset.heroReveal === 'true') {
      img.classList.add(boundClass);
      whenImageReady(img, () => revealOnNextPaint(img));
      return;
    }

    img.classList.add(fadeClass, boundClass);

    if (!img.hasAttribute('loading')) {
      img.setAttribute('loading', 'lazy');
    }

    if (img.complete && img.naturalWidth > 0) {
      revealOnNextPaint(img);
      return;
    }

    img.addEventListener(
      'load',
      () => {
        revealOnNextPaint(img);
      },
      { once: true }
    );
  };

  // Read current geometry again at readiness/promise boundaries: observer entries
  // can become stale while a request is pending or masonry columns settle.
  const isVisible = (video) => {
    if (viewer?.open && !viewer.contains(video)) return false;
    const rect = video.getBoundingClientRect();
    return video.isConnected && !document.hidden && rect.width > 0 && rect.height > 0 &&
      rect.bottom > 0 && rect.top < window.innerHeight &&
      rect.right > 0 && rect.left < window.innerWidth;
  };

  const wantsPlayback = (video, state) => isVisible(video) &&
    state.intent !== 'pause' && !state.failed &&
    (!prefersReducedMotion || state.intent === 'play');

  const updatePlaybackAction = (video, state) => {
    if (state.nativeControls || state.galleryArtwork) return;
    // The artwork is its own playback and recovery target.
    const needsAction = state.togglePlayback || (video.paused && !state.pending &&
      (state.failed || state.blocked || prefersReducedMotion));
    if (needsAction) {
      video.setAttribute('role', 'button');
      video.setAttribute('tabindex', '0');
      const action = state.failed ? 'Retry' : video.paused ? 'Play' : 'Pause';
      video.setAttribute('aria-label', `${action}: ${state.label}`);
    } else {
      video.removeAttribute('role');
      video.removeAttribute('tabindex');
      video.setAttribute('aria-label', state.label);
    }
  };

  const pauseVideo = (video, state) => {
    if (state.nativeControls && !video.paused) state.internalPause = true;
    video.pause();
  };

  const stopVideo = (video, state) => {
    const wasPending = state.pending !== null;
    state.pending = null;
    state.generation += 1;
    video.autoplay = false;
    if (!video.paused || wasPending) pauseVideo(video, state);
    updatePlaybackAction(video, state);
  };

  const playVideo = (video, state) => {
    if (!wantsPlayback(video, state) || state.blocked || state.pending || !video.paused) return;
    const generation = ++state.generation;
    state.pending = generation;
    updatePlaybackAction(video, state);
    // Gesture recovery calls play synchronously, before any readiness events.
    try {
      Promise.resolve(video.play()).then(() => {
        if (!wantsPlayback(video, state) && !video.paused) pauseVideo(video, state);
        if (state.generation !== generation) return;
        state.pending = null;
        updatePlaybackAction(video, state);
      }).catch((error) => {
        if (state.generation !== generation) return;
        state.pending = null;
        if (error.name === 'NotSupportedError') {
          state.failed = true;
          if (!video.getAttribute('poster')) video.classList.remove(loadedClass);
        }
        // A load/visibility interruption is not an autoplay-policy denial.
        if (error.name === 'NotAllowedError' && isVisible(video)) {
          state.blocked = true;
          showMotionFallback(video, state);
        }
        updatePlaybackAction(video, state);
      });
    } catch (_) {
      state.pending = null;
      state.blocked = true;
      if (isVisible(video)) showMotionFallback(video, state);
      updatePlaybackAction(video, state);
    }
  };

  const syncVideo = (video) => {
    const state = videoStates.get(video);
    if (!state) return;
    if (!wantsPlayback(video, state)) {
      if (!isVisible(video)) {
        state.blocked = false;
        removeMotionFallback(state);
      } else if (prefersReducedMotion && state.intent === 'auto' && state.nativeControls) {
        showMotionFallback(video, state);
      }
      stopVideo(video, state);
      return;
    }
    // Safari can still start natively after a rejected scripted play request.
    video.autoplay = !prefersReducedMotion;
    loadVideoSources(video);
    // play() must initiate the visible load: browsers honoring preload="none"
    // may never emit loadeddata until playback has actually been requested.
    playVideo(video, state);
  };

  const handleVideo = (video) => {
    if (!video || video.classList.contains(boundClass)) {
      return;
    }

    const togglePlayback = video.hasAttribute('data-playback-toggle');
    const autoplayVideo = video.hasAttribute('data-autoplay-video');
    const tile = video.closest('.gallery-item');
    if (!autoplayVideo && !togglePlayback && !tile) return;
    const nativeControls = autoplayVideo && video.hasAttribute('controls');
    const parent = video.parentElement;
    const revealVisual = !prefersReducedMotion && parent?.hasAttribute('data-video-reveal');
    const state = { label: video.getAttribute('aria-label') || 'portfolio video',
      intent: 'auto', blocked: false, failed: false, togglePlayback,
      nativeControls, galleryArtwork: hasViewer && !!tile, internalPause: false,
      surface: null, motionFallback: null, startButton: null,
      pending: null, generation: 0, loadingStarted: false, sourceErrorTimer: null,
      failedSources: new Set() };
    videoStates.set(video, state);

    // The native poster and the decoded video share the same surface.
    video.classList.add(fadeClass, boundClass);
    if (video.getAttribute('poster')) video.classList.add(loadedClass);
    video.defaultMuted = true;
    video.muted = true;
    video.playsInline = true;
    video.autoplay = false;
    if (!nativeControls) video.controls = false;
    video.loop = !prefersReducedMotion && (!nativeControls || video.loop);
    video.addEventListener('loadstart', () => {
      if (video.dataset[videoLoadedFlag] !== 'true') return;
      clearTimeout(state.sourceErrorTimer);
      state.loadingStarted = true;
      state.failedSources.clear();
    });
    const ready = () => {
      if (video.readyState >= 2 && !video.error) {
        clearTimeout(state.sourceErrorTimer);
        state.failed = false;
        state.failedSources.clear();
        video.classList.add(loadedClass);
      }
      syncVideo(video);
    };
    video.addEventListener('loadeddata', ready);
    video.addEventListener('canplay', ready);
    if (nativeControls) video.addEventListener('play', () => {
      if (video.paused || !isVisible(video)) return;
      state.intent = 'play';
      state.blocked = false;
    });
    video.addEventListener('playing', () => {
      // Native autoplay may succeed after an earlier play() denial.
      state.blocked = false;
      removeMotionFallback(state);
      if (!wantsPlayback(video, state)) stopVideo(video, state);
      else updatePlaybackAction(video, state);
    });
    video.addEventListener('pause', () => {
      if (nativeControls && !state.internalPause && !video.ended && isVisible(video)) {
        state.intent = 'pause';
        video.autoplay = false;
      }
      state.internalPause = false;
      updatePlaybackAction(video, state);
    });
    video.addEventListener('ended', () => {
      state.intent = 'pause';
      stopVideo(video, state);
    });
    const failed = () => {
      if (!state.loadingStarted || video.dataset[videoLoadedFlag] !== 'true') return;
      state.failed = true;
      if (!video.getAttribute('poster')) video.classList.remove(loadedClass);
      stopVideo(video, state);
    };
    video.addEventListener('error', failed);
    const sources = [...video.querySelectorAll('source[data-src]')];
    sources.forEach(source => source.addEventListener('error', () => {
      if (!state.loadingStarted || video.dataset[videoLoadedFlag] !== 'true') return;
      state.failedSources.add(source);
      // Source selection can emit errors for candidates it subsequently replaces.
      // Only treat an exhausted selection as failure (NETWORK_NO_SOURCE = 3).
      if (state.failedSources.size === sources.length) {
        clearTimeout(state.sourceErrorTimer);
        state.sourceErrorTimer = setTimeout(() => {
          if (video.networkState === 3) failed();
        }, 100);
      }
    }));
    const activateVideo = () => {
      if (!isVisible(video)) return;
      if (togglePlayback && (!video.paused || state.pending)) {
        state.intent = 'pause';
        stopVideo(video, state);
        return;
      }
      if (!video.paused || state.pending) return;
      const retry = state.failed;
      state.intent = 'play';
      removeMotionFallback(state);
      state.blocked = false;
      state.failed = false;
      state.failedSources.clear();
      clearTimeout(state.sourceErrorTimer);
      loadVideoSources(video);
      if (retry) {
        state.loadingStarted = false;
        video.load();
      }
      syncVideo(video);
    };
    if (nativeControls && preferMp4) {
      const button = document.createElement('button');
      button.className = 'video-preview-start';
      button.type = 'button';
      button.textContent = 'Play with sound';
      button.setAttribute('aria-label', `Play ${state.label} with sound`);
      button.hidden = true;
      button.addEventListener('click', () => {
        if (!isVisible(video)) return;
        video.muted = false;
        activateVideo();
      });
      video.after(button);
      state.startButton = button;
    }
    if (!nativeControls && !state.galleryArtwork) {
      video.addEventListener('click', activateVideo);
      video.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        activateVideo();
      });
    }
    updatePlaybackAction(video, state);
    if (video.readyState >= 2) ready();
    loadObserver.observe(video);
    playbackObserver.observe(video);
    if (revealVisual) {
      const reveal = () => parent.classList.add(loadedClass);
      video.addEventListener('playing', reveal, { once: true });
      if (video.poster) {
        const poster = new Image();
        poster.src = video.poster;
        whenImageReady(poster, reveal);
      } else {
        reveal();
      }
    }
  };

  const loadObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        // On touch devices set native autoplay before attaching lazy sources.
        if (prefersReducedMotion || preferMp4) loadVideoPoster(entry.target);
        else loadVideoSources(entry.target);
        loadObserver.unobserve(entry.target);
      });
    },
    // Keep the look-ahead tight so a masonry page does not queue a whole row
    // of large videos while the visitor is still reading the header.
    { rootMargin: '100px 0px' }
  );

  const playbackObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => syncVideo(previewVideos.get(entry.target) || entry.target));
  }, { rootMargin: '0px' });

  document.addEventListener('visibilitychange', () => {
    videoStates.forEach((state, video) => syncVideo(video));
  });

  // Some mobile settings require a real gesture even for muted media. A normal
  // page interaction can unlock visible clips without a separate Play button.
  const recoverBlockedPlayback = (event) => {
    // Let both native controls and the custom video toggle handle their own taps.
    const videoControl = event.target?.closest?.('video[data-playback-toggle], video[data-autoplay-video]');
    if (prefersReducedMotion || videoControl) return;
    videoStates.forEach((state, video) => {
      if (!state.blocked || state.failed || !isVisible(video)) return;
      state.blocked = false;
      syncVideo(video);
    });
  };
  document.addEventListener('touchend', recoverBlockedPlayback, { passive: true });
  document.addEventListener('click', recoverBlockedPlayback);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') recoverBlockedPlayback(event);
  });

  const registerMedia = (node) => {
    if (!node) {
      return;
    }

    if (node.matches && node.matches('img')) {
      handleImage(node);
    }

    if (node.matches && node.matches('video')) {
      handleVideo(node);
    }

    if (node.querySelectorAll) {
      node.querySelectorAll('img').forEach(handleImage);
      node.querySelectorAll('video').forEach((video) => {
        handleVideo(video);
      });
    }
  };

  const setupGalleryViewer = () => {
    const stage = viewer.querySelector('.gallery-viewer-stage');
    let openedItem = null;

    const movePlayer = (video, destination, before = null) => {
      const state = videoStates.get(video);
      const player = state.surface || video;
      // Keep the decoder and playhead alive on browsers with state-preserving DOM moves.
      if (destination.moveBefore) destination.moveBefore(player, before);
      else destination.insertBefore(player, before);
      // Reparenting can abort an in-flight play() in older engines. The new location
      // gets its own attempt; a late rejection from the old location must not block it.
      if (state.pending !== null) {
        state.pending = null;
        state.generation += 1;
      }
    };

    main.querySelectorAll('.gallery-item').forEach(tile => {
      const media = tile.querySelector('video, img');
      const videoState = videoStates.get(media);
      const label = videoState?.label || media.alt;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'gallery-open';
      open.setAttribute('aria-label', `Enlarge ${label.replace(/^Portfolio video: /, '').replaceAll('-', ' ')}`);
      open.setAttribute('aria-haspopup', 'dialog');
      open.setAttribute('aria-controls', viewer.id);
      tile.appendChild(open);

      open.addEventListener('click', () => {
        if (openedItem) return;
        openedItem = { tile, open, video: videoState ? media : null, x: window.scrollX, y: window.scrollY };
        if (videoState) {
          // Keep the masonry column stable while its existing player is in the dialog.
          const { width, height } = tile.getBoundingClientRect();
          tile.style.aspectRatio = `${width} / ${height}`;
          movePlayer(media, stage);
          loadVideoPoster(media);
          videoState.blocked = false;
          if (videoState.failed && !prefersReducedMotion) {
            videoState.failed = false;
            videoState.failedSources.clear();
            media.load();
          }
        } else {
          const fullImage = new Image();
          fullImage.alt = media.alt;
          fullImage.src = media.src;
          stage.appendChild(fullImage);
        }
        viewer.showModal();
        videoStates.forEach((_, video) => syncVideo(video));
        if (window.plausible) window.plausible('Gallery Media Click', { props: { item: label } });
      });
    });

    viewer.addEventListener('close', () => {
      if (!openedItem) return;
      const { tile, open, video, x, y } = openedItem;
      if (video) {
        // Autoplay denial may have wrapped the player in a poster surface while expanded.
        movePlayer(video, tile, open);
        tile.style.removeProperty('aspect-ratio');
      }
      stage.replaceChildren();
      openedItem = null;
      open.focus({ preventScroll: true });
      window.scrollTo({ left: x, top: y, behavior: 'instant' });
      videoStates.forEach((_, item) => syncVideo(item));
    });
  };

  registerMedia(main);
  if (hasViewer) setupGalleryViewer();

  const mutationObserver = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      mutation.addedNodes.forEach((node) => {
        registerMedia(node);
      });
    });
  });

  mutationObserver.observe(main, { childList: true, subtree: true });
})();
