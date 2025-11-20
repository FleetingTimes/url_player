/**
 * URL 视频播放器主脚本
 * 功能点：
 *  - 解析用户输入的 URL，判断来源类型（直链 MP4/WebM/Ogg、HLS、DASH、YouTube、Vimeo、Dailymotion、PeerTube、Twitch、Facebook、Bilibili）
 *  - 根据类型选择合适的播放方式：<video>（直链/HLS/DASH）或嵌入 <iframe>（平台页）
 *  - 安全性考虑：仅对已知平台进行构造嵌入链接；直链只接受特定扩展名/协议
 *  - 友好交互：状态提示、示例链接、错误处理
 */

// 获取页面元素引用
const urlInput = document.getElementById('urlInput');
const parseBtn = document.getElementById('parseBtn');
const statusEl = document.getElementById('status');
const videoEl = document.getElementById('videoEl');
const iframeEl = document.getElementById('iframeEl');
const iframeWrapper = document.querySelector('.iframe-wrapper');
// 本地库相关元素
const openFileBtn = document.getElementById('openFileBtn');
const openDirBtn = document.getElementById('openDirBtn');
const fileInput = document.getElementById('fileInput');
const dirInput = document.getElementById('dirInput');
const fileListEl = document.getElementById('fileList');
const libraryDirEl = document.getElementById('libraryDir');
const libraryEmptyEl = document.getElementById('libraryEmpty');
const dropZoneEl = document.getElementById('dropZone');
const optLoopEl = document.getElementById('optLoop');
const optAutoNextEl = document.getElementById('optAutoNext');

// 本地库状态：当前目录名与文件列表
const localLibrary = {
  dir: null,
  files: [] // { name, size, type, file, url }
};
let currentLibraryIndex = null;

/**
 * 工具函数：设置状态提示文本
 * @param {string} text 文本内容
 * @param {boolean} isError 是否为错误状态
 */
function setStatus(text, isError = false) {
  statusEl.textContent = text || '';
  statusEl.classList.toggle('status--error', !!isError);
}

function setStatusLink(text, href) {
  statusEl.textContent = text || '';
  statusEl.classList.remove('status--error');
  if (href) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.marginLeft = '8px';
    a.textContent = '在B站打开';
    statusEl.appendChild(a);
  }
}

/**
 * 安全检查：只允许 http/https 协议
 * @param {URL} url URL 对象
 */
function isAllowedProtocol(url) {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

/**
 * 解析 URL（同步），识别通用类型并返回播放信息
 * @param {string} input 用户输入的 URL 字符串
 * @returns {{
 *   kind: 'file'|'hls'|'dash'|'youtube'|'vimeo'|'dailymotion'|'peertube'|'twitch'|'facebook'|'bilibili'|'unknown',
 *   src?: string,
 *   mime?: string,
 *   embed?: string,
 *   original?: string
 * }}
 */
function resolveSource(input) {
  let url;
  try {
    url = new URL(input);
  } catch (e) {
    return { kind: 'unknown' };
  }

  if (!isAllowedProtocol(url)) {
    return { kind: 'unknown' };
  }

  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.toLowerCase();
  const ext = pathname.split('.').pop();

  // 1) 直链文件（MP4 / WebM / Ogg）
  if (pathname.endsWith('.mp4')) {
    return { kind: 'file', src: url.toString(), mime: 'video/mp4' };
  }
  if (pathname.endsWith('.webm')) {
    return { kind: 'file', src: url.toString(), mime: 'video/webm' };
  }
  if (pathname.endsWith('.ogg') || pathname.endsWith('.ogv')) {
    return { kind: 'file', src: url.toString(), mime: 'video/ogg' };
  }

  // 2) HLS (m3u8)
  if (pathname.endsWith('.m3u8')) {
    return { kind: 'hls', src: url.toString(), original: url.toString() };
  }

  // 3) DASH (mpd)
  if (pathname.endsWith('.mpd')) {
    return { kind: 'dash', src: url.toString(), original: url.toString() };
  }

  // 4) YouTube
  // 支持形式：
  //  - https://www.youtube.com/watch?v=VIDEO_ID
  //  - https://youtu.be/VIDEO_ID
  //  构造嵌入： https://www.youtube.com/embed/VIDEO_ID
  if (host.includes('youtube.com')) {
    const vid = new URLSearchParams(url.search).get('v');
    if (vid) {
      const embed = `https://www.youtube.com/embed/${encodeURIComponent(vid)}?rel=0`;
      return { kind: 'youtube', embed };
    }
  }
  if (host === 'youtu.be') {
    const vid = pathname.replace('/', '');
    if (vid) {
      const embed = `https://www.youtube.com/embed/${encodeURIComponent(vid)}?rel=0`;
      return { kind: 'youtube', embed };
    }
  }

  // 5) Vimeo
  // 形式： https://vimeo.com/VIDEO_ID
  // 嵌入： https://player.vimeo.com/video/VIDEO_ID
  if (host.includes('vimeo.com')) {
    const match = pathname.match(/\/(\d+)/);
    if (match && match[1]) {
      const embed = `https://player.vimeo.com/video/${match[1]}`;
      return { kind: 'vimeo', embed };
    }
  }

  // 6) Dailymotion
  // 形式： https://www.dailymotion.com/video/{id}
  // 嵌入： https://www.dailymotion.com/embed/video/{id}
  if (host.includes('dailymotion.com')) {
    const match = pathname.match(/\/video\/([a-zA-Z0-9]+)/);
    if (match && match[1]) {
      const embed = `https://www.dailymotion.com/embed/video/${match[1]}`;
      return { kind: 'dailymotion', embed };
    }
  }

  // 7) PeerTube
  // 形式： https://{host}/videos/watch/{id} 或 https://{host}/w/{id}
  // 嵌入： https://{host}/videos/embed/{id}
  if (host.includes('peertube')) {
    let pid = null;
    let m = pathname.match(/\/videos\/watch\/([a-zA-Z0-9_-]+)/);
    if (m && m[1]) pid = m[1];
    if (!pid) {
      m = pathname.match(/\/w\/([a-zA-Z0-9_-]+)/);
      if (m && m[1]) pid = m[1];
    }
    if (pid) {
      const embed = `${url.origin}/videos/embed/${pid}`;
      return { kind: 'peertube', embed };
    }
  }

  // 8) Twitch
  // 形式： https://www.twitch.tv/videos/{id} 或 https://www.twitch.tv/{channel}
  // 嵌入： https://player.twitch.tv/?video={id}&parent={hostname}
  //      或 https://player.twitch.tv/?channel={name}&parent={hostname}
  if (host.includes('twitch.tv')) {
    const parent = window.location.hostname;
    let tm = pathname.match(/\/videos\/(\d+)/);
    if (tm && tm[1]) {
      const embed = `https://player.twitch.tv/?video=${tm[1]}&parent=${encodeURIComponent(parent)}&autoplay=true`;
      return { kind: 'twitch', embed };
    }
    tm = pathname.match(/^\/(?!videos\/)([a-zA-Z0-9_]+)/);
    if (tm && tm[1]) {
      const embed = `https://player.twitch.tv/?channel=${tm[1]}&parent=${encodeURIComponent(parent)}&autoplay=true`;
      return { kind: 'twitch', embed };
    }
  }

  // 9) Facebook
  // 形式： https://www.facebook.com/watch/?v={id} 或 /videos/{id}
  // 嵌入： https://www.facebook.com/plugins/video.php?href=<original>
  if (host.includes('facebook.com')) {
    const embed = `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url.toString())}&show_text=false`;
    return { kind: 'facebook', embed };
  }

  // 10) Bilibili
  // 形式： https://www.bilibili.com/video/BVxxxxxxxxx
  // 嵌入： https://player.bilibili.com/player.html?bvid=BVxxxxxx
  if (host.includes('bilibili.com')) {
    const bm = pathname.match(/\/video\/(BV[\w]+)/i);
    if (bm && bm[1]) {
      const embed = `https://player.bilibili.com/player.html?bvid=${bm[1]}&page=1`;
      return { kind: 'bilibili', embed };
    }
  }

  // 其他未知来源
  return { kind: 'unknown' };
}

/**
 * 解析 URL（异步），支持特定站点的页面提取（例如 javxx）
 * 若同步解析失败，则尝试调用后端 /extract 获取真实流地址
 * @param {string} input 用户输入的 URL 字符串
 * @returns {Promise<ReturnType<typeof resolveSource>>}
 */
async function resolveSourceAsync(input) {
  const baseResolved = resolveSource(input);
  if (baseResolved.kind !== 'unknown') {
    return baseResolved;
  }
  let url;
  try {
    url = new URL(input);
  } catch {
    return baseResolved;
  }
  const host = url.hostname.toLowerCase();
  // 站点专用提取优先（javxx）
  if (host.includes('javxx.com')) {
    try {
      const ctrlA = new AbortController();
      const ctrlB = new AbortController();
      const pA = fetch(`/site/javxx/extract?url=${encodeURIComponent(input)}`, { signal: ctrlA.signal })
        .then(r => r.ok ? r.json() : Promise.reject('A failed'))
        .then(data => ({ tag: 'site', data }));
      const pB = fetch(`/extract?url=${encodeURIComponent(input)}`, { signal: ctrlB.signal })
        .then(r => r.ok ? r.json() : Promise.reject('B failed'))
        .then(data => ({ tag: 'generic', data }));
      const first = await Promise.race([pA, pB]);
      // 取消另一条慢的请求
      if (first.tag === 'site') ctrlB.abort(); else ctrlA.abort();
      const data = first.data;
      if (data && data.kind === 'hls' && data.url) {
        return { kind: 'hls', src: `/proxy?url=${encodeURIComponent(data.url)}`, original: data.url };
      }
      if (data && data.kind === 'dash' && data.url) {
        return { kind: 'dash', src: data.url, original: data.url };
      }
      if (data && data.kind === 'file' && data.url) {
        return { kind: 'file', src: data.url, mime: data.mime || undefined };
      }
    } catch {}
  }
  // 回退通用提取
  try {
    const resp = await fetch(`/extract?url=${encodeURIComponent(input)}`);
    if (!resp.ok) throw new Error('extract failed');
    const data = await resp.json();
    if (data && data.kind === 'hls' && data.url) {
      return { kind: 'hls', src: `/proxy?url=${encodeURIComponent(data.url)}`, original: data.url };
    }
    if (data && data.kind === 'dash' && data.url) {
      return { kind: 'dash', src: data.url, original: data.url };
    }
    if (data && data.kind === 'file' && data.url) {
      return { kind: 'file', src: data.url, mime: data.mime || undefined };
    }
  } catch {}
  // 最后回退：动态渲染提取（需要后端 Playwright）
  try {
    const resp = await fetch(`/dyn_extract?url=${encodeURIComponent(input)}`);
    if (resp.ok) {
      const data = await resp.json();
      if (data && data.kind === 'hls' && data.url) {
        return { kind: 'hls', src: `/proxy?url=${encodeURIComponent(data.url)}`, original: data.url };
      }
      if (data && data.kind === 'dash' && data.url) {
        return { kind: 'dash', src: data.url, original: data.url };
      }
      if (data && data.kind === 'file' && data.url) {
        return { kind: 'file', src: data.url, mime: data.mime || undefined };
      }
    }
  } catch {}
  return baseResolved;
}

/**
 * 切换到 <video> 播放模式（直链文件 / HLS）
 * @param {('file'|'hls')} kind 类型
 * @param {string} src 视频地址
 * @param {string} [mime] 直链文件的 MIME 类型
 */
function playWithVideo(kind, src, mime) {
  // 隐藏 iframe，显示 video
  iframeWrapper.style.display = 'none';
  iframeEl.src = '';
  videoEl.style.display = 'block';

  // 停止可能的旧 HLS 实例
  if (videoEl._hls) {
    videoEl._hls.destroy();
    videoEl._hls = null;
  }
  // 停止可能的旧 DASH 实例
  if (videoEl._dash) {
    try { videoEl._dash.reset(); } catch (_) {}
    videoEl._dash = null;
  }

  if (kind === 'file') {
    // 本地 blob: 直接播放；远程 http/https：通过代理播放
    let target = src;
    try {
      const u = new URL(src);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        target = `/proxy?url=${encodeURIComponent(src)}`;
      }
    } catch (_) {
      if (String(src).startsWith('blob:')) {
        target = src;
      } else {
        target = `/proxy?url=${encodeURIComponent(src)}`;
      }
    }
    videoEl.src = target;
    if (mime) videoEl.type = mime;
    videoEl.play().catch(() => {});
    setStatus(`已解析为文件(${mime || 'video'}), ${target.startsWith('/proxy?') ? '通过代理播放' : '本地播放'}`);
  } else {
    // HLS：优先使用 Hls.js 以兼容非 Safari 浏览器
    if (window.Hls && window.Hls.isSupported()) {
      const hls = new Hls({
        // 可根据需要调整缓冲策略等配置
        maxBufferLength: 30,
        enableWorker: true,
      });
      hls.loadSource(src);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        videoEl.play().catch(() => {/* 自动播放受限时忽略 */});
      });
      hls.on(Hls.Events.ERROR, (event, data) => {
        const level = data?.fatal ? 'fatal' : 'warn';
        setStatus(`HLS 播放错误(${level}): ${data?.type || ''} ${data?.details || ''}`, !!data?.fatal);
      });
      videoEl._hls = hls;
      setStatus('已解析为 HLS(m3u8)，使用 Hls.js 播放');
    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari 原生支持 HLS
      videoEl.src = src;
      videoEl.play().catch(() => {/* 自动播放受限时忽略 */});
      setStatus('已解析为 HLS(m3u8)，使用浏览器原生播放');
    } else {
      setStatus('此浏览器不支持 HLS 播放，请更换浏览器或安装支持库', true);
    }
  }
}

function playLibraryIndex(idx) {
  const it = localLibrary.files[idx];
  if (!it) return;
  const url = it.url || URL.createObjectURL(it.file);
  it.url = url;
  currentLibraryIndex = idx;
  playWithVideo('file', url, it.type || 'video');
  setStatus(`正在播放本地文件：${it.name}`);
}

/**
 * 使用 dash.js 播放 DASH (.mpd)
 * @param {string} src DASH manifest 地址
 */
function playWithDash(src) {
  // 隐藏 iframe，显示 video
  iframeWrapper.style.display = 'none';
  iframeEl.src = '';
  videoEl.style.display = 'block';

  // 清理旧实例
  if (videoEl._hls) { videoEl._hls.destroy(); videoEl._hls = null; }
  if (videoEl._dash) { try { videoEl._dash.reset(); } catch (_) {} videoEl._dash = null; }

  if (window.dashjs && typeof window.dashjs.MediaPlayer === 'function') {
    const player = window.dashjs.MediaPlayer().create();
    player.initialize(videoEl, src, true);
    try {
      player.on(window.dashjs.MediaPlayer.events.ERROR, (e) => {
        setStatus(`DASH 播放错误: ${e?.event || ''}`, true);
      });
    } catch (_) {}
    videoEl._dash = player;
    setStatus('已解析为 DASH(.mpd)，使用 dash.js 播放');
  } else {
    setStatus('未加载 dash.js，无法播放 DASH 流', true);
  }
}

/**
 * 切换到 iframe 嵌入模式（YouTube / Vimeo / Dailymotion）
 * @param {string} embed 嵌入播放地址
 */
function playWithIframe(embed, originPage) {
  // 隐藏 video，显示 iframe
  videoEl.pause();
  videoEl.removeAttribute('src');
  videoEl.style.display = 'none';
  iframeWrapper.style.display = 'block';
  try { iframeEl.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin'); } catch (_) {}
  iframeEl.src = embed;
  if (originPage && /player\.bilibili\.com/.test(embed)) {
    setStatusLink('已解析为平台页面，使用嵌入播放器播放；若无法播放，可点击：', originPage);
  } else {
    setStatus('已解析为平台页面，使用嵌入播放器播放');
  }
}

/**
 * 主流程：读取输入、解析来源、按类型播放
 */
async function handleParseAndPlay() {
  const raw = (urlInput.value || '').trim();
  if (!raw) {
    setStatus('请输入视频链接', true);
    return;
  }

  setStatus('正在解析链接…');
  const resolved = await resolveSourceAsync(raw);

  switch (resolved.kind) {
    case 'file':
      playWithVideo('file', resolved.src, resolved.mime);
      currentLibraryIndex = null;
      break;
    case 'hls':
      {
        const proxied = resolved.src && resolved.src.startsWith('/proxy?')
          ? resolved.src
          : `/proxy?url=${encodeURIComponent(resolved.src || resolved.original || raw)}`;
        if (resolved.original) {
          setStatus(`已提取到 HLS 清单：${resolved.original}`);
        }
        playWithVideo('hls', proxied);
      }
      currentLibraryIndex = null;
      break;
    case 'dash':
      playWithDash(resolved.src);
      currentLibraryIndex = null;
      break;
    case 'youtube':
    case 'vimeo':
    case 'dailymotion':
    case 'peertube':
    case 'twitch':
    case 'facebook':
    case 'bilibili':
      playWithIframe(resolved.embed, resolved.page);
      currentLibraryIndex = null;
      break;
    default:
      setStatus('未能识别该链接。支持：MP4/WebM/Ogg、m3u8、mpd、YouTube、Vimeo、Dailymotion、PeerTube、Twitch、Facebook、Bilibili', true);
      break;
  }
}

// 绑定事件：点击“解析并播放”按钮
parseBtn.addEventListener('click', handleParseAndPlay);

// 回车键快速触发
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    handleParseAndPlay();
  }
});

if (optLoopEl) {
  videoEl.loop = !!optLoopEl.checked;
  optLoopEl.addEventListener('change', () => {
    videoEl.loop = !!optLoopEl.checked;
  });
}

if (videoEl && optAutoNextEl) {
  try {
    videoEl.addEventListener('ended', () => {
      if (optLoopEl && optLoopEl.checked) return;
      if (optAutoNextEl.checked && typeof currentLibraryIndex === 'number') {
        const next = currentLibraryIndex + 1;
        if (next < localLibrary.files.length) {
          playLibraryIndex(next);
        }
      }
    });
  } catch (_) {}
}

// 全局 video 错误监听，便于诊断直链/代理播放失败
try {
  videoEl.addEventListener('error', () => {
    const code = videoEl.error && videoEl.error.code;
    setStatus(`视频元素错误(code=${code || 'unknown'})，建议检查网络或链接有效性`, true);
  });
} catch (_) {}

// -------------------- 本地文件/目录支持 --------------------
function bytesToSize(bytes) {
  const kb = 1024, mb = kb * 1024, gb = mb * 1024;
  if (bytes >= gb) return (bytes / gb).toFixed(2) + ' GB';
  if (bytes >= mb) return (bytes / mb).toFixed(2) + ' MB';
  if (bytes >= kb) return (bytes / kb).toFixed(2) + ' KB';
  return bytes + ' B';
}

function isVideoFileName(name) {
  return /\.(mp4|webm|ogg|ogv|mkv|mov)$/i.test(name);
}

function renderLibrary() {
  fileListEl.innerHTML = '';
  if (!localLibrary.files.length) {
    libraryEmptyEl.style.display = 'block';
  } else {
    libraryEmptyEl.style.display = 'none';
  }
  localLibrary.files.forEach((it, idx) => {
    const li = document.createElement('li');
    li.className = 'library__item';
    li.innerHTML = `<span class="library__item-name">${it.name}</span><span class="library__item-size">${bytesToSize(it.size)}</span>`;
    li.addEventListener('click', async () => {
      try { playLibraryIndex(idx); } catch (e) { setStatus(`播放本地文件失败：${e}`, true); }
    });
    fileListEl.appendChild(li);
  });
  libraryDirEl.textContent = localLibrary.dir || '尚未选择目录';
}

async function handleOpenFile() {
  // 优先使用 File System Access API
  if (window.showOpenFilePicker) {
    try {
      const [fh] = await window.showOpenFilePicker({ types: [{ description: '视频文件', accept: { 'video/*': ['.mp4', '.webm', '.ogg', '.ogv', '.mkv', '.mov'] } }] });
      const file = await fh.getFile();
      localLibrary.dir = file.name.replace(/[^/\\]+$/, '');
      localLibrary.files = [{ name: file.name, size: file.size, type: file.type, file }];
      renderLibrary();
      playLibraryIndex(0);
      return;
    } catch (e) {}
  }
  // 回退到 <input type=file>
  fileInput.click();
}

async function handleOpenDirectory() {
  if (window.showDirectoryPicker) {
    try {
      const dirHandle = await window.showDirectoryPicker();
      localLibrary.dir = '本地目录';
      localLibrary.files = [];
      for await (const [name, handle] of dirHandle.entries()) {
        if (handle.kind === 'file' && isVideoFileName(name)) {
          try {
            const file = await handle.getFile();
            localLibrary.files.push({ name, size: file.size, type: file.type, file });
          } catch (e) {}
        }
      }
      localLibrary.files.sort((a, b) => a.name.localeCompare(b.name));
      renderLibrary();
      return;
    } catch (e) {}
  }
  dirInput.click();
}

openFileBtn.addEventListener('click', handleOpenFile);
openDirBtn.addEventListener('click', handleOpenDirectory);

fileInput.addEventListener('change', () => {
  const f = fileInput.files && fileInput.files[0];
  if (!f) return;
  localLibrary.dir = '本地文件';
  localLibrary.files = [{ name: f.name, size: f.size, type: f.type, file: f }];
  renderLibrary();
  playLibraryIndex(0);
});

dirInput.addEventListener('change', () => {
  const files = Array.from(dirInput.files || []);
  if (!files.length) return;
  // 使用第一个文件的相对路径推断目录名
  let dirName = '本地目录';
  const first = files[0];
  if (first.webkitRelativePath) {
    const parts = first.webkitRelativePath.split('/');
    dirName = parts.length > 1 ? parts[0] : '本地目录';
  }
  localLibrary.dir = dirName;
  localLibrary.files = files.filter(f => isVideoFileName(f.name)).map(f => ({ name: f.name, size: f.size, type: f.type, file: f }));
  localLibrary.files.sort((a, b) => a.name.localeCompare(b.name));
  renderLibrary();
});

// 拖拽支持：拖入文件或文件夹
['dragenter', 'dragover'].forEach(ev => dropZoneEl.addEventListener(ev, (e) => {
  e.preventDefault(); e.stopPropagation();
  dropZoneEl.classList.add('library__drop--active');
}));
['dragleave', 'drop'].forEach(ev => dropZoneEl.addEventListener(ev, (e) => {
  e.preventDefault(); e.stopPropagation();
  dropZoneEl.classList.remove('library__drop--active');
}));
dropZoneEl.addEventListener('drop', (e) => {
  const items = e.dataTransfer && e.dataTransfer.items ? Array.from(e.dataTransfer.items) : [];
  const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
  if (items.length && items[0].webkitGetAsEntry) {
    try {
      const entries = items.map(i => i.webkitGetAsEntry()).filter(Boolean);
      const pending = [];
      entries.forEach((entry) => {
        if (entry.isFile) {
          pending.push(new Promise((resolve) => entry.file((file) => resolve(file))));
        } else if (entry.isDirectory) {
          // 简化：目录拖入时，无法递归遍历所有子文件（需额外实现），此处只提示选择目录按钮
        }
      });
      Promise.all(pending).then(res => {
        const vids = res.filter(f => isVideoFileName(f.name));
        localLibrary.dir = '拖拽文件';
        localLibrary.files = vids.map(f => ({ name: f.name, size: f.size, type: f.type, file: f }));
        renderLibrary();
      });
      return;
    } catch (_) {}
  }
  if (files.length) {
    const vids = files.filter(f => isVideoFileName(f.name));
    localLibrary.dir = '拖拽文件';
    localLibrary.files = vids.map(f => ({ name: f.name, size: f.size, type: f.type, file: f }));
    renderLibrary();
  }
});

// 示例链接快速填充
document.querySelectorAll('.chip[data-url]').forEach((chip) => {
  chip.addEventListener('click', () => {
    const url = chip.getAttribute('data-url');
    urlInput.value = url;
    handleParseAndPlay();
  });
});