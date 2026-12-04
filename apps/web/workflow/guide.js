/* AInalog editorial walkthrough & click-to-stream video controller. Zero external IO until clicked. */
const root = document.getElementById('product-guide');
const byId = id => document.getElementById(id);
const RELEASE_VIDEO_BASE = 'https://github.com/AInalog-dev/AInalog/releases/download/demo-videos-v1/';
const REPO_URL = 'https://github.com/AInalog-dev/AInalog';

const FILMS = {
  comparison: {
    file: 'AInalog_vs_Codex_Comparison.mp4',
    poster: './demo-poster-cmp.webp',
    title: '同模型 5 分钟实测对比片 · AInalog + SpiceOwl vs 本地 Codex 直连 Virtuoso (5:16)',
  },
  launch: {
    file: 'AInalog_Launch_Film.mp4',
    poster: './demo-poster-film.webp',
    title: 'AInalog T28 五管 OTA 端到端完整宣传片 · 六章全景实录 (6:40)',
  },
};

function hydrateRepoLinks() {
  document.querySelectorAll('[data-github-link]').forEach(link => {
    link.href = REPO_URL;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  });
}

function announce(message) {
  const status = byId('demo-live-status');
  if (status) status.textContent = message;
}

function pauseOtherVideos(current) {
  root?.querySelectorAll('video').forEach(video => {
    if (video !== current && !video.paused) video.pause();
  });
}

function mountVideo(stage, autoplay = true) {
  if (!stage) return null;
  const { videoFile, videoPoster, videoTitle } = stage.dataset;
  const expectedSrc = RELEASE_VIDEO_BASE + videoFile;
  const existing = stage.querySelector('video');
  if (existing && existing.src === expectedSrc) {
    if (autoplay) {
      pauseOtherVideos(existing);
      const playPromise = existing.play();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
    }
    return existing;
  }
  const video = document.createElement('video');
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.poster = videoPoster || '';
  video.setAttribute('aria-label', videoTitle || 'AInalog 实拍演示视频');
  video.src = expectedSrc;
  video.addEventListener('play', () => pauseOtherVideos(video));
  stage.replaceChildren(video);
  announce('正在播放：' + (videoTitle || videoFile));
  if (autoplay) {
    pauseOtherVideos(video);
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
  }
  return video;
}

function initDualFilmTheater() {
  const drawer = byId('film-drawer');
  const stage = byId('film-stage');
  const drawerTitle = byId('film-drawer-title');
  const closeBtn = byId('film-close-btn');
  const toggleButtons = [...(root?.querySelectorAll('[data-film-toggle]') || [])];
  if (!drawer || !stage || !toggleButtons.length) return;

  let activeKey = null;

  const syncButtons = () => {
    toggleButtons.forEach(btn => {
      const key = btn.dataset.filmToggle;
      const isOpen = activeKey === key && !drawer.hidden;
      btn.setAttribute('aria-expanded', String(isOpen));
      btn.closest('.so-film-card')?.classList.toggle('is-active', isOpen);
      const label = btn.querySelector('[data-film-label]');
      if (label) {
        label.textContent = isOpen ? '收起当前影片' : btn.dataset.closedLabel || '展开播放完整视频';
      }
    });
  };

  const closeFilm = () => {
    const video = stage.querySelector('video');
    if (video && !video.paused) video.pause();
    drawer.hidden = true;
    activeKey = null;
    syncButtons();
  };

  const openFilm = (key, autoplay = true) => {
    const meta = FILMS[key];
    if (!meta) return;
    activeKey = key;
    drawer.hidden = false;
    stage.dataset.videoFile = meta.file;
    stage.dataset.videoPoster = meta.poster;
    stage.dataset.videoTitle = meta.title;
    if (drawerTitle) drawerTitle.textContent = meta.title;
    syncButtons();
    mountVideo(stage, autoplay);
  };

  toggleButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.filmToggle;
      if (!drawer.hidden && activeKey === key) closeFilm();
      else openFilm(key, true);
    });
  });

  closeBtn?.addEventListener('click', closeFilm);

  root.querySelectorAll('[data-open-film]').forEach(trigger => {
    trigger.addEventListener('click', event => {
      event.preventDefault();
      const key = trigger.dataset.openFilm || 'comparison';
      byId('ai-films')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      openFilm(key, true);
    });
  });
}

function initChapterFrames() {
  root.querySelectorAll('.so-chapter').forEach(chapter => {
    const stage = chapter.querySelector('.so-demo-stage');
    const posterBtn = stage?.querySelector('.so-poster-btn');
    const playChip = chapter.querySelector('[data-play-trigger]');

    posterBtn?.addEventListener('click', () => mountVideo(stage, true));
    playChip?.addEventListener('click', () => mountVideo(stage, true));
  });
}

function initTocSpy() {
  const tocLinks = [...root.querySelectorAll('[data-toc-link]')];
  const targets = tocLinks.map(link => byId(link.dataset.tocLink)).filter(Boolean);
  if (!tocLinks.length || !targets.length || typeof IntersectionObserver === 'undefined') return;

  const setCurrent = id => {
    tocLinks.forEach(link => {
      link.classList.toggle('is-current', link.dataset.tocLink === id);
    });
  };

  const observer = new IntersectionObserver(entries => {
    const visible = entries.filter(e => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
    if (visible[0]?.target?.id) setCurrent(visible[0].target.id);
  }, { rootMargin: '-18% 0px -56% 0px', threshold: [0.1, 0.35] });

  targets.forEach(el => observer.observe(el));
}

function initReferenceAndHashNavigation() {
  const ref = byId('sc-reference');
  root?.querySelectorAll('[data-reference]').forEach(link => {
    link.addEventListener('click', () => {
      if (ref) ref.open = true;
    });
  });

  const handleHash = (smooth = false) => {
    const id = location.hash.slice(1);
    root?.querySelectorAll('.is-target').forEach(el => el.classList.remove('is-target'));
    if (!id) return;
    if (/^(stage-|public-sources|responsibility|provenance|sc-reference)/.test(id)) {
      if (ref) ref.open = true;
      byId(id)?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
      return;
    }
    const target = byId(id);
    if (target?.matches('.so-chapter, .so-chapter-benchmark')) {
      target.classList.add('is-target');
      target.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' });
    }
  };

  if (new URLSearchParams(location.search).has('stage') || new URLSearchParams(location.search).has('case')) {
    if (ref) ref.open = true;
  }
  handleHash(false);
  window.addEventListener('hashchange', () => handleHash(true));
}

hydrateRepoLinks();
if (root) {
  initDualFilmTheater();
  initChapterFrames();
  initTocSpy();
  initReferenceAndHashNavigation();
}
