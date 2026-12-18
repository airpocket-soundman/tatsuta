// The companion's videos. Only the floating companion plays; message avatars are still images.
const videos = () => document.querySelectorAll('video.avatar');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const BUILDING = /実装|作成|生成|構築|制作|編集|修正|ビルド|テスト|コード|implement|build|edit|write|test/i;
const THINKING = /考え|検討|分析|think/i;

export function clipFor(state, progress = '') {
  if (state === 'working') return BUILDING.test(progress) ? 'making' : !progress || THINKING.test(progress) ? 'thinking' : 'pc';
  return state === 'done' ? 'celebrate' : state === 'error' ? 'error' : 'idle';
}

// A scene without a video of its own borrows the next one in line.
const FALLBACK = { thinking: 'pc', pc: 'idle', making: 'pc', celebrate: 'idle', error: 'idle' };
const BUILT_IN = {
  poster: '/media/tatsuta-avatar.jpg', bust: true,
  scenes: Object.fromEntries(['idle', 'pc', 'making', 'celebrate'].map(name => [name, `/media/tatsuta-${name}.mp4`])),
};

// Returns the scene actually shown and its video.
export function sceneSource(scenes, name) {
  while (!scenes[name] && FALLBACK[name]) name = FALLBACK[name];
  return { clip: name, src: scenes[name] };
}

// Until the saved choice is known, a custom avatar must not flash the built-in Tatsuta.
const saved = (() => { try { return JSON.parse(localStorage.getItem('tatsuta-settings'))?.avatarId; } catch { return null; } })();
let avatar = BUILT_IN, current = 'idle', pending = Boolean(saved) && saved !== 'default';

/** null selects the built-in Tatsuta. */
export function setAvatar(next) {
  avatar = next?.scenes.idle ? next : BUILT_IN;
  pending = false;
  showClip(current);
}

function play(video) {
  if (still.matches || document.hidden || document.body.classList.contains('no-avatar')) return video.pause();
  video.play()?.catch(() => {});   // blocked autoplay (e.g. low power mode) leaves the poster
}

export function showClip(name) {
  current = name;
  const { clip, src } = sceneSource(avatar.scenes, name);
  if (pending) return;
  for (const video of videos()) {
    video.dataset.clip = clip;   // style.css frames the waiting clip as a bust shot
    video.toggleAttribute('data-full', !avatar.bust);
    if (video.getAttribute('src') !== src) {
      if (avatar.poster) video.setAttribute('poster', avatar.poster); else video.removeAttribute('poster');
      video.muted = true;
      // Hide the previous avatar's last frame until the new clip has one of its own.
      video.dataset.loading = '';
      video.addEventListener('loadeddata', () => { if (video.getAttribute('src') === src) delete video.dataset.loading; }, { once: true });
      video.setAttribute('src', src);
      video.load();
    }
    play(video);
  }
}

// An added video this browser cannot play falls back to the built-in Tatsuta.
for (const video of videos()) video.addEventListener('error', () => { delete video.dataset.loading; if (avatar !== BUILT_IN) setAvatar(null); });

const resume = () => videos().forEach(play);
document.addEventListener('visibilitychange', resume);
document.addEventListener('pointerdown', resume, { passive: true });
still.addEventListener?.('change', resume);
showClip('idle');
resume();
