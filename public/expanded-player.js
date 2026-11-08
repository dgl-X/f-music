export function setupExpandedPlayer({ root, cover, shell, queuePanel, document: doc = document }) {
  const abort = new AbortController();
  const options = { signal:abort.signal };
  let opened = false, previousFocus, previousInert, previousOverflow, ownsFullscreen = false;
  const closeButton = doc.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'expanded-player-close';
  closeButton.setAttribute('aria-label', 'Свернуть плеер');
  closeButton.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const fullscreen = doc.createElement('button');
  fullscreen.type = 'button';
  fullscreen.className = 'expanded-player-fullscreen';
  fullscreen.textContent = 'На весь экран';
  root.append(closeButton, fullscreen);
  for (const [id, label, path] of [
    ['previous', 'Предыдущий трек', 'M6 5v14m12-14L8 12l10 7Z'],
    ['next', 'Следующий трек', 'M18 5v14M6 5l10 7-10 7Z'],
  ]) {
    const button = root.querySelector(`#${id}`);
    if (!button) continue;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  }
  cover.title = 'Развернуть плеер';
  cover.setAttribute('aria-label', 'Развернуть плеер');
  cover.setAttribute('aria-expanded', 'false');

  function syncCover() {
    root.style.setProperty('--expanded-cover', cover.style.backgroundImage || 'none');
  }
  function close() {
    if (!opened) return;
    opened = false;
    root.classList.remove('expanded');
    root.removeAttribute('role');
    root.removeAttribute('aria-modal');
    doc.body.classList.remove('expanded-player-open');
    doc.body.style.overflow = previousOverflow;
    if (shell) shell.inert = previousInert;
    queuePanel?.classList.remove('open');
    cover.setAttribute('aria-expanded', 'false');
    if (ownsFullscreen && doc.fullscreenElement) doc.exitFullscreen?.().catch(() => {});
    ownsFullscreen = false;
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  function open() {
    if (opened || !root.classList.contains('active')) return;
    opened = true;
    previousFocus = doc.activeElement;
    previousOverflow = doc.body.style.overflow;
    previousInert = shell?.inert;
    if (shell) shell.inert = true;
    syncCover();
    root.classList.add('expanded');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    doc.body.classList.add('expanded-player-open');
    doc.body.style.overflow = 'hidden';
    cover.setAttribute('aria-expanded', 'true');
    closeButton.focus();
  }
  cover.addEventListener('click', () => opened ? close() : open(), options);
  closeButton.addEventListener('click', close, options);
  root.querySelector('#now-details')?.addEventListener('click', close, options);
  fullscreen.hidden = !doc.documentElement.requestFullscreen;
  fullscreen.addEventListener('click', async () => {
    try {
      if (doc.fullscreenElement) await doc.exitFullscreen();
      else { await doc.documentElement.requestFullscreen(); ownsFullscreen = true; }
    } catch { fullscreen.textContent = 'Полный экран недоступен'; }
  }, options);
  doc.addEventListener('keydown', event => {
    if (!opened) return;
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key !== 'Tab') return;
    const containers = [root, ...(queuePanel?.classList.contains('open') ? [queuePanel] : [])];
    const controls = containers.flatMap(node => [...node.querySelectorAll('button,input,[tabindex="0"]')])
      .filter(node => !node.disabled && !node.hidden && node.getClientRects().length);
    if (!controls.length) return;
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && (doc.activeElement === first || !controls.includes(doc.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (doc.activeElement === last || !controls.includes(doc.activeElement))) {
      event.preventDefault(); first.focus();
    }
  }, options);
  const observer = new MutationObserver(syncCover);
  observer.observe(cover, { attributes:true, attributeFilter:['style'] });
  return { open, close, destroy() { close(); abort.abort(); observer.disconnect(); closeButton.remove(); fullscreen.remove(); } };
}
