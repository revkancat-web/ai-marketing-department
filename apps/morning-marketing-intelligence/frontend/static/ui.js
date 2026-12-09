// Theme and sidebar state. Loaded in <head> without defer so the saved theme applies before first paint.
(() => {
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window: state lasts this visit only */ } };
  const root = document.documentElement;
  root.dataset.theme = get('mmi-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  document.addEventListener('DOMContentLoaded', () => {
    const app = document.querySelector('.app');
    const themeBtn = document.getElementById('themeToggle');
    const sideBtn = document.getElementById('sideToggle');
    // Nav labels are hidden in the collapsed rail, so keep them as tooltips.
    document.querySelectorAll('.side .nav a').forEach((a) => { a.title = a.textContent.trim(); });

    const paintTheme = () => {
      const dark = root.dataset.theme === 'dark';
      themeBtn.textContent = dark ? '☀ Light' : '☾ Dark';
      themeBtn.title = themeBtn.ariaLabel = dark ? 'Switch to light theme' : 'Switch to dark theme';
    };
    const paintSide = (collapsed) => {
      app.classList.toggle('collapsed', collapsed);
      const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
      sideBtn.setAttribute('aria-expanded', String(!collapsed));
      sideBtn.title = sideBtn.ariaLabel = label;
    };

    themeBtn.addEventListener('click', () => {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      set('mmi-theme', root.dataset.theme);
      paintTheme();
    });
    sideBtn.addEventListener('click', () => {
      const collapsed = !app.classList.contains('collapsed');
      set('mmi-sidebar', collapsed ? 'collapsed' : 'open');
      paintSide(collapsed);
    });
    paintTheme();
    paintSide(get('mmi-sidebar') === 'collapsed');
  });
})();
